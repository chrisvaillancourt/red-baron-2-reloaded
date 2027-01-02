/**
 * The march: one ray per pixel of a reduced-resolution target, through the cloud band, lit from inside
 * (docs/world.md, "Clouds").
 *
 * The ray ignores the scene's depth. It runs from the camera to the far edge of the clouds, and the composite
 * (cloudAccumulation.ts) lets the depth buffer decide what is in front, at full resolution. So no scene edge ever
 * enters this picture: wires, struts and distant dots can't pick up cloud colour, and reprojection never has to
 * guess what was behind an aircraft.
 *
 * Each sample is lit by
 * - the sun, through the cloud toward it (six growing steps), with multiple scattering as octaves of weaker
 *   extinction and wider phase (Wrenninge 2013), a silver lining toward the sun, and dark, dense cores
 *   brightened at their edges (the "powder" term) except where the view faces the sun; there also the sunlight diffused
 *   through the heap, the luminous body of a cloud against a low sun (cloudLight.ts);
 * - the sky from above and the ground from below, dimmed by the cloud above the sample.
 * All in linear high dynamic range: the renderer tone-maps at the end.
 *
 * Output (two targets): premultiplied radiance and opacity; and the opacity-weighted mean distance along the ray,
 * where the cloud ends (END_T) and where it begins, which the composite and the see-through effects use to place the
 * cloud in depth.
 */
