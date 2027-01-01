/**
 * CPU-simulated, GPU-instanced billboard particles. Two pools share this
 * class: an alpha-blended pool (smoke, flak, dust, debris, and fireballs that
 * cool into smoke) and an additive pool (flames, flashes, sparks).
 */
import {
  AdditiveBlending,
  Color,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  Vector3,
  Vector4,
  type Camera,
} from 'three';
import {
  Discard,
  abs,
  Fn,
  If,
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  select,
  sin,
  smoothstep,
  sqrt,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { hazeColor, hazeMix } from '../haze';
import { sceneDecode } from '../post/sceneEncoding';
import { cloudVeil } from '../volumetric/cloudAccumulation';
import { billboardLocal, cameraRight, cameraUp, n2, withUniforms, type WithUniforms } from '../nodes/shared';

export interface ParticleSpawn {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  life: number;
  size0: number;
  size1: number;
  /** Linear albedo (smoke) or linear radiance, well above 1 for fire (additive pool). */
  color: Color | [number, number, number];
  alpha0?: number;
  alpha1?: number;
  /** Velocity damping per second (0 = none). */
  drag?: number;
  /** Upward acceleration (m/s²; negative = gravity). */
  lift?: number;
  /** Follows the wind (0..1). */
  windFollow?: number;
  spin?: number;
  /**
   * Shape: 0 = soft puff, 1 = hard spark/flake, FLAME_SHAPE = a flame (alpha pool only): its colour comes from its
   * temperature, `heat` (FLAME_HOT, a yellow-white heart, cooling by `heatTau`), not from `color`.
   */
  shape?: number;
  /** Stretch along velocity (sparks, flame tongues); negative trails behind the particle instead of both ways. */
  stretch?: number;
  /** Fire inside a smoke billow: glow at birth, in the fire ramp's units (1 = a dull red core, 6 = white hot). */
  heat?: number;
  /** Seconds for the glow to fall by e (default 0.4). */
  heatTau?: number;
  /**
   * Seconds from birth to full opacity, rising smoothly from none. Left out, a particle fades in over the first
   * twelfth of its life, which for long-lived smoke is a second or more: too slow for smoke that must take over
   * from a flame within a few meters (a burning aircraft's trail).
   */
  fadeIn?: number;
  /** Edge hardness at birth, 0 soft .. 1 a crisp ball (fresh flak); it softens with age. */
  hard?: number;
  /** Optical density, 0 thin steam (lit right through) .. 1 black oily smoke (dark core, bright sunward edge). */
  dens?: number;
  /**
   * Seconds it has lived already (a trail laid all at once, EffectsSystem `layTrail`): it is born that old, moved on by
   * its own motion (drag, lift and the wind of the last update) as update() would have moved it. Not born if it is
   * older than its life.
   */
  age?: number;
}

export type ParticleMaterial = WithUniforms<MeshBasicNodeMaterial>;

/** `ParticleSpawn.shape` of a flame, drawn from a temperature ramp in the alpha pool. */
export const FLAME_SHAPE = 2;
/** A flame's temperature (`heat`) at its yellow-white heart; 0.45 is saturated orange, 0.25 dark red. */
export const FLAME_HOT = 1;

/** How many fire lights the particle shader reads (fireLights.ts fills them). */
export const FIRE_LIGHT_SLOTS = 4;

/**
 * What lights the smoke, shared by both pools of one effects system: the sun (direction, color × intensity), the
 * sky above and the ground below (ambient), and the fire lights (position + radius, color × intensity).
 */
export interface SmokeLighting {
  sunDir: Vector3;
  sunColor: Color;
  sky: Color;
  ground: Color;
  firePos: Vector4[];
  fireCol: Vector4[];
}

export function createSmokeLighting(): SmokeLighting {
  return {
    sunDir: new Vector3(0, 1, 0),
    sunColor: new Color(0.8, 0.8, 0.8),
    sky: new Color(0.4, 0.45, 0.55),
    ground: new Color(0.15, 0.14, 0.12),
    firePos: Array.from({ length: FIRE_LIGHT_SLOTS }, () => new Vector4(0, -1e5, 0, 1)),
    fireCol: Array.from({ length: FIRE_LIGHT_SLOTS }, () => new Vector4()),
  };
}

export interface ParticleOptions {
  /** Low: one noise octave, no relief in the billows and no firelight on smoke. */
  simple?: boolean;
  lighting?: SmokeLighting;
}

type F = Node<'float'>;
type V3 = Node<'vec3'>;

/** Color of glowing fire at `heat` (1 dull red .. 6 white-yellow), already scaled by it: linear radiance. */
const fireRamp = (heat: F): V3 => {
  const k = clamp(heat.mul(0.22), 0, 1);
  return mix(vec3(0.9, 0.16, 0.02), vec3(1, 0.62, 0.22), k).mul(heat);
};

/**
 * A flame's colour at temperature `t` (FLAME_HOT yellow-white .. 0.45 saturated orange .. 0.25 dark red .. 0), in what
 * the scene pass stores, which is close to display values (post/sceneEncoding.ts): so the flame looks the same at noon
 * and at dusk, and its brightest parts pass the glow's threshold. The caller decodes it to light.
 */
export const flameRamp = (t: F): V3 => {
  const c = vec3(0.2, 0.03, 0.012).toVar();
  c.assign(mix(c, vec3(0.6, 0.085, 0.02), smoothstep(0.08, 0.28, t)));
  c.assign(mix(c, vec3(0.95, 0.32, 0.03), smoothstep(0.28, 0.46, t)));
  c.assign(mix(c, vec3(1, 0.6, 0.1), smoothstep(0.46, 0.64, t)));
  c.assign(mix(c, vec3(1, 0.82, 0.4), smoothstep(0.64, 0.86, t)));
  c.assign(mix(c, vec3(1, 0.95, 0.78), smoothstep(0.86, 1.1, t)));
  return c;
};

/**
 * The particle material: one instanced quad per particle with `iPos` (xyz, size), `iCol` (rgb, alpha), `iMisc`
 * (rotation, shape, stretch, seed), `iVel` and `iFx` (glow now, age fraction, hardness, density).
 *
 * Smoke is shaded as a lumpy ball: a normal from the quad's sphere, bent by the noise that shapes its edge, lit by
 * the sun from its real direction (wrapped for thin smoke, steep for dense smoke, so dense billows get bright sunward
 * edges and dark cores), by forward scattering at thin edges when seen against the sun, by the sky from above and
 * the ground from below, by the fire lights nearby, and from inside by its own glow (a fireball cooling into smoke).
 * The noise is advected with age and eats the edges as the billow ages.
 *
 * Colours are linear and the renderer tone-maps at the end. Haze keeps the pool's own amount (`uFogDensity`,
 * set with the fog) and mixes toward the scene's linear haze colour (haze.ts); the additive pool (fire, flashes)
 * dims with haze instead, since adding a haze colour would brighten what it hides.
 */
function createParticleMaterial(additive: boolean, opts: ParticleOptions): ParticleMaterial {
  const simple = opts.simple === true;
  const L = opts.lighting ?? createSmokeLighting();
  const u = {
    uFogDensity: uniform(0.00005),
    uAdditive: uniform(additive ? 1 : 0),
    uSunTint: uniform(new Color(1, 1, 1)),
    uSunDir: uniform(L.sunDir),
    uSunColor: uniform(L.sunColor),
    uSky: uniform(L.sky),
    uGround: uniform(L.ground),
  };
  type V4Array = { element(i: number): Node<'vec4'> };
  const firePos = uniformArray(L.firePos, 'vec4') as unknown as V4Array;
  const fireCol = uniformArray(L.fireCol, 'vec4') as unknown as V4Array;
  const pos = attribute<'vec4'>('iPos', 'vec4');
  const col = attribute<'vec4'>('iCol', 'vec4');
  const misc = attribute<'vec4'>('iMisc', 'vec4');
  const vel = attribute<'vec3'>('iVel', 'vec3');
  const fx = attribute<'vec4'>('iFx', 'vec4');
  const mat = new MeshBasicNodeMaterial({
    name: additive ? 'ParticlesAdditive' : 'Particles',
    transparent: true,
    depthWrite: false,
    blending: additive ? AdditiveBlending : NormalBlending,
    fog: false,
  });

  // Vertex stage: rotate the corner, or stretch it along the on-screen velocity (sparks, flame tongues).
  const corner = Fn(() => {
    const c = cos(misc.x);
    const sn = sin(misc.x);
    const x = positionGeometry.x;
    const y = positionGeometry.y;
    const p = vec2(x.mul(c).sub(y.mul(sn)), x.mul(sn).add(y.mul(c))).toVar();
    If(misc.z.notEqual(0), () => {
      const vv = vec2(dot(vel, cameraRight), dot(vel, cameraUp));
      const dir = select(length(vv).greaterThan(1e-4), normalize(vv), vec2(1, 0));
      const perp = vec2(dir.y.negate(), dir.x);
      // A negative stretch trails: the head stays where the particle is and the rest reaches back behind it
      // (a burning aircraft's flame, which must not reach forward over the airframe).
      const s = abs(misc.z);
      const lead = select(misc.z.lessThan(0), s, float(0));
      p.assign(dir.mul(x.mul(s.add(1)).sub(lead)).add(perp.mul(y)));
    });
    return p;
  })();
  mat.positionNode = billboardLocal(pos.xyz, corner.mul(pos.w));

  // The flicker's clock: each particle's own age (fx.y), which runs with the effects, so a paused picture holds still
  // (dt = 0: photo mode, a paused replay), not three's wall-clock `time`. No particle lives long enough for a float32 to
  // lose precision, so nothing wraps: a shared clock started again from 0 every 1,024 s, and every flame jumped at once.
  // Each particle's seed (misc.w) already sets its own place in the noise.
  const time = fx.y;
  const out = Fn(() => {
    const uv = positionGeometry.xy;
    const r = length(uv).toVar();
    Discard(r.greaterThan(1));
    const a = float(0).toVar();
    const rgb = col.rgb.toVar();
    const age = fx.y;
    If(misc.y.lessThan(0.5), () => {
      // Billow: noise advected with age, so it churns and rolls instead of sliding as a flat sprite.
      const q = uv
        .mul(additive ? 1.8 : 2.2)
        .add(misc.w.mul(13))
        .add(vec2(age.mul(0.9), age.mul(additive ? -2.4 : -0.6)))
        .toVar();
      const n1 = n2(q).toVar();
      const nz = (simple ? n1 : n1.mul(0.6).add(n2(q.mul(2.3).add(3.1)).mul(0.4))).toVar();
      if (additive) {
        // Flame: ragged tongues with a hot core, flickering in time. A stretched one (a tongue of a burning
        // aircraft's fire) narrows toward its tail (uv.x = -1, away from where it is going), and its noise runs
        // along it, so the edge licks instead of holding still.
        const stretched = misc.z.greaterThan(0);
        const tail = select(stretched, float(1).sub(uv.x).mul(0.3), float(0));
        const lick = select(
          stretched,
          n2(vec2(uv.x.mul(1.3).sub(time.mul(3.1)), misc.w.mul(17)))
            .sub(0.5)
            .mul(0.5),
          float(0),
        );
        const rs = length(vec2(uv.x, uv.y.mul(float(1).add(tail)).add(lick.mul(0.6))));
        const edge = rs.add(nz.sub(0.5).mul(0.95));
        a.assign(float(1).sub(smoothstep(0.05, 0.95, edge)));
        a.assign(a.mul(a.sqrt()));
        const core = float(1).sub(smoothstep(0, 0.6, edge));
        const flicker = n2(vec2(time.mul(11).add(misc.w.mul(40)), misc.w.mul(7)))
          .mul(0.5)
          .add(0.75);
        rgb.assign(
          col.rgb
            .mul(core.mul(1.6).add(0.5))
            .add(vec3(1, 0.8, 0.55).mul(core.mul(core).mul(max(col.r, 0.2)).mul(0.9)))
            .mul(flicker),
        );
      } else {
        const hard = fx.z.mul(float(1).sub(age).pow(2)).toVar();
        const dens = fx.w;
        // Eroded edge: the noise bites deeper as the billow ages; a fresh flak ball has a crisp rim.
        // A crisp ball gets a finer octave too: cauliflower lumps rather than a smooth disc.
        const lumpy = simple ? nz : mix(nz, nz.mul(0.7).add(n2(q.mul(4.7).add(7.7)).mul(0.3)), hard);
        const edge = r.add(lumpy.sub(0.5).mul(mix(0.6, 0.4, hard).add(age.mul(0.35)))).toVar();
        a.assign(float(1).sub(smoothstep(mix(0.1, 0.48, hard), mix(0.92, 0.56, hard), edge)));
        a.assign(a.mul(a).mul(float(3).sub(a.mul(2))));
        a.mulAssign(smoothstep(0, 0.3, nz.add(0.5).sub(age.mul(0.5))));
        // A normal from the quad's sphere, bent by the noise's slope: lumps catch the light.
        const sph = sqrt(max(float(0), float(1).sub(r.mul(r))));
        const g = simple ? vec2(0, 0) : vec2(n2(q.add(vec2(0.35, 0))).sub(n1), n2(q.add(vec2(0, 0.35))).sub(n1)).mul(2.4);
        const nu = uv.sub(g);
        const c = cos(misc.x);
        const sn = sin(misc.x);
        const ns = vec2(nu.x.mul(c).sub(nu.y.mul(sn)), nu.x.mul(sn).add(nu.y.mul(c)));
        const back = cross(cameraRight, cameraUp);
        const N = normalize(
          cameraRight
            .mul(ns.x)
            .add(cameraUp.mul(ns.y))
            .add(back.mul(sph.add(0.3))),
        ).toVar();
        const ndl = dot(N, u.uSunDir);
        const wrap = clamp(ndl.mul(0.6).add(0.4), 0, 1);
        // Thin smoke is lit right through; dense smoke only on its sunward side.
        const sunLit = mix(wrap.mul(0.45).add(0.55), wrap.mul(wrap), dens).toVar();
        // Forward scattering: thin edges glow when the billow is between the eye and the sun.
        const vdir = normalize(positionWorld.sub(cameraPosition));
        const fwd = clamp(dot(vdir, u.uSunDir), 0, 1).pow(6);
        sunLit.addAssign(fwd.mul(float(1).sub(a.mul(0.8))).mul(float(1.6).sub(dens)));
        const amb = mix(u.uGround, u.uSky, N.y.mul(0.5).add(0.5));
        const lit = u.uSunColor.mul(sunLit).add(amb).toVar();
        if (!simple) {
          // Fire lights nearby (fireLights.ts): a flicker of orange on the smoke over a fire.
          for (let i = 0; i < FIRE_LIGHT_SLOTS; i++) {
            const lp = firePos.element(i);
            const lc = fireCol.element(i);
            const d = lp.xyz.sub(positionWorld).toVar();
            const d2 = dot(d, d);
            const reach = clamp(float(1).sub(d2.div(lp.w.mul(lp.w))), 0, 1);
            const face = clamp(dot(N, normalize(d)).mul(0.5).add(0.6), 0, 1);
            lit.addAssign(lc.rgb.mul(reach.mul(face).div(d2.add(9))));
          }
        }
        rgb.assign(col.rgb.mul(lit));
        // Glow from inside: hottest in the core and the dense lumps, cooling into smoke.
        const heat = fx.x;
        If(heat.greaterThan(0.01), () => {
          const core = float(1).sub(smoothstep(0, 0.9, edge));
          // Hot pockets in the lumps; the thin edges cool to smoke first.
          rgb.addAssign(fireRamp(heat.mul(core.mul(0.8).add(0.2)).mul(smoothstep(0.38, 0.72, nz).mul(1.6).add(0.05))));
        });
      }
    })
      .ElseIf(misc.y.lessThan(1.5), () => {
        a.assign(float(1).sub(smoothstep(0.5, 1, r)));
      })
      .Else(() => {
        if (additive) return;
        // Flame (FLAME_SHAPE): a puff stretched along its motion (corner()), its edge torn by noise that flows toward
        // its tail and churns with age, narrowing toward the tail. Its colour comes from its temperature: hottest in
        // the core, cooling toward the ragged edge and with age (fx.x), flickering. Drawn "over" what is behind it, not
        // added, so overlapping puffs never sum to white; the glow comes from the bloom.
        const heat = fx.x;
        const q0 = vec2(uv.x.mul(1.1).add(age.mul(2.6)).add(time.mul(0.8)), uv.y.mul(1.7))
          .add(misc.w.mul(17))
          .toVar();
        const q = simple
          ? q0
          : q0
              .add(
                vec2(n2(q0.mul(0.6)), n2(q0.mul(0.6).add(5.2)))
                  .sub(0.5)
                  .mul(1.3),
              )
              .toVar();
        const nz = (
          simple
            ? n2(q)
            : n2(q)
                .mul(0.5)
                .add(n2(q.mul(2.1).add(1.7)).mul(0.3))
                .add(n2(q.mul(4.3).add(4.1)).mul(0.2))
        ).toVar();
        const taper = float(1).add(float(1).sub(uv.x).mul(0.4));
        const rs = length(vec2(uv.x, uv.y.mul(taper)));
        const edge = rs.add(nz.sub(0.5).mul(1.15)).add(age.mul(0.3)).toVar();
        a.assign(float(1).sub(smoothstep(0.5, 0.82, edge)));
        const flicker = n2(vec2(time.mul(9).add(misc.w.mul(40)), misc.w.mul(7)))
          .mul(0.3)
          .add(0.85);
        const t = heat
          .mul(clamp(float(1.45).sub(edge.mul(0.9)), 0, 1.3))
          .mul(nz.mul(0.5).add(0.75))
          .mul(flicker)
          .toVar();
        // The coolest, outermost wisps thin away into the smoke, and nothing reaches the quad's rim, which cut
        // a hard edge where the torn edge ran past it (a balloon's flames).
        a.mulAssign(smoothstep(0.03, 0.16, t).mul(float(1).sub(smoothstep(0.72, 0.98, r))));
        rgb.assign(sceneDecode(flameRamp(t)));
      });
    a.mulAssign(col.w);
    // Behind or inside a volumetric cloud, the cloud between dims the particle (cloudAccumulation.ts).
    a.mulAssign(cloudVeil(positionView.length()));
    Discard(a.lessThan(0.003));
    const dist = positionView.z.negate();
    const f = float(1).sub(exp(u.uFogDensity.mul(u.uFogDensity).mul(dist).mul(dist).negate()));
    const hazed = (additive ? rgb.mul(float(1).sub(f)) : hazeMix(rgb, hazeColor.rgb, f)).toVar();
    return vec4(hazed, a);
  })();
  mat.colorNode = out.rgb;
  mat.opacityNode = out.a;
  return withUniforms(mat, u);
}

/** Particles a pool may hold: the sort packs an index below this into each key. */
const KEY_SLOTS = 2 ** 20;
/** The deepest depth the sort tells apart, in centimeters (10,000 km): keys stay exact doubles. */
const KEY_MAX_CM = 1e9;

export class ParticlePool {
  readonly mesh: Mesh;
  private readonly cap: number;
  private n = 0;
  // Simulation state (SoA)
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly size: Float32Array; // size0, size1
  private readonly col: Float32Array;
  private readonly alpha: Float32Array; // a0, a1
  private readonly phys: Float32Array; // drag, lift, windFollow, spin
  private readonly misc: Float32Array; // rot, shape, stretch, seed
  private readonly fxs: Float32Array; // heat, heatTau, hard, dens
  private readonly fade: Float32Array; // fadeIn seconds, 0 = a twelfth of the life
  /** Sort keys: depth along the camera's view in centimeters, times KEY_SLOTS, plus the particle's index. */
  private readonly keys: Float64Array;
  private readonly view = new Vector3();
  private readonly wind = new Vector3();
  // GPU attributes
  private readonly aPos: InstancedBufferAttribute;
  private readonly aCol: InstancedBufferAttribute;
  private readonly aMisc: InstancedBufferAttribute;
  private readonly aVel: InstancedBufferAttribute;
  private readonly aFx: InstancedBufferAttribute;
  private readonly geo: InstancedBufferGeometry;
  private readonly attrs: readonly InstancedBufferAttribute[];
  private readonly ranges: { start: number; count: number }[];
  readonly material: ParticleMaterial;

  constructor(capacity: number, additive: boolean, opts: ParticleOptions = {}) {
    this.cap = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.age = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.size = new Float32Array(capacity * 2);
    this.col = new Float32Array(capacity * 3);
    this.alpha = new Float32Array(capacity * 2);
    this.phys = new Float32Array(capacity * 4);
    this.misc = new Float32Array(capacity * 4);
    this.fxs = new Float32Array(capacity * 4);
    this.fade = new Float32Array(capacity);
    this.keys = new Float64Array(capacity);
    if (capacity > KEY_SLOTS) throw new Error(`A particle pool holds at most ${KEY_SLOTS}.`);
    const quad = new PlaneGeometry(2, 2);
    this.geo = new InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    // Not DynamicDrawUsage: three r188 uploads such a buffer for every render() call, changed or not. update() sets needsUpdate.
    const mk = (n: number) => new InstancedBufferAttribute(new Float32Array(capacity * n), n);
    this.aPos = mk(4);
    this.aCol = mk(4);
    this.aMisc = mk(4);
    this.aVel = mk(3);
    this.aFx = mk(4);
    this.geo.setAttribute('iPos', this.aPos);
    this.geo.setAttribute('iCol', this.aCol);
    this.geo.setAttribute('iMisc', this.aMisc);
    this.geo.setAttribute('iVel', this.aVel);
    this.geo.setAttribute('iFx', this.aFx);
    this.attrs = [this.aPos, this.aCol, this.aMisc, this.aVel, this.aFx];
    this.ranges = this.attrs.map(() => ({ start: 0, count: 0 }));
    this.geo.instanceCount = 0;
    this.material = createParticleMaterial(additive, opts);
    this.mesh = new Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 21 : 20;
  }

  get count(): number {
    return this.n;
  }

  /** Free slots before spawning starts replacing live particles. */
  get room(): number {
    return this.cap - this.n;
  }

  /** Drop every particle. */
  clear(): void {
    this.n = 0;
    this.geo.instanceCount = 0;
  }

  spawn(s: ParticleSpawn): void {
    const age = s.age ?? 0;
    if (age >= s.life) return;
    let i: number;
    if (this.n < this.cap) i = this.n++;
    else {
      // Replace the oldest-by-fraction particle.
      i = Math.floor(Math.random() * this.cap);
    }
    this.pos[i * 3] = s.x;
    this.pos[i * 3 + 1] = s.y;
    this.pos[i * 3 + 2] = s.z;
    this.vel[i * 3] = s.vx ?? 0;
    this.vel[i * 3 + 1] = s.vy ?? 0;
    this.vel[i * 3 + 2] = s.vz ?? 0;
    this.age[i] = 0;
    this.life[i] = s.life;
    this.size[i * 2] = s.size0;
    this.size[i * 2 + 1] = s.size1;
    const c = s.color;
    if (c instanceof Color) {
      this.col[i * 3] = c.r;
      this.col[i * 3 + 1] = c.g;
      this.col[i * 3 + 2] = c.b;
    } else {
      this.col[i * 3] = c[0];
      this.col[i * 3 + 1] = c[1];
      this.col[i * 3 + 2] = c[2];
    }
    this.alpha[i * 2] = s.alpha0 ?? 1;
    this.alpha[i * 2 + 1] = s.alpha1 ?? 0;
    this.phys[i * 4] = s.drag ?? 0;
    this.phys[i * 4 + 1] = s.lift ?? 0;
    this.phys[i * 4 + 2] = s.windFollow ?? 0;
    this.phys[i * 4 + 3] = s.spin ?? 0;
    this.misc[i * 4] = Math.random() * Math.PI * 2;
    this.misc[i * 4 + 1] = s.shape ?? 0;
    this.misc[i * 4 + 2] = s.stretch ?? 0;
    this.misc[i * 4 + 3] = Math.random();
    this.fxs[i * 4] = s.heat ?? 0;
    this.fxs[i * 4 + 1] = s.heatTau ?? 0.4;
    this.fxs[i * 4 + 2] = s.hard ?? 0;
    this.fxs[i * 4 + 3] = s.dens ?? 0.7;
    this.fade[i] = s.fadeIn ?? 0;
    if (age > 0) this.age0(i, age);
  }

  /** Move particle `i`, just born, on by `t` seconds of its own motion: update()'s, solved for one long step. */
  private age0(i: number, t: number): void {
    const drag = this.phys[i * 4];
    const lift = this.phys[i * 4 + 1];
    const wf = this.phys[i * 4 + 2];
    const k = Math.exp(-drag * t);
    for (let c = 0; c < 3; c++) {
      const w = c === 0 ? this.wind.x : c === 1 ? this.wind.y : this.wind.z;
      const v0 = this.vel[i * 3 + c];
      const a = c === 1 ? lift : 0;
      if (drag > 1e-6) {
        // v' = drag (w wf - v) + a: it settles at w wf + a / drag.
        const end = w * wf + a / drag;
        this.pos[i * 3 + c] += end * t + ((v0 - end) * (1 - k)) / drag;
        this.vel[i * 3 + c] = end + (v0 - end) * k;
      } else {
        this.pos[i * 3 + c] += v0 * t + 0.5 * a * t * t;
        this.vel[i * 3 + c] = v0 + a * t;
      }
    }
    this.age[i] = t;
    this.misc[i * 4] += this.phys[i * 4 + 3] * t;
  }

  private kill(i: number): void {
    const j = --this.n;
    if (i === j) return;
    const cp = (arr: Float32Array, k: number) => {
      for (let c = 0; c < k; c++) arr[i * k + c] = arr[j * k + c];
    };
    cp(this.pos, 3);
    cp(this.vel, 3);
    this.age[i] = this.age[j];
    this.life[i] = this.life[j];
    cp(this.size, 2);
    cp(this.col, 3);
    cp(this.alpha, 2);
    cp(this.phys, 4);
    cp(this.misc, 4);
    cp(this.fxs, 4);
    this.fade[i] = this.fade[j];
  }

  update(dt: number, wind: Vector3, camera: Camera, sort: boolean): void {
    this.wind.copy(wind);
    for (let i = 0; i < this.n; i++) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        this.kill(i);
        i--;
        continue;
      }
      const drag = this.phys[i * 4];
      const lift = this.phys[i * 4 + 1];
      const wf = this.phys[i * 4 + 2];
      const k = Math.exp(-drag * dt);
      for (let c = 0; c < 3; c++) {
        const w = c === 0 ? wind.x : c === 1 ? wind.y : wind.z;
        let v = this.vel[i * 3 + c];
        v = w * wf + (v - w * wf) * k;
        if (c === 1) v += lift * dt;
        this.vel[i * 3 + c] = v;
        this.pos[i * 3 + c] += v * dt;
      }
      this.misc[i * 4] += this.phys[i * 4 + 3] * dt;
    }
    // Back-to-front order for alpha pools, every frame: a flame and the smoke round it swap places as the camera
    // moves and as puffs are born and die, and an order kept from an earlier frame (the old rule sorted every third
    // frame, and reused that order only while the count held) pops. The order is by depth along the view, not by
    // distance: billboards lie parallel to the picture, so of two that overlap the deeper one is behind, though it
    // may be nearer the eye (and distance swaps them as the camera slides sideways). Each key is the depth in
    // centimeters (none behind the eye, which sees nothing there) above the particle's index, so the typed array's
    // own numeric sort (no comparator, no copies; the view of the live keys is the one object it makes) orders them,
    // nearest first; the loop below reads them from the far end.
    const keys = sort && this.n > 1 ? this.keys.subarray(0, this.n) : null;
    if (keys) {
      const e = camera.matrixWorld.elements;
      camera.getWorldDirection(this.view);
      const cx = e[12],
        cy = e[13],
        cz = e[14],
        fx = this.view.x,
        fy = this.view.y,
        fz = this.view.z;
      for (let i = 0; i < this.n; i++) {
        const depth = (this.pos[i * 3] - cx) * fx + (this.pos[i * 3 + 1] - cy) * fy + (this.pos[i * 3 + 2] - cz) * fz;
        keys[i] = Math.min(KEY_MAX_CM, Math.max(0, Math.floor(depth * 100))) * KEY_SLOTS + i;
      }
      keys.sort();
    }
    const P = this.aPos.array as Float32Array;
    const C = this.aCol.array as Float32Array;
    const M = this.aMisc.array as Float32Array;
    const V = this.aVel.array as Float32Array;
    const X = this.aFx.array as Float32Array;
    for (let o = 0; o < this.n; o++) {
      const i = keys ? keys[this.n - 1 - o] % KEY_SLOTS : o;
      const t = this.age[i] / this.life[i];
      const s = this.size[i * 2] + (this.size[i * 2 + 1] - this.size[i * 2]) * Math.sqrt(t);
      const a0 = this.alpha[i * 2],
        a1 = this.alpha[i * 2 + 1];
      // Fade in quickly (over fadeIn seconds, smoothly, or a twelfth of the life), then toward a1.
      const fi = this.fade[i];
      const u = fi > 0 ? Math.min(1, this.age[i] / fi) : 0;
      const a = (fi > 0 ? u * u * (3 - 2 * u) : Math.min(1, t * 12)) * (a0 + (a1 - a0) * t);
      P[o * 4] = this.pos[i * 3];
      P[o * 4 + 1] = this.pos[i * 3 + 1];
      P[o * 4 + 2] = this.pos[i * 3 + 2];
      P[o * 4 + 3] = s;
      C[o * 4] = this.col[i * 3];
      C[o * 4 + 1] = this.col[i * 3 + 1];
      C[o * 4 + 2] = this.col[i * 3 + 2];
      C[o * 4 + 3] = a;
      M[o * 4] = this.misc[i * 4];
      M[o * 4 + 1] = this.misc[i * 4 + 1];
      M[o * 4 + 2] = this.misc[i * 4 + 2];
      M[o * 4 + 3] = this.misc[i * 4 + 3];
      V[o * 3] = this.vel[i * 3];
      V[o * 3 + 1] = this.vel[i * 3 + 1];
      V[o * 3 + 2] = this.vel[i * 3 + 2];
      const heat0 = this.fxs[i * 4];
      X[o * 4] = heat0 > 0 ? heat0 * Math.exp(-this.age[i] / this.fxs[i * 4 + 1]) : 0;
      X[o * 4 + 1] = t;
      X[o * 4 + 2] = this.fxs[i * 4 + 2];
      X[o * 4 + 3] = this.fxs[i * 4 + 3];
    }
    this.geo.instanceCount = this.n;
    if (this.n === 0) return; // nothing to upload, and WebGL takes a range of length 0 as the whole buffer
    // One range object per attribute, kept: addUpdateRange would make a new one each frame.
    for (let k = 0; k < this.attrs.length; k++) {
      const a = this.attrs[k];
      const range = this.ranges[k];
      range.count = this.n * a.itemSize;
      a.updateRanges.length = 0;
      a.updateRanges.push(range);
      a.needsUpdate = true;
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
  }
}
