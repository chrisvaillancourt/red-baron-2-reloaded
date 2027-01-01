/**
 * The cloud shape: where the volumetric clouds have water, and how much (docs/world.md, "Clouds").
 *
 * The clouds are the AI's: each body is a heap of domes on a flat base (`CloudBody.domes`, src/world/clouds.ts).
 * `CloudMap` writes them into a 2D map in the drifting frame, one texel per ~150 m, with four numbers per texel: the
 * `q = 1 - ρ²/r²` of the dome whose column reaches highest there (negative outside it), the flat base, that dome's
 * height and the heap's tallest crown. From those the envelope `DOME_GAIN (q - s⁴/h⁴)` is the AI's density for that
 * dome (`envelopeCpu`). A second, two-channel map (`aux`) holds the distance to the nearest cloud, the only number a
 * ray reads in empty air, and how far downwind in its body the texel is. Noise at three scales (billows, lobes, and
 * cells near the camera) then carves the surface, wisps thin the edges, more downwind, and the base stays flat. The
 * core stays at the AI's density, so a line of sight through a cloud is as opaque here as the AI thinks
 * (cloudShape.test.ts measures the difference). Heavy overcast adds the AI's stratus slab, shaped into a
 * stratocumulus sheet with a rolling base.
 *
 * `cloudDensity` (TSL) and `densityCpu` (its CPU twin, for the parity test) are the same arithmetic.
 */
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, RGFormat, RGBAFormat, Vector4 } from 'three';
import { Fn, If, float, max, min, mix, smoothstep, texture, texture3D, vec2, vec3 } from 'three/tsl';
import type { Data3DTexture } from 'three';
import type { Node } from 'three/webgpu';
import type { Weather } from '../../core/types';
import { BASE_RAMP_M, CLOUD_CELL, DOME_GAIN, type CloudBody, type CloudField } from '../../world/clouds';
import { DETAIL_N, SHAPE_N, sampleVolume, type CloudNoise } from './cloudNoise';

type F = Node<'float'>;
type V3 = Node<'vec3'>;

/** Texels across the map. */
export const MAP_N = 512;
/** One optical depth per this many metres of density 1: the AI's OPAQUE_PATH_M (world/clouds.ts). */
export const OPAQUE_PATH_M = 80;
/** Metres per period of the shape volume, and of the two detail octaves. */
export const SHAPE_M = 1800;
/** The second, finer shape octave: its period as a share of SHAPE_M, and its weight. */
export const SHAPE_FINE = { scale: 0.38, weight: 0.35 } as const;
export const DETAIL_M = [430, 120] as const;
/**
 * Extinction factor on the carved density, so that the mean optical depth along lines of sight equals the AI's
 * (carving removes water at the edges). Fitted by cloudShape.test.ts over many sight lines.
 */
export const EXTINCTION_GAIN = 1.1;

/** The AI's stratus slab under heavy overcast (CloudField.densityAt), or null. */
export function overcastSlab(w: Weather): { lo: number; hi: number; density: number } | null {
  if (w.cloudCover <= 0.6) return null;
  return { lo: w.cloudBaseM + 40, hi: w.cloudBaseM + (w.cloudTopM - w.cloudBaseM) * 0.6, density: Math.min(1, (w.cloudCover - 0.6) * 3) };
}

/** The 2D body map, in the drifting frame, around a centre that moves in whole texels. */
export class CloudMap {
  readonly texture: DataTexture;
  /** Float copy of the texels (c, middle, half thickness, relief), for the CPU twin. */
  readonly values = new Float32Array(MAP_N * MAP_N * 4);
  private readonly half = new Uint16Array(MAP_N * MAP_N * 4);
  /** The second map: distance to the nearest cloud (m) and how far downwind (0..1); and its float copy. */
  readonly aux: DataTexture;
  readonly auxValues = new Float32Array(MAP_N * MAP_N * 2);
  private readonly auxHalf = new Uint16Array(MAP_N * MAP_N * 2);
  /** x0, z0 of the map's corner in the drifting frame, and 1 / span. */
  readonly rect = new Vector4(0, 0, 1, 1);
  /** Highest cloud top in the map, metres, for the ray's band. */
  top = 0;
  builds = 0;
  lastBuildMs = 0;

