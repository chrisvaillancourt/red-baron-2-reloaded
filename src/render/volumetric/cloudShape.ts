/**
 * The cloud shape: where the volumetric clouds have water, and how much (docs/world.md, "Clouds").
 *
 * The bodies are the AI's (`CloudField.bodiesInCell`, src/world/clouds.ts). `CloudMap` writes them into a 2D map
 * in the drifting frame, one texel per ~150 m, with four numbers per texel: how far inside the nearest body's
 * ellipse the texel is (`c` = 1 - dx² - dz², the AI's own terms, negative outside), that body's middle height and
 * half thickness, and the horizontal distance to the nearest cloud (so a ray can jump over empty air). From those
 * the envelope `E = 1.5 (c - dy²)` is exactly `CloudField.densityAt` for one body.
 *
 * Noise then carves the envelope into a cumulus: billows from the shape volume that move its surface in and out
 * (more at the top than the bottom), wisps from the detail volume at thin edges, and a flat base. The core stays at
 * the AI's density, so a line of sight through a cloud is as opaque here as the AI thinks (cloudShape.test.ts
 * measures the difference). Heavy overcast adds the AI's stratus slab, shaped into a stratocumulus sheet with a
 * rolling base.
 *
 * `cloudDensity` (TSL) and `densityCpu` (its CPU twin, for the parity test) are the same arithmetic.
 */
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, Vector4 } from 'three';
import { Fn, If, float, max, mix, smoothstep, texture, texture3D, vec2, vec3 } from 'three/tsl';
import type { Data3DTexture } from 'three';
import type { Node } from 'three/webgpu';
import type { Weather } from '../../core/types';
import { CLOUD_CELL, type CloudField } from '../../world/clouds';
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
  /** Float copy of the texels (c, middle, half thickness, distance), for the CPU twin. */
  readonly values = new Float32Array(MAP_N * MAP_N * 4);
  private readonly half = new Uint16Array(MAP_N * MAP_N * 4);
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
      v[k * 4] = -1;
      v[k * 4 + 1] = w.cloudBaseM + 300;
      v[k * 4 + 2] = 200;
      v[k * 4 + 3] = 0;
    }
    let top = w.cloudTopM;
    const dist = new Float32Array(MAP_N * MAP_N).fill(1e6);
    if (!field.clear) {
      const i0 = Math.floor(x0 / CLOUD_CELL) - 1;
      const i1 = Math.floor((x0 + this.span) / CLOUD_CELL) + 1;
      const j0 = Math.floor(z0 / CLOUD_CELL) - 1;
      const j1 = Math.floor((z0 + this.span) / CLOUD_CELL) + 1;
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++)
          for (const b of field.bodiesInCell(i, j)) {
            // The AI's ellipse: radii 0.75 rx, 0.75 rz; middle and half thickness as in densityAt.
            const ax = b.rx * 0.75;
            const az = b.rz * 0.75;
            const mid = (b.base + b.top) / 2;
            const hh = Math.max(80, (b.top - b.base) / 2);
            top = Math.max(top, mid + hh);
            // c is written out to twice the radius (c = -3) so that the linear filter sees the true quadratic.
            const ua = Math.max(0, Math.floor((b.cx - 2 * ax - x0) / texel));
            const ub = Math.min(MAP_N - 1, Math.ceil((b.cx + 2 * ax - x0) / texel));
            const va = Math.max(0, Math.floor((b.cz - 2 * az - z0) / texel));
            const vb = Math.min(MAP_N - 1, Math.ceil((b.cz + 2 * az - z0) / texel));
            for (let y = va; y <= vb; y++) {
              const dz = (z0 + (y + 0.5) * texel - b.cz) / az;
              for (let x = ua; x <= ub; x++) {
                const dx = (x0 + (x + 0.5) * texel - b.cx) / ax;
                const c = 1 - dx * dx - dz * dz;
                const k = y * MAP_N + x;
                if (c > v[k * 4]) {
                  v[k * 4] = c;
                  v[k * 4 + 1] = mid;
                  v[k * 4 + 2] = hh;
                }
                // Billows push the surface out to about c = -0.7 (cloudShape BILLOW): the jump must stop short of that.
                if (c > -1.2) dist[k] = 0;
              }
            }
          }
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
      v[k * 4 + 3] = Math.min(60_000, Math.max(0, dist[k] - 1.5) * texel);
      for (let c = 0; c < 4; c++) h[k * 4 + c] = DataUtils.toHalfFloat(v[k * 4 + c]);
    }
    this.top = top + 60;
    this.texture.needsUpdate = true;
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

  dispose(): void {
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------
// The shared arithmetic. `sat` and `smooth` as GLSL's clamp and smoothstep.

const sat = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (a: number, b: number, x: number) => {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Shape-noise displacement of the envelope: the two octaves' mean (their spread is about 0.1, so `gain` scales one
 * spread to 0.4 of the envelope), and the share of that at the base and at the top.
 */
export const BILLOW = { mean: 0.607, gain: 4, base: 0.5, top: 1.0 } as const;
/**
 * The edge: the carved envelope becomes cloud above `edge` and solid `1/sharp` above that. The AI's density
 * fades over the outer 40 % of a body, which drawn as it is looks like cotton wool; real cumulus ends in a crisp
 * surface. This puts the surface near where the AI's line of sight stops seeing through (cloudShape.test.ts).
 */
export const EDGE = { edge: 0.27, sharp: 3.5 } as const;

/**
 * How the envelope is carved, from its unclamped value `e` (1.5 (c - dy²), negative outside the AI's ellipsoid),
 * height in the body h (0 base..1 top) and the two noises. The billows move the surface both out and in by the
 * same amount on average, so a cloud keeps the AI's opacity; wisps then thin only the soft edge.
 */
export function carveCpu(e: number, h: number, shape: number, detail: number | null): number {
  const amp = BILLOW.base + (BILLOW.top - BILLOW.base) * h;
  let d = sat((e + amp * BILLOW.gain * (shape - BILLOW.mean) - EDGE.edge) * EDGE.sharp);
  if (detail !== null && d > 0) {
    // Wispy at the base, billowing above.
    const k = sat((detail - 0.35) * 2.5);
    const w = k + (1 - 2 * k) * (1 - sat(h * 3));
    const er = w * 0.6 * (1 - smooth(0.1, 0.8, d));
    d = sat((d - er) / (1 - er));
  }
  return d;
}

/** Envelope at height y for one texel of the map: 1.5 (c - dy²), the AI's density for that body before clamping, and the flat base. */
export function envelopeCpu(c: number, mid: number, hh: number, y: number): { e: number; base: number; h: number } {
  const dy = (y - mid) / hh;
  return { e: 1.5 * (c - dy * dy), base: smooth(-0.95, -0.8, dy), h: sat((dy + 0.8) / 1.8) };
}

export interface ShapeInputs {
  map: CloudMap;
  noise: CloudNoise;
  weather: Weather;
}

const _m: [number, number, number, number] = [0, 0, 0, 0];

/** CPU twin of `cloudDensity`: carved density 0..1 at drifting-frame point (fx, y, fz). */
export function densityCpu(s: ShapeInputs, fx: number, y: number, fz: number, detail = true): number {
  const m = s.map.sample(fx, fz, _m);
  let d = 0;
  const { e, base, h } = envelopeCpu(m[0], m[1], m[2], y);
  if (e > -1.2 && base > 0) {
    const fine = SHAPE_M * SHAPE_FINE.scale;
    const shape =
      sampleVolume(s.noise.shape, SHAPE_N, fx / SHAPE_M, (y * 1.3) / SHAPE_M, fz / SHAPE_M) * (1 - SHAPE_FINE.weight) +
      sampleVolume(s.noise.shape, SHAPE_N, fx / fine + 0.31, y / fine, fz / fine + 0.57) * SHAPE_FINE.weight;
    const det = detail
      ? sampleVolume(s.noise.detail, DETAIL_N, fx / DETAIL_M[0], y / DETAIL_M[0], fz / DETAIL_M[0]) * 0.65 +
        sampleVolume(s.noise.detail, DETAIL_N, fx / DETAIL_M[1], y / DETAIL_M[1], fz / DETAIL_M[1]) * 0.35
      : null;
    d = carveCpu(e, h, shape, det) * base;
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
  const cells = sampleVolume(s.noise.shape, SHAPE_N, fx / 1700, (y * 1.6) / 1700, fz / 1700);
  return sat(slab.density * inside * (0.3 + 1.4 * sat(0.5 + (cells - BILLOW.mean) * 3.5)));
}

// ---------------------------------------------------------------------------------------------------------
// TSL.

export interface ShapeUniforms {
  /** The map (CloudMap.texture). */
  map: DataTexture;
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

/**
 * Carved density at drifting-frame point `q`, given its map texel `m`. `fine` adds the detail noise (near the
 * camera, and not in the light rays toward the sun).
 */
export function cloudDensity(u: ShapeUniforms, q: V3, m: Node<'vec4'>, fine: boolean): F {
  const d = float(0).toVar();
  const dy = q.y.sub(m.y).div(m.z).toVar();
  const e = float(1.5)
    .mul(m.x.sub(dy.mul(dy)))
    .toVar();
  const base = smoothstep(-0.95, -0.8, dy).toVar();
  If(e.greaterThan(-1.2).and(base.greaterThan(0)), () => {
    const h = dy.add(0.8).div(1.8).clamp(0, 1).toVar();
    const shape = vol(u.shape, q.mul(vec3(1, 1.3, 1)).div(SHAPE_M))
      .mul(1 - SHAPE_FINE.weight)
      .add(vol(u.shape, q.div(SHAPE_M * SHAPE_FINE.scale).add(vec3(0.31, 0, 0.57))).mul(SHAPE_FINE.weight));
    const amp = float(BILLOW.base).add(h.mul(BILLOW.top - BILLOW.base));
    d.assign(
      e
        .add(amp.mul(BILLOW.gain).mul(shape.sub(BILLOW.mean)))
        .sub(EDGE.edge)
        .mul(EDGE.sharp)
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
        const er = w
          .mul(0.6)
          .mul(float(1).sub(smoothstep(0.1, 0.8, d)))
          .toVar();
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
      const cells = vol(u.shape, q.mul(vec3(1, 1.6, 1)).div(1700));
      const cn = cells.sub(BILLOW.mean).mul(3.5).add(0.5).clamp(0, 1);
      d.assign(max(d, u.slab.z.mul(inside).mul(cn.mul(1.4).add(0.3)).clamp(0, 1)));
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