import { Matrix4, Vector2, Vector3, Vector4, type Data3DTexture, type DataTexture } from 'three';
import {
  Break,
  Fn,
  If,
  Loop,
  dot,
  exp,
  float,
  fract,
  length,
  max,
  min,
  mix,
  outputStruct,
  pow,
  screenCoordinate,
  screenUV,
  smoothstep,
  struct,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { NodeMaterial, type Node } from 'three/webgpu';
import { hazeGround, hazeScaleHeight } from '../haze';
import {
  AMBIENT,
  CREASE_M,
  CREASE_SHADE,
  DECK_LIGHT,
  DIFFUSE_GAIN,
  FORWARD_POWER,
  INSIDE_FLOOR,
  INSIDE_SUN,
  LIGHT_EXTINCTION,
  SIGMA,
  SKY_REACH,
  SUN_GAIN,
} from './cloudLight';
import { NEAR_BULGES_M, NOISE_STATS, SLAB_ROLL, SLAB_SLOPE, auxAt, cloudDensity, mapAt, slabSpan, type ShapeUniforms } from './cloudShape';

type F = Node<'float'>;
const MarchOut = struct({ col: 'vec4', mom: 'vec4' });
type V3 = Node<'vec3'>;

/**
 * With more than 1, samples in empty air are not counted against the budget, up to this many times the budget in all. At 2
 * a level ray through broken cloud reached the cloud beyond, but the overcast cost 2.8 ms more (D-155): the tail does it.
 */
const EMPTY_BOUND = 1;
/**
 * Coarse samples over what is left of a ray that ran out of budget. Over 2,400 sight lines of 1 to 8 km at each cover
 * (CPU twin, targets at every kilometre), the share of targets behind opaque cloud shown at over half their contrast:
 * with 24, 0.17, 0.41, 1.2, 1.0 and 0.9 % at covers 0.35, 0.55, 0.65, 0.75 and 0.9; with 32, 0, 0.19, 0.28, 0.37 and
 * 0.25 %; with 48, at most 0.02 %, but 0.4 ms more in the overcast (32: 0.06 ms). No clear-air target lost a tenth with
 * 32. Crowding them more or less, or halving back to where a coarse sample first met cloud, did no better (D-155).
 */
const TAIL_STEPS = 32;
/** Halvings back to where the tail first meets cloud: to a sixteenth of a coarse sample. */
const TAIL_HALVINGS = 4;
/**
 * The tail runs only on rays that still let through at least this much light. At 0.3, where the AI's sight is blocked, a
 * thin cloud edge in front of a farther cloud let the ground's green through; 0.05 costs nothing measurable.
 */
const TAIL_MIN = 0.05;
/**
 * The tail's light toward the sun: its first sample with cloud takes its own and the rest keep it ('once'), each takes
 * its own ('each', 0.2 ms more in the overcast), or all keep the last step's ('none', which lit a cloud first met in the
 * tail as if in full sun).
 */
const TAIL_LIGHT: 'once' | 'each' | 'none' = 'once';
/**
 * Where the cloud ends: the far side of the sample through which the light reaching the eye fell below this share, or of
 * the last sample with cloud. No sheet stands behind it (cloudAccumulation.ts).
 */
const END_T = 0.05;

export interface MarchOptions {
  /** Most samples along one ray. */
  steps: number;
  /** Detail noise out to this distance, metres. */
  detailM: number;
  /** For measuring variants in the dev build (`devTuned`): EMPTY_BOUND, TAIL_STEPS, TAIL_MIN and whether the tail lights. */
  emptyBound?: number;
  tailSteps?: number;
  tailMin?: number;
  tailLight?: 'once' | 'each' | 'none';
}

/** Everything the march reads, set by VolumetricClouds each frame. */
export function createMarchUniforms() {
  return {
    invProj: uniform(new Matrix4()),
    camWorld: uniform(new Matrix4()),
    cam: uniform(new Vector3()),
    drift: uniform(new Vector2()),
    rect: uniform(new Vector4()),
    slab: uniform(new Vector3()),
    /** Lowest and highest height a cloud can reach. */
    band: uniform(new Vector2(1000, 3000)),
    far: uniform(38_000),
    frame: uniform(0),
    sunDir: uniform(new Vector3(0, 1, 0)),
    /** Sunlight reaching the clouds, linear. */
    sun: uniform(new Vector3(3, 3, 3)),
    skyTop: uniform(new Vector3(0.3, 0.4, 0.6)),
    skyLow: uniform(new Vector3(0.4, 0.45, 0.5)),
    /** The sky opposite the sun, which lights a face turned from the sun toward the eye. */
    skyAnti: uniform(new Vector3(0.4, 0.45, 0.5)),
    ground: uniform(new Vector3(0.05, 0.06, 0.04)),
    /** Light of the overcast deck's samples, a share of what the heaps' light model gives (DECK_LIGHT). */
    deckLight: uniform(DECK_LIGHT),
    /** How far the camera is in cloud, 0..1 (cloudLight.ts insideWeightCpu). */
    inCloud: uniform(0),
  };
}
export type MarchUniforms = ReturnType<typeof createMarchUniforms>;

/** World-space direction of the view ray through `uv` (0..1, top left). */
export function viewRay(u: { invProj: Node<'mat4'>; camWorld: Node<'mat4'> }, uv: Node<'vec2'>): V3 {
  const ndc = vec2(uv.x.mul(2).sub(1), float(1).sub(uv.y.mul(2)));
  const v = u.invProj.mul(vec4(ndc, 0.5, 1));
  const dirView = v.xyz.div(v.w);
  return u.camWorld.mul(vec4(dirView, 0)).xyz.normalize();
}

/** Interleaved gradient noise (Jimenez 2014): a per-pixel offset whose neighbours differ as much as possible. */
const ign = (p: Node<'vec2'>): F => fract(float(52.9829189).mul(fract(dot(p, vec2(0.06711056, 0.00583715)))));

/** Henyey–Greenstein phase. */
const hg = (c: F, g: number): F => {
  const gg = float(g);
  const g2 = gg.mul(gg);
  return float(0.0795775)
    .mul(float(1).sub(g2))
    .div(pow(float(1).add(g2).sub(gg.mul(2).mul(c)), 1.5));
};

/**
 * Share of the ray's haze in sunlight, for shafts: twelve samples out to the cloud or the ground, weighted by the
 * haze's density at their height, each looking up the ground cloud shadow under it along the sun (a point in the
 * air at height y is shaded like the ground point y / sun.y back along the sun).
 */
function shaftLight(u: MarchUniforms, shadow: (xz: Node<'vec2'>) => F, dir: V3, end: F, jit: F): F {
  const lit = float(0).toVar();
  const wsum = float(0).toVar();
  const back = u.sunDir.xz.div(max(u.sunDir.y, 0.12)).toVar();
  Loop(12, ({ i }: { i: Node<'int'> }) => {
    const a = float(i).add(jit).div(12);
    const t = end.mul(a.mul(a));
    const p = u.cam.add(dir.mul(t)).toVar();
    const w = exp(max(p.y.sub(hazeGround), 0).div(hazeScaleHeight).negate()).mul(a.add(0.05));
    const shade = shadow(p.xz.sub(back.mul(max(p.y, 0))));
    const above = p.y.greaterThan(u.band.y).toFloat();
    lit.addAssign(w.mul(mix(float(1).sub(shade), float(1), above)));
    wsum.addAssign(w);
  });
  return lit.div(max(wsum, 1e-5));
}

export function createMarchMaterial(
  u: MarchUniforms,
  shape: { map: DataTexture; aux: DataTexture; shape: Data3DTexture; detail: Data3DTexture },
  o: MarchOptions,
  shadow: ((xz: Node<'vec2'>) => F) | null,
): NodeMaterial {
  const su: ShapeUniforms = { map: shape.map, aux: shape.aux, rect: u.rect, shape: shape.shape, detail: shape.detail, slab: u.slab };
  const sigma = SIGMA;
  /** Density at a world point (drifting-frame lookups inside), and how far the bulges push the surface there (m). */
  const densFine = Fn(([p, m, a, near]: [V3, Node<'vec4'>, Node<'vec4'>, F]) => {
    const q = vec3(p.x.sub(u.drift.x), p.y, p.z.sub(u.drift.y));
    const crease = float(0).toVar();
    const d = cloudDensity(su, q, m, a, true, near, crease);
    return vec2(d, crease);
  }).setLayout({
    name: 'vcDensFine',
    type: 'vec2',
    inputs: [
      { name: 'p', type: 'vec3' },
      { name: 'm', type: 'vec4' },
      { name: 'a', type: 'vec4' },
      { name: 'near', type: 'float' },
    ],
  });
  /** The coarse density where the ray has already read the maps, and the push. */
  const densFar = Fn(([p, m, a]: [V3, Node<'vec4'>, Node<'vec4'>]) => {
    const q = vec3(p.x.sub(u.drift.x), p.y, p.z.sub(u.drift.y));
    const crease = float(0).toVar();
    const d = cloudDensity(su, q, m, a, false, null, crease, true);
    return vec2(d, crease);
  }).setLayout({
    name: 'vcDensFar',
    type: 'vec2',
    inputs: [
      { name: 'p', type: 'vec3' },
      { name: 'm', type: 'vec4' },
      { name: 'a', type: 'vec4' },
    ],
  });
  const densCoarse = Fn(([p]: [V3]) => {
    const q = vec3(p.x.sub(u.drift.x), p.y, p.z.sub(u.drift.y));
    return cloudDensity(su, q, mapAt(su, q.xz), auxAt(su, q.xz), false);
  }).setLayout({ name: 'vcDensCoarse', type: 'float', inputs: [{ name: 'p', type: 'vec3' }] });

  /**
   * Optical depth toward the sun from p: six steps, the first 16 m (a bulge's flank must see the bulge), each 1.95 times
   * the last, each read at a point `j` of the way through it (jittered per pixel and frame: at a high sun a fixed point
   * drew the shadows of the bulges above as vertical streaks). The light sees 1.7 times the view's extinction: the
   * view's is the AI's 80 m a unit, which lit a bulge's flank nearly as well as its top.
   */
  const lightMarch = (name: string, steps: number, first: number, grow: number) =>
    Fn(([p, j]: [V3, F]) => {
      const tau = float(0).toVar();
      const s = float(first).toVar();
      const t = float(0).toVar();
      Loop(steps, () => {
        t.addAssign(s);
        tau.addAssign(densCoarse(p.add(u.sunDir.mul(t.sub(s.mul(float(1).sub(j)))))).mul(s));
        s.mulAssign(grow);
      });
      return tau.mul(sigma * LIGHT_EXTINCTION);
    }).setLayout({
      name,
      type: 'float',
      inputs: [
        { name: 'p', type: 'vec3' },
        { name: 'j', type: 'float' },
      ],
    });
  const sunDepth = lightMarch('vcSunDepth', 6, 16, 1.95);
  /** Beyond the fine detail: four steps over the same 0.9 km (40 m, each 2.4 times the last); no bulge flank to see there. */
  const sunDepthFar = lightMarch('vcSunDepthFar', 4, 40, 2.4);

  const out = Fn(() => {
    const dir = viewRay(u, screenUV).toVar();
    const col = vec3(0).toVar();
    const T = float(1).toVar();
    const wSum = float(0).toVar();
    const dSum = float(0).toVar();
    /** Where the cloud ends (m, END_T). */
    const end = float(0).toVar();
    /** Where the ray first met cloud (m): nothing of the cloud is in front of it. */
    const first = float(u.far).toVar();
    // Clip the ray to the cloud band.
    const t0 = float(0).toVar();
    const t1 = float(u.far).toVar();
    If(dir.y.abs().greaterThan(1e-4), () => {
      const a = u.band.x.sub(u.cam.y).div(dir.y);
      const b = u.band.y.sub(u.cam.y).div(dir.y);
      t0.assign(max(t0, min(a, b)));
      t1.assign(min(t1, max(a, b)));
    }).Else(() => {
      If(u.cam.y.lessThan(u.band.x).or(u.cam.y.greaterThan(u.band.y)), () => {
        t1.assign(-1);
      });
    });
    If(t1.greaterThan(t0), () => {
      const jit = fract(ign(screenCoordinate.xy).add(u.frame.mul(0.61803399)));
      const c = dot(dir, u.sunDir).toVar();
      const horiz = max(0.02, length(dir.xz)).toVar();
      const t = t0.add(float(20).add(t0.mul(0.005)).mul(jit)).toVar();
      const inSlabBand = u.slab.z.greaterThan(0);
      // Phase for the octaves: forward lobe, back lobe, softer with each bounce.
      const ph0 = mix(hg(c, 0.65), hg(c, -0.2), 0.35).toVar();
      const ph1 = mix(hg(c, 0.4), hg(c, -0.12), 0.35).toVar();
      const ph2 = mix(hg(c, 0.2), hg(c, -0.06), 0.35).toVar();
      // How squarely the view faces the sun: there the rims are bright (no powder) and the body shows the sunlight that
      // has diffused through it (cloudLight.ts).
      const fwd = pow(max(c, 0), FORWARD_POWER).toVar();
      const tauS = float(0).toVar();
      // How far the camera stands in cloud (u.inCloud): the samples near a camera in cloud take at
      // least the light inside a cloud, which comes from all sides (cloudLight.ts insideLightCpu). Seen from outside, nothing changes.
      const inCam = u.inCloud;
      const insideTop = u.sun
        .mul(min(max(u.sunDir.y, 0).div(0.3), 1).mul(INSIDE_SUN))
        .add(u.skyTop)
        .toVar();
      /**
       * One sample with cloud at p (density d, the bulges' push `crease`), lit and added to the ray: `far` for the
       * coarse samples past the budget, lit as beyond the fine detail.
       */
      const tailLit = float(0).toVar();
      const addSample = (p: V3, m: Node<'vec4'>, d: F, crease: F, t: F, ds: F, far: boolean): void => {
        const st = d.mul(sigma).toVar();
        // The light toward the sun: six steps in a heap near by, four beyond the fine detail and in the overcast deck (no
        // bulge flank to see there); behind nearly opaque cloud (less than a fifth of the light still reaching the eye)
        // the last sample's, a metre or so away in the same cloud.
        If(T.greaterThan(0.2), () => {
          if (far) {
            const mode = o.tailLight ?? TAIL_LIGHT;
            if (mode === 'each') tauS.assign(sunDepthFar(p, fract(jit.add(0.5))));
            else if (mode === 'once')
              If(tailLit.equal(0), () => {
                tauS.assign(sunDepthFar(p, fract(jit.add(0.5))));
                tailLit.assign(1);
              });
          } else
            If(t.lessThan(o.detailM).and(m.x.greaterThan(0)), () => {
              tauS.assign(sunDepth(p, fract(jit.add(0.5))));
            }).Else(() => {
              tauS.assign(sunDepthFar(p, fract(jit.add(0.5))));
            });
        });
        // Multiple scattering: three octaves, each with half the extinction of the last (Wrenninge's a = 0.5; softer
        // octaves lit the far side of a bulge nearly as well as its sunlit side).
        const ms = ph0
          .mul(exp(tauS.negate()))
          .add(ph1.mul(0.5).mul(exp(tauS.mul(-0.5))))
          .add(ph2.mul(0.25).mul(exp(tauS.mul(-0.25))))
          .toVar();
        // Dark, dense cores, bright edges; only for light that hasn't bounced much.
        const powder = mix(
          float(1)
            .sub(exp(st.mul(-160)))
            .mul(0.65)
            .add(0.35),
          float(1),
          fwd,
        );
        // Sunlight diffused through the heap toward the eye: about 1 / (1 + 0.11 τ) of it gets through a thick cloud
        // of forward-scattering droplets, leaving evenly; seen against a low sun this is the grey, luminous body.
        const diffused = float(DIFFUSE_GAIN)
          .div(tauS.mul(0.11 / LIGHT_EXTINCTION).add(1))
          .mul(fwd);
        // Height in the heap (0 base, 1 top) or in the overcast slab, and the cloud above: the heap's top is
        // in the map, so the sky light needs no march of its own.
        // The heap's top here is its dome's (the map holds the dome's q, the flat base, the dome's height and the
        // tallest crown's); the height in the heap is over the flat base, up to the tallest crown.
        // Under an overcast a heap takes the deck's light, by the deck's density (cloudLight.ts heapLightShareCpu).
        const heap = m.x
          .greaterThan(0)
          .toFloat()
          .mul(float(1).sub(u.slab.z.clamp(0, 1)));
        const top = m.y.add(m.z.mul(max(m.x, 0).sqrt().sqrt()));
        const hbH = p.y.sub(m.y).div(max(m.w, 40)).clamp(0, 1);
        const hbS = p.y
          .sub(u.slab.x)
          .div(max(u.slab.y.sub(u.slab.x), 40))
          .clamp(0, 1);
        const height = mix(hbS, hbH, heap).toVar();
        // In the overcast, the cell this sample is in stands, half and half with the slab's mean, for the cloud
        // above it (the cells are tall), so a dense cell's belly is dark and a thin place between cells lighter;
        // the sample alone made the thin edge of every cell a bright seam.
        // In a heap, the crowns round a crease hide part of its sky: the cloud above counts half this column's dome
        // and half the heap's tallest crown, so the shade between crowns is blue-grey rather than white.
        const above = max(mix(top, m.y.add(m.w), 0.5).sub(p.y), 0)
          .mul(heap)
          .add(
            max(u.slab.y.sub(p.y), 0)
              .mul(mix(u.slab.z, d, 0.5))
              .mul(float(1).sub(heap)),
          )
          .toVar();
        // Sky light from above reaches deep into a cloud by many bounces: a soft, long falloff.
        const skyVis = exp(above.mul(-SKY_REACH * sigma));
        const amb = mix(mix(u.skyLow, u.skyAnti, fwd), u.skyTop, height.mul(0.6).add(0.4))
          .mul(skyVis.mul(0.8).add(0.2))
          .add(u.ground.mul(float(1).sub(height).mul(0.7).add(0.3)))
          .toVar();
        // Sunlight that has filtered down through the cloud above, many times scattered: what lights the
        // underside of a deck (a thick cloud of strongly forward-scattering droplets lets through about
        // 1 / (1 + 0.75 (1 - g) τ) of it, g ≈ 0.85), brighter toward the sun's place behind it. Less of it
        // reaches a cumulus base: light leaves a heap through its sides.
        const filtered = float(1)
          .div(above.mul(0.11 * sigma).add(1))
          .mul(max(u.sunDir.y, 0))
          .mul(pow(max(c, 0), 3).mul(1.2).add(0.6))
          .mul(mix(float(0.55), float(0.2), heap))
          // In a heap, only where there is cloud above: a sunlit top or side has the sun itself, and this light
          // there flattened every shaded side to nearly the lit one.
          .mul(mix(float(1), float(1).sub(exp(above.mul(-0.5 * sigma))), heap));
        amb.addAssign(u.sun.mul(filtered));
        // In a crease between bulges (the surface pushed in) the bulges round it hide much of the sky and of the
        // light scattered out of the cloud around: soft grey-blue creases between bright rounded bulges.
        const open = mix(
          float(1),
          smoothstep(-CREASE_M, CREASE_M * 0.3, crease)
            .mul(1 - CREASE_SHADE)
            .add(CREASE_SHADE),
          heap,
        );
        amb.mulAssign(open);
        // Sunlight scattered toward the eye: the phase integrates to 1 over the sphere, and a thick cloud
        // returns about as much as a white wall would (three's lights are irradiance), hence π rather than 4π.
        const S = u.sun
          .mul(ms.mul(SUN_GAIN).mul(powder).add(diffused))
          .add(amb.mul(AMBIENT))
          .mul(mix(u.deckLight, float(1), heap));
        const inLight = insideTop.mul(
          float(1 - INSIDE_FLOOR)
            .div(above.mul(0.11 * sigma).add(1))
            .add(INSIDE_FLOOR),
        );
        const lit = mix(S, max(S, inLight), inCam.mul(float(1).sub(smoothstep(120, 400, t))));
        const tr = exp(st.mul(ds).negate());
        const w = T.mul(float(1).sub(tr)).toVar();
        col.addAssign(lit.mul(w));
        wSum.addAssign(w);
        dSum.addAssign(w.mul(t));
        end.assign(select01(T.greaterThanEqual(END_T), t.add(ds.mul(0.5)), end));
        T.mulAssign(tr);
        // The tail's samples are long: where its cloud begins is found by halving (below).
        if (!far) first.assign(min(first, t.sub(ds.mul(0.5))));
      };
      // A level ray through broken cloud has kilometres of empty air inside the heaps' footprints, above and between the
      // domes, and spends the budget there: the tail below crosses what is left (EMPTY_BOUND).
      const counted = float(0).toVar();
      Loop(o.steps * (o.emptyBound ?? EMPTY_BOUND), () => {
        If(t.greaterThanEqual(t1).or(T.lessThan(0.01)).or(counted.greaterThanEqual(o.steps)), () => {
          Break();
        });
        const p = u.cam.add(dir.mul(t)).toVar();
        const ds = float(20).add(t.mul(0.005)).toVar();
        const q = vec3(p.x.sub(u.drift.x), p.y, p.z.sub(u.drift.y));
        const a = auxAt(su, q.xz).toVar();
        // Empty air: jump to the nearest cloud's distance; under or over the overcast deck, also no farther than where the
        // ray could first meet the deck's lowest belly or highest roll (its relief is at most SLAB_SLOPE steep).
        const gap = float(0).toVar();
        If(a.x.greaterThan(0), () => {
          const toCloud = a.x.div(horiz);
          If(inSlabBand, () => {
            const span = slabSpan(su, q.xz);
            const under = span.x.sub(SLAB_ROLL.reach).sub(p.y);
            const over = p.y.sub(span.y);
            If(under.greaterThan(0).and(dir.y.greaterThan(0)), () => {
              gap.assign(min(toCloud, under.div(dir.y.add(horiz.mul(SLAB_SLOPE)))));
            })
              .ElseIf(over.greaterThan(0).and(dir.y.lessThan(0)), () => {
                gap.assign(min(toCloud, over.div(dir.y.negate().add(horiz.mul(SLAB_SLOPE)))));
              })
              .ElseIf(under.greaterThan(0).or(over.greaterThan(0)), () => {
                gap.assign(toCloud);
              });
          }).Else(() => {
            gap.assign(toCloud);
          });
        });
        If(gap.greaterThan(0), () => {
          t.addAssign(max(ds, gap));
        }).Else(() => {
          const m = mapAt(su, q.xz).toVar();
          const dc = vec2(0).toVar();
          If(t.lessThan(o.detailM), () => {
            dc.assign(densFine(p, m, a, float(1).sub(smoothstep(NEAR_BULGES_M[0], NEAR_BULGES_M[1], t))));
          }).Else(() => {
            dc.assign(densFar(p, m, a));
          });
          const d = dc.x;
          If(d.greaterThan(0.003), () => {
            addSample(p, m, d, dc.y, t, ds, false);
            counted.addAssign(1);
          });
          // Longer steps in empty air, and behind nearly opaque cloud, where a sample changes the pixel by little.
          t.addAssign(ds.mul(select01(d.greaterThan(0.003), 1, 1.6)).mul(select01(T.greaterThan(0.2), 1, 1.5)));
        });
      });
      // A ray that ran out of samples before the end of the band has not seen all the cloud on it, and must not read as
      // clear: the rest is crossed in TAIL_STEPS long coarse samples, lit as distant cloud.
      If(t.lessThan(t1).and(T.greaterThanEqual(o.tailMin ?? TAIL_MIN)), () => {
        // Closer together near where the steps ended, as shaftLight's: spread evenly over tens of kilometres, they
        // stepped over the cloud just beyond.
        const n = o.tailSteps ?? TAIL_STEPS;
        const span = t1.sub(t).toVar();
        /** The coarse density at distance tt, where the tail reads it (0 elsewhere). */
        const tailDensity = (tt: F): Node<'vec2'> => {
          const p = u.cam.add(dir.mul(tt)).toVar();
          const q = vec3(p.x.sub(u.drift.x), p.y, p.z.sub(u.drift.y));
          const m = mapAt(su, q.xz).toVar();
          const a = auxAt(su, q.xz);
          // Empty air beyond every footprint, unless it is where an overcast deck can be (it has no footprint; slabExtent).
          const inDeck = inSlabBand
            .and(p.y.greaterThan(u.slab.x.add((SLAB_ROLL.min - NOISE_STATS.shape.mean) * SLAB_ROLL.lo - SLAB_ROLL.reach)))
            .and(p.y.lessThan(u.slab.y.add((SLAB_ROLL.max - NOISE_STATS.shape.mean) * SLAB_ROLL.hi)));
          const dc = vec2(0).toVar();
          If(a.x.lessThanEqual(0).or(inDeck), () => {
            dc.assign(densFar(p, m, a));
          });
          return dc;
        };
        /** The last sample's distance, and whether the tail has met cloud. */
        const prev = t.toVar();
        const met = float(0).toVar();
        Loop(n, ({ i }: { i: Node<'int'> }) => {
          If(T.lessThan(0.01), () => {
            Break();
          });
          const f = float(i).add(jit).div(n);
          const t2 = t.add(span.mul(f.mul(f))).toVar();
          const len = span.mul(f.mul(2).add(1 / n)).div(n);
          const p = u.cam.add(dir.mul(t2)).toVar();
          const q = vec3(p.x.sub(u.drift.x), p.y, p.z.sub(u.drift.y));
          const m = mapAt(su, q.xz).toVar();
          const dc = tailDensity(t2);
          If(dc.x.greaterThan(0.003), () => {
            addSample(p, m, dc.x, dc.y, t2, len, true);
            // Where the cloud begins: halved back between the last sample and this one. A coarse sample stands for
            // hundreds of metres, and the cloud put half of that in front of it stood over aircraft in clear air.
            If(met.equal(0), () => {
              met.assign(1);
              const lo = prev.toVar();
              const hi = t2.toVar();
              Loop(TAIL_HALVINGS, () => {
                const mid = lo.add(hi).mul(0.5).toVar();
                If(tailDensity(mid).x.greaterThan(0.003), () => {
                  hi.assign(mid);
                }).Else(() => {
                  lo.assign(mid);
                });
              });
              first.assign(min(first, hi));
            });
          });
          prev.assign(t2);
        });
      });
    });
    const A = float(1).sub(T).toVar();
    If(T.lessThan(0.015), () => {
      // Opaque: call it fully opaque, or tiny leaks flicker between frames.
      col.divAssign(max(A, 1e-4));
      A.assign(1);
    });
    const mean = select01(wSum.greaterThan(1e-5), dSum.div(max(wSum, 1e-5)), u.far).toVar();
    let lit: F = float(1);
    if (shadow) {
      // Shafts end at the cloud (where it is mostly opaque) or the ground, and within 16 km.
      const end = min(select01(A.greaterThan(0.5), mean, float(16_000)), 16_000).toVar();
      If(dir.y.lessThan(-1e-3), () => {
        end.assign(min(end, hazeGround.sub(u.cam.y).div(dir.y)));
      });
      lit = shaftLight(u, shadow, dir, max(end, 1), fract(ign(screenCoordinate.xy.add(17)).add(u.frame.mul(0.754877))));
    }
    return MarchOut(vec4(col, A), vec4(mean, max(end, mean), min(first, mean), lit));
  });

  const mat = new NodeMaterial();
  mat.name = 'CloudMarch';
  const r = out();
  mat.fragmentNode = outputStruct(r.get('col'), r.get('mom'));
  mat.depthTest = false;
  mat.depthWrite = false;
  return mat;
}

/** `cond ? a : b` for floats (TSL `select`, named so the intent reads in the march). */
function select01(cond: Node<'bool'>, a: F | number, b: F | number): F {
  const n = (v: F | number): F => (typeof v === 'number' ? float(v) : v);
  return mix(n(b), n(a), cond.toFloat());
}