  constructor(readonly span: number) {
    this.texture = new DataTexture(this.half, MAP_N, MAP_N, RGBAFormat, HalfFloatType);
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.wrapS = ClampToEdgeWrapping;
    this.texture.wrapT = ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
    this.aux = new DataTexture(this.auxHalf, MAP_N, MAP_N, RGFormat, HalfFloatType);
    this.aux.minFilter = LinearFilter;
    this.aux.magFilter = LinearFilter;
    this.aux.wrapS = ClampToEdgeWrapping;
    this.aux.wrapT = ClampToEdgeWrapping;
    this.aux.generateMipmaps = false;
    this.aux.needsUpdate = true;
  }

  get texel(): number {
    return this.span / MAP_N;
  }

  /** The map's centre, drifting frame. */
  centerX = 1e12;
  centerZ = 1e12;

  /** Rebuild around drifting-frame point (fx, fz). */
  build(field: CloudField, fx: number, fz: number): void {
    const t0 = performance.now();
    const texel = this.texel;
    const cx = Math.round(fx / texel) * texel;
    const cz = Math.round(fz / texel) * texel;
    this.centerX = cx;
    this.centerZ = cz;
    const x0 = cx - this.span / 2;
    const z0 = cz - this.span / 2;
    this.rect.set(x0, z0, 1 / this.span, 1 / this.span);
    const v = this.values;
    const w = field.weather;
    for (let k = 0; k < MAP_N * MAP_N; k++) {
      v[k * 4] = -3;
      v[k * 4 + 1] = w.cloudBaseM;
      v[k * 4 + 2] = 200;
      v[k * 4 + 3] = 200;
    }
    let top = w.cloudTopM;
    const dist = new Float32Array(MAP_N * MAP_N).fill(1e6);
    /** Per texel, how high the chosen dome's column reaches (m, or its q when outside every dome), and its body. */
    const score = new Float32Array(MAP_N * MAP_N).fill(-1e9);
    const owner: CloudBody[] = [];
    const wl = Math.hypot(w.wind[0], w.wind[2]);
    const wx = wl > 0.5 ? w.wind[0] / wl : 0;
    const wz = wl > 0.5 ? w.wind[2] / wl : 0;
    if (!field.clear) {
      const i0 = Math.floor(x0 / CLOUD_CELL) - 1;
      const i1 = Math.floor((x0 + this.span) / CLOUD_CELL) + 1;
      const j0 = Math.floor(z0 / CLOUD_CELL) - 1;
      const j1 = Math.floor((z0 + this.span) / CLOUD_CELL) + 1;
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++)
          for (const b of field.bodiesInCell(i, j)) {
            top = Math.max(top, b.crown);
            for (const d of b.domes) {
              // q is written out to twice the radius (q = -3) so that the linear filter sees the true quadratic.
              const reach = d.r * 2;
              const ua = Math.max(0, Math.floor((d.x - reach - x0) / texel));
              const ub = Math.min(MAP_N - 1, Math.ceil((d.x + reach - x0) / texel));
              const va = Math.max(0, Math.floor((d.z - reach - z0) / texel));
              const vb = Math.min(MAP_N - 1, Math.ceil((d.z + reach - z0) / texel));
              const inv = 1 / (d.r * d.r);
              for (let y = va; y <= vb; y++) {
                const dz = z0 + (y + 0.5) * texel - d.z;
                for (let x = ua; x <= ub; x++) {
                  const dx = x0 + (x + 0.5) * texel - d.x;
                  const q = 1 - (dx * dx + dz * dz) * inv;
                  const k = y * MAP_N + x;
                  // The dome whose column reaches highest here; outside every dome, the nearest (largest q).
                  const s = q > 0 ? d.h * Math.sqrt(Math.sqrt(q)) : q;
                  if (s > score[k]) {
                    score[k] = s;
                    v[k * 4] = q;
                    v[k * 4 + 1] = b.floor;
                    v[k * 4 + 2] = d.h;
                    v[k * 4 + 3] = b.crown - b.floor;
                    owner[k] = b;
                  }
                  // Billows push the surface out to about q = -0.35 (BILLOW): the jump must stop short of that.
                  if (q > -1.2) dist[k] = 0;
                }
              }
            }
          }
    }
    // How far downwind in its body each texel is.
    const rv = this.auxValues;
    for (let y = 0; y < MAP_N; y++)
      for (let x = 0; x < MAP_N; x++) {
        const k = y * MAP_N + x;
        const b = owner[k];
        rv[k * 2 + 1] = 0;
        if (!b) continue;
        const along = ((x0 + (x + 0.5) * texel - b.cx) * wx + (z0 + (y + 0.5) * texel - b.cz) * wz) / (Math.max(b.rx, b.rz) * 0.75);
        rv[k * 2 + 1] = smooth(0.1, 0.9, along);
      }
    // Chamfer distance transform (texels), two passes.
    const g = Math.SQRT2;
    for (let y = 1; y < MAP_N; y++)
      for (let x = 1; x < MAP_N - 1; x++) {
        const k = y * MAP_N + x;
        dist[k] = Math.min(dist[k], dist[k - 1] + 1, dist[k - MAP_N] + 1, dist[k - MAP_N - 1] + g, dist[k - MAP_N + 1] + g);
      }
    for (let y = MAP_N - 2; y >= 0; y--)
      for (let x = MAP_N - 2; x > 0; x--) {
        const k = y * MAP_N + x;
        dist[k] = Math.min(dist[k], dist[k + 1] + 1, dist[k + MAP_N] + 1, dist[k + MAP_N + 1] + g, dist[k + MAP_N - 1] + g);
      }
    const h = this.half;
    for (let k = 0; k < MAP_N * MAP_N; k++) {
      v[k * 4] = Math.max(-3, v[k * 4]);
      rv[k * 2] = Math.min(60_000, Math.max(0, dist[k] - 1.5) * texel);
      for (let c = 0; c < 4; c++) h[k * 4 + c] = DataUtils.toHalfFloat(v[k * 4 + c]);
    }
    for (let k = 0; k < MAP_N * MAP_N * 2; k++) this.auxHalf[k] = DataUtils.toHalfFloat(rv[k]);
    // Billows lift a crown by up to about a fifth of its height.
    this.top = top + 60 + 0.25 * (top - w.cloudBaseM);
    this.texture.needsUpdate = true;
    this.aux.needsUpdate = true;
    this.builds++;
    this.lastBuildMs = performance.now() - t0;
  }

  /** Bilinear read of the float copy, as the GPU's linear filter (drifting-frame x, z). */
  sample(fx: number, fz: number, out: [number, number, number, number]): [number, number, number, number] {
    const u = (fx - this.rect.x) * this.rect.z * MAP_N - 0.5;
    const w = (fz - this.rect.y) * this.rect.w * MAP_N - 0.5;
    const x0 = Math.max(0, Math.min(MAP_N - 1, Math.floor(u)));
    const y0 = Math.max(0, Math.min(MAP_N - 1, Math.floor(w)));
    const x1 = Math.min(MAP_N - 1, x0 + 1);
    const y1 = Math.min(MAP_N - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, u - x0));
    const ty = Math.max(0, Math.min(1, w - y0));
    const v = this.values;
    for (let c = 0; c < 4; c++) {
      const a = v[(y0 * MAP_N + x0) * 4 + c] * (1 - tx) + v[(y0 * MAP_N + x1) * 4 + c] * tx;
      const b = v[(y1 * MAP_N + x0) * 4 + c] * (1 - tx) + v[(y1 * MAP_N + x1) * 4 + c] * tx;
      out[c] = a * (1 - ty) + b * ty;
    }
    return out;
  }

  /** Bilinear read of the second map (drifting-frame x, z). */
  sampleAux(fx: number, fz: number, out: [number, number]): [number, number] {
    const u = (fx - this.rect.x) * this.rect.z * MAP_N - 0.5;
    const w = (fz - this.rect.y) * this.rect.w * MAP_N - 0.5;
    const x0 = Math.max(0, Math.min(MAP_N - 1, Math.floor(u)));
    const y0 = Math.max(0, Math.min(MAP_N - 1, Math.floor(w)));
    const x1 = Math.min(MAP_N - 1, x0 + 1);
    const y1 = Math.min(MAP_N - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, u - x0));
    const ty = Math.max(0, Math.min(1, w - y0));
    const v = this.auxValues;
    for (let c = 0; c < 2; c++) {
      const a = v[(y0 * MAP_N + x0) * 2 + c] * (1 - tx) + v[(y0 * MAP_N + x1) * 2 + c] * tx;
      const b = v[(y1 * MAP_N + x0) * 2 + c] * (1 - tx) + v[(y1 * MAP_N + x1) * 2 + c] * tx;
      out[c] = a * (1 - ty) + b * ty;
    }
    return out;
  }

  dispose(): void {
    this.texture.dispose();
    this.aux.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------
// The shared arithmetic. `sat` and `smooth` as GLSL's clamp and smoothstep.

function sat(x: number): number {
  return Math.min(1, Math.max(0, x));
}
function smooth(a: number, b: number, x: number): number {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/**
 * Shape-noise displacement of the envelope: the two octaves' mean (their spread is about 0.1, so `gain` scales one
 * spread to 0.4 of the envelope), and the share of that at the base and at the top.
 */
export const BILLOW = { mean: 0.607, gain: 2, base: 0.5, top: 1.0 };
/**
 * The edge: the carved envelope becomes cloud above `edge` and solid `1/sharp` above that. The AI's density
 * fades over the outer 40 % of a body, which drawn as it is looks like cotton wool; real cumulus ends in a crisp
 * surface. This puts the surface near where the AI's line of sight stops seeing through (cloudShape.test.ts).
 */
export const EDGE = { edge: 0.24, sharp: 3.5 };

/**
 * How the envelope is carved, from its unclamped value `e` (1.5 (c - dy²), negative outside the AI's ellipsoid),
 * height in the body h (0 base..1 top) and the two noises. The billows move the surface both out and in by the
 * same amount on average, so a cloud keeps the AI's opacity; wisps then thin only the soft edge.
 */
export function carveCpu(e: number, h: number, shape: number, detail: number | null, wisp = 0): number {
  const amp = BILLOW.base + (BILLOW.top - BILLOW.base) * h;
  let d = sat((e + amp * BILLOW.gain * (shape - BILLOW.mean) - EDGE.edge) * (EDGE.sharp / (1 + 1.5 * wisp)));
  if (detail !== null && d > 0) {
    // Wispy at the base and downwind, billowing above.
    const k = sat((detail - 0.35) * 2.5);
    const w = k + (1 - 2 * k) * (1 - sat(h * 3));
    const er = Math.min(0.9, w * 0.6 * (1 + wisp) * (1 - smooth(0.1, 0.8, d)));
    d = sat((d - er) / (1 - er));
  }
  return d;
}

/**
 * Envelope at height y for one texel of the map: the AI's density for that texel's dome before clamping,
 * DOME_GAIN (q - s⁴/h⁴) with s the height above the flat base (and s = 0 below it, so the base is flat), the soft
 * base layer as the AI's, and the height in the whole heap (0 base .. 1 tallest crown).
 */
export function envelopeCpu(q: number, floor: number, h: number, y: number, heap = h): { e: number; base: number; h: number } {
  const s = y - floor;
  const dy = Math.max(s, 0) / h;
  return { e: DOME_GAIN * (q - dy * dy * dy * dy), base: sat(s / BASE_RAMP_M + 0.5), h: sat(s / Math.max(heap, 40)) };
}

export interface ShapeInputs {
  map: CloudMap;
  noise: CloudNoise;
  weather: Weather;
}

const _m: [number, number, number, number] = [0, 0, 0, 0];
const _r: [number, number] = [0, 0];

/** CPU twin of `cloudDensity`: carved density 0..1 at drifting-frame point (fx, y, fz). */
export function densityCpu(s: ShapeInputs, fx: number, y: number, fz: number, detail = true): number {
  const m = s.map.sample(fx, fz, _m);
  const r = s.map.sampleAux(fx, fz, _r);
  let d = 0;
  const { e, base, h } = envelopeCpu(m[0], m[1], m[2], y, m[3]);
  if (e > -1.2 && base > 0) {
    const fine = SHAPE_M * SHAPE_FINE.scale;
    const big = sampleVolume(s.noise.shape, SHAPE_N, fx / SHAPE_M, (y * 1.3) / SHAPE_M, fz / SHAPE_M);
    const shape = detail
      ? big * (1 - SHAPE_FINE.weight) +
        sampleVolume(s.noise.shape, SHAPE_N, fx / fine + 0.31, y / fine, fz / fine + 0.57) * SHAPE_FINE.weight
      : big;

    const det = detail
      ? sampleVolume(s.noise.detail, DETAIL_N, fx / DETAIL_M[0], y / DETAIL_M[0], fz / DETAIL_M[0]) * 0.65 +
        sampleVolume(s.noise.detail, DETAIL_N, fx / DETAIL_M[1], y / DETAIL_M[1], fz / DETAIL_M[1]) * 0.35
      : null;
    d = carveCpu(e, h, shape, det, detail ? r[1] : 0) * base;
  }
  const slab = overcastSlab(s.weather);
  if (slab) d = Math.max(d, slabCpu(s, slab, fx, y, fz));
  return d;
}

/** The stratocumulus sheet: the AI's slab with a rolling base and top, and cells inside. */
export function slabCpu(s: ShapeInputs, slab: { lo: number; hi: number; density: number }, fx: number, y: number, fz: number): number {
  const roll = sampleVolume(s.noise.shape, SHAPE_N, fx / 5200, 0.37, fz / 5200);
  const lo = slab.lo + (roll - BILLOW.mean) * 900;
  const hi = slab.hi + (roll - BILLOW.mean) * 1200;
  const inside = smooth(lo - 30, lo + 50, y) * (1 - smooth(hi - 90, hi, y));
  if (inside <= 0) return 0;
  const cells =
    sampleVolume(s.noise.shape, SHAPE_N, fx / SLAB.cell, (y * 1.6) / SLAB.cell, fz / SLAB.cell) * 0.65 +
    sampleVolume(s.noise.shape, SHAPE_N, fx / SLAB.fine + 0.5, y / SLAB.fine, fz / SLAB.fine) * 0.35;
  const cover = Math.min(1, slab.density * SLAB.cover);
  const k = sat((((cells - BILLOW.mean) / SLAB.sd - (SLAB.th0 - SLAB.th1 * cover)) / SLAB.soft) * inside);
  return k * Math.min(1, slab.density / Math.max(cover, 0.05) + 0.12);
}

/**
 * The stratocumulus cells: the AI's slab density d covers a share `cover`·d of the sky with cells (the rest are
 * gaps), where the cell noise (in units of its spread, `sd`; periods `cell` and `fine` metres) is above
 * `th0 - th1 · share`; `soft` is how soft a cell's edge is. So a thin slab is scattered cells with sky between, and a thick one a deck with rolls.
 */
export const SLAB = { cover: 1.25, sd: 0.134 * 0.85, th0: 1.6, th1: 3.4, soft: 0.6, cell: 4200, fine: 1500 } as const;

// ---------------------------------------------------------------------------------------------------------
// TSL.

export interface ShapeUniforms {
  /** The map (CloudMap.texture) and the second map (CloudMap.aux). */
  map: DataTexture;
  aux: DataTexture;
  /** x0, z0, 1/span, 1/span (CloudMap.rect). */
  rect: Node<'vec4'>;
  shape: Data3DTexture;
  detail: Data3DTexture;
  /** Overcast slab: lo, hi, density (density 0 = none). */
  slab: Node<'vec3'>;
}

/** Map texel at drifting-frame (x, z): c, middle, half thickness, distance to the nearest cloud. */
export function mapAt(u: ShapeUniforms, fxz: Node<'vec2'>): Node<'vec4'> {
  return texture(u.map, fxz.sub(u.rect.xy).mul(u.rect.zw)).level(float(0));
}

const vol = (t: Data3DTexture, p: V3): F => (texture3D(t, p).level(float(0)) as unknown as Node<'vec4'>).x;

/** Second map texel at drifting-frame (x, z): distance to the nearest cloud, downwind share. */
export function auxAt(u: ShapeUniforms, fxz: Node<'vec2'>): Node<'vec4'> {
  return texture(u.aux, fxz.sub(u.rect.xy).mul(u.rect.zw)).level(float(0));
}

/**
 * Carved density at drifting-frame point `q`, given its map texel `m`. `fine` adds the detail noise and the
 * downwind wisps (`wisp`, from the second map: near the camera, and not in the light rays toward the sun).
 */
export function cloudDensity(u: ShapeUniforms, q: V3, m: Node<'vec4'>, fine: boolean, wispIn: F | null = null): F {
  const d = float(0).toVar();
  const s = q.y.sub(m.y).toVar();
  const dy = max(s, 0).div(m.z).toVar();
  const dy2 = dy.mul(dy).toVar();
  const e = float(DOME_GAIN)
    .mul(m.x.sub(dy2.mul(dy2)))
    .toVar();
  const base = s.div(BASE_RAMP_M).add(0.5).clamp(0, 1).toVar();
  If(e.greaterThan(-1.2).and(base.greaterThan(0)), () => {
    const h = s.div(max(m.w, 40)).clamp(0, 1).toVar();
    const wisp = fine && wispIn ? wispIn : float(0);
    // The coarse density (light toward the sun, the ground shadows, clouds beyond the detail range) skips the
    // finer octave: a third of its reads, for detail too small to see in a shadow or at that range.
    const big = vol(u.shape, q.mul(vec3(1, 1.3, 1)).div(SHAPE_M));
    const shape = fine
      ? big.mul(1 - SHAPE_FINE.weight).add(vol(u.shape, q.div(SHAPE_M * SHAPE_FINE.scale).add(vec3(0.31, 0, 0.57))).mul(SHAPE_FINE.weight))
      : big;
    const amp = float(BILLOW.base).add(h.mul(BILLOW.top - BILLOW.base));
    d.assign(
      e
        .add(amp.mul(BILLOW.gain).mul(shape.sub(BILLOW.mean)))
        .sub(EDGE.edge)
        .mul(float(EDGE.sharp).div(wisp.mul(1.5).add(1)))
        .clamp(0, 1),
    );
    if (fine) {
      If(d.greaterThan(0), () => {
        const det = vol(u.detail, q.div(DETAIL_M[0]))
          .mul(0.65)
          .add(vol(u.detail, q.div(DETAIL_M[1])).mul(0.35))
          .toVar();
        const k = det.sub(0.35).mul(2.5).clamp(0, 1).toVar();
        const w = k.add(
          float(1)
            .sub(k.mul(2))
            .mul(float(1).sub(h.mul(3).clamp(0, 1))),
        );
        const er = min(
          w
            .mul(0.6)
            .mul(wisp.add(1))
            .mul(float(1).sub(smoothstep(0.1, 0.8, d))),
          0.9,
        ).toVar();
        d.assign(d.sub(er).div(float(1).sub(er)).clamp(0, 1));
      });
    }
    d.mulAssign(base);
  });
  If(u.slab.z.greaterThan(0), () => {
    const roll = vol(u.shape, vec3(q.x.div(5200), 0.37, q.z.div(5200))).toVar();
    const lo = u.slab.x.add(roll.sub(BILLOW.mean).mul(900));
    const hi = u.slab.y.add(roll.sub(BILLOW.mean).mul(1200));
    const inside = smoothstep(lo.sub(30), lo.add(50), q.y)
      .mul(float(1).sub(smoothstep(hi.sub(90), hi, q.y)))
      .toVar();
    If(inside.greaterThan(0), () => {
      const cells = vol(u.shape, q.mul(vec3(1, 1.6, 1)).div(SLAB.cell))
        .mul(0.65)
        .add(vol(u.shape, q.div(SLAB.fine).add(vec3(0.5, 0, 0))).mul(0.35));
      const cover = min(u.slab.z.mul(SLAB.cover), 1);
      const k = cells
        .sub(BILLOW.mean)
        .div(SLAB.sd)
        .sub(float(SLAB.th0).sub(cover.mul(SLAB.th1)))
        .div(SLAB.soft)
        .mul(inside)
        .clamp(0, 1);
      d.assign(max(d, k.mul(min(u.slab.z.div(max(cover, 0.05)).add(0.12), 1))));
    });
  });
  return d;
}

/** Drifting-frame xz of world xz. */
export const toDrift = (xz: Node<'vec2'>, drift: Node<'vec2'>): Node<'vec2'> => xz.sub(drift);

export { mix, vec2 };

/** The map's texel side for a preset's cloud radius. */
export function mapSpan(cloudRadius: number): number {
  return 2 * cloudRadius;
}

/** Fn wrapper so callers can share one compiled density function per shader. */
export const densityFn = (u: ShapeUniforms, fine: boolean) =>
  Fn(([q, m]: [V3, Node<'vec4'>]) => cloudDensity(u, q, m, fine)).setLayout({
    name: fine ? 'cloudDensityFine' : 'cloudDensity',
    type: 'float',
    inputs: [
      { name: 'q', type: 'vec3' },
      { name: 'm', type: 'vec4' },
    ],
  });
