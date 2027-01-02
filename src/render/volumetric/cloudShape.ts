/**
 * The cloud shape: where the volumetric clouds have water, and how much (docs/world.md, "Clouds").
 *
 * The clouds are the AI's: each body is a heap of domes on a flat base (`CloudBody.domes`, src/world/clouds.ts).
 * `CloudMap` writes them into a 2D map in the drifting frame, one texel per ~150 m, with four numbers per texel: the
 * `q = 1 - ρ²/r²` of the dome whose surface reaches highest there (negative outside it), the flat base, that dome's
 * height and the heap's tallest crown. From those the envelope `DOME_GAIN (q - s⁴/h⁴)` is the AI's density for that
 * dome (`envelopeCpu`). A second map (`aux`) holds the distance to the nearest cloud, the only number a ray reads in
 * empty air, how far downwind in its body the texel is, and the dome's radius. The envelope becomes a signed distance
 * in metres (`SURFACE`), which cauliflower bulges of rounded cellular noise move in and out by metres (`BULGES`),
 * centred on zero, less at the base; the base is a second distance, meeting the sides in a rounded foot; the edge is
 * crisp. So a line of sight through a cloud is about as opaque here as the AI thinks (cloudShape.test.ts measures the
 * difference). Heavy overcast adds the AI's stratus slab, shaped into a stratocumulus sheet with a rolling base.
 *
 * `cloudDensity` (TSL) and `densityCpu` (its CPU twin, for the parity test) are the same arithmetic.
 */
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, Vector4 } from 'three';
import { If, float, max, min, mix, smoothstep, texture, texture3D, vec2, vec3 } from 'three/tsl';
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
/** Metres per period of the shape volume (the bulges' periods are in `BULGES`). */
export const SHAPE_M = 1800;
/**
 * Extinction factor on the carved density, so that the mean optical depth along lines of sight equals the AI's
 * (carving removes water at the edges). Fitted by cloudShape.test.ts over many sight lines.
 */
export const EXTINCTION_GAIN = 1.0;

/** The AI's stratus slab under heavy overcast (CloudField.densityAt), or null. */
export function overcastSlab(w: Weather): { lo: number; hi: number; density: number } | null {
  if (w.cloudCover <= 0.6) return null;
  return { lo: w.cloudBaseM + 40, hi: w.cloudBaseM + (w.cloudTopM - w.cloudBaseM) * 0.6, density: Math.min(1, (w.cloudCover - 0.6) * 3) };
}

/** The 2D body map, in the drifting frame, around a centre that moves in whole texels. */
export class CloudMap {
  readonly texture: DataTexture;
  /** Float copy of the texels (c, middle, half thickness, relief), for the CPU twin. */
  values = new Float32Array(MAP_N * MAP_N * 4);
  private half = new Uint16Array(MAP_N * MAP_N * 4);
  /** The second map: distance to the nearest cloud (m), how far downwind (0..1) and the dome's radius (m); and its float copy. */
  readonly aux: DataTexture;
  auxValues = new Float32Array(MAP_N * MAP_N * 4);
  private auxHalf = new Uint16Array(MAP_N * MAP_N * 4);
  /** x0, z0 of the map's corner in the drifting frame, and 1 / span. */
  readonly rect = new Vector4(0, 0, 1, 1);
  /** Highest cloud top in the map, metres, for the ray's band. */
  top = 0;
  builds = 0;
  /** ms of the last build, all its steps together; and of its longest step on the main thread. */
  lastBuildMs = 0;
  longestStepMs = 0;
  /**
   * The build in progress and the buffers it writes, made once: the map in use stays as it is until the new one is
   * complete, then the two change places (`step`). So a rebuild while flying is spread over frames, a step about a
   * millisecond and a half (the budget is checked after each piece of work, so a step can run a little over), into
   * buffers made once. What it does make is the AI's body lists of the cells the map newly covers (`CloudField` keeps
   * them): about 30 lists of 120-170 domes when the map moves 3 km.
   */
  private pending: Iterator<void> | null = null;
  private readonly next = {
    values: new Float32Array(MAP_N * MAP_N * 4),
    half: new Uint16Array(MAP_N * MAP_N * 4),
    auxValues: new Float32Array(MAP_N * MAP_N * 4),
    auxHalf: new Uint16Array(MAP_N * MAP_N * 4),
    rect: new Vector4(),
    centerX: 0,
    centerZ: 0,
    top: 0,
  };
  private readonly dist = new Float32Array(MAP_N * MAP_N);
  /** Per texel, how high the chosen dome's column reaches (m, or its q when outside every dome), and its body. */
  private readonly score = new Float32Array(MAP_N * MAP_N);
  private readonly owner: (CloudBody | undefined)[] = new Array(MAP_N * MAP_N);
  private readonly radius = new Float32Array(MAP_N * MAP_N);
  private buildMs = 0;

  constructor(readonly span: number) {
    this.texture = new DataTexture(this.half, MAP_N, MAP_N, RGBAFormat, HalfFloatType);
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.wrapS = ClampToEdgeWrapping;
    this.texture.wrapT = ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
    this.aux = new DataTexture(this.auxHalf, MAP_N, MAP_N, RGBAFormat, HalfFloatType);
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

  /** Whether a rebuild is under way (`begin`, `step`). */
  get building(): boolean {
    return this.pending !== null;
  }

  /** Rebuild around drifting-frame point (fx, fz), all at once (the first map, a weather change, a jump). */
  build(field: CloudField, fx: number, fz: number): void {
    this.begin(field, fx, fz);
    this.step(Infinity);
  }

  /** Start a rebuild around drifting-frame point (fx, fz), done by `step` over the next frames; replaces one under way. */
  begin(field: CloudField, fx: number, fz: number): void {
    this.pending = this.steps(field, fx, fz);
    this.buildMs = 0;
    this.longestStepMs = 0;
  }

  /**
   * Go on with the rebuild for about `budgetMs`; when it is complete the new map takes the old one's place (textures,
   * rectangle and centre together, so the march never reads one with the other's rectangle). True once it has.
   */
  step(budgetMs: number): boolean {
    const it = this.pending;
    if (!it) return false;
    const t0 = performance.now();
    const until = t0 + budgetMs;
    let done = false;
    for (;;) {
      if (it.next().done) {
        done = true;
        break;
      }
      if (performance.now() >= until) break;
    }
    const ms = performance.now() - t0;
    this.buildMs += ms;
    this.longestStepMs = Math.max(this.longestStepMs, ms);
    if (!done) return false;
    this.pending = null;
    const n = this.next;
    [this.values, n.values] = [n.values, this.values];
    [this.half, n.half] = [n.half, this.half];
    [this.auxValues, n.auxValues] = [n.auxValues, this.auxValues];
    [this.auxHalf, n.auxHalf] = [n.auxHalf, this.auxHalf];
    (this.texture.image as { data: Uint16Array }).data = this.half;
    (this.aux.image as { data: Uint16Array }).data = this.auxHalf;
    this.rect.copy(n.rect);
    this.centerX = n.centerX;
    this.centerZ = n.centerZ;
    this.top = n.top;
    this.texture.needsUpdate = true;
    this.aux.needsUpdate = true;
    this.builds++;
    this.lastBuildMs = this.buildMs;
    return true;
  }

  /** The build, in pieces: it yields every few rows of texels and after every few bodies. */
  private *steps(field: CloudField, fx: number, fz: number): Generator<void, void> {
    const out = this.next;
    const texel = this.texel;
    const cx = Math.round(fx / texel) * texel;
    const cz = Math.round(fz / texel) * texel;
    out.centerX = cx;
    out.centerZ = cz;
    const x0 = cx - this.span / 2;
    const z0 = cz - this.span / 2;
    out.rect.set(x0, z0, 1 / this.span, 1 / this.span);
    const v = out.values;
    const w = field.weather;
    const { dist, score, owner, radius } = this;
    const ROWS = 16;
    for (let y = 0; y < MAP_N; y += ROWS) {
      for (let k = y * MAP_N; k < (y + ROWS) * MAP_N; k++) {
        v[k * 4] = -3;
        v[k * 4 + 1] = w.cloudBaseM;
        v[k * 4 + 2] = 200;
        v[k * 4 + 3] = 200;
        dist[k] = 1e6;
        score[k] = -1e9;
        owner[k] = undefined;
        radius[k] = 200;
      }
      yield;
    }
    let top = w.cloudTopM;
    const q0 = SURFACE.e0 / DOME_GAIN;
    const wl = Math.hypot(w.wind[0], w.wind[2]);
    const wx = wl > 0.5 ? w.wind[0] / wl : 0;
    const wz = wl > 0.5 ? w.wind[2] / wl : 0;
    if (!field.clear) {
      const i0 = Math.floor(x0 / CLOUD_CELL) - 1;
      const i1 = Math.floor((x0 + this.span) / CLOUD_CELL) + 1;
      const j0 = Math.floor(z0 / CLOUD_CELL) - 1;
      const j1 = Math.floor((z0 + this.span) / CLOUD_CELL) + 1;
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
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
                  // The dome whose surface (e = SURFACE.e0) reaches highest here; outside every surface, the nearest. A dome
                  // chosen by its whole column would leave empty the texels where it is too thin to reach the surface.
                  const qs = q - q0;
                  const s = qs > 0 ? d.h * Math.sqrt(Math.sqrt(qs)) : qs;
                  if (s > score[k]) {
                    score[k] = s;
                    v[k * 4] = q;
                    v[k * 4 + 1] = b.floor;
                    v[k * 4 + 2] = d.h;
                    v[k * 4 + 3] = b.crown - b.floor;
                    owner[k] = b;
                    radius[k] = d.r;
                  }
                  // The noise pushes the surface out by up to about 150 m (BULGES): the jump must stop short of that.
                  if (q > -1.2) dist[k] = 0;
                }
              }
            }
          }
          yield;
        }
    }
    // The outermost ring of texels is empty: the march reads the map clamped to its edge, and a cloud on the edge
    // would stretch out beyond it in a band that changed at every rebuild.
    const clearTexel = (k: number) => {
      v[k * 4] = -3;
      owner[k] = undefined;
      dist[k] = 1e6;
    };
    for (let t = 0; t < MAP_N; t++) {
      clearTexel(t);
      clearTexel((MAP_N - 1) * MAP_N + t);
      clearTexel(t * MAP_N);
      clearTexel(t * MAP_N + MAP_N - 1);
    }
    // How far downwind in its body each texel is.
    const rv = out.auxValues;
    for (let y = 0; y < MAP_N; y++) {
      for (let x = 0; x < MAP_N; x++) {
        const k = y * MAP_N + x;
        const b = owner[k];
        rv[k * 4 + 1] = 0;
        rv[k * 4 + 2] = radius[k];
        rv[k * 4 + 3] = 0;
        if (!b) continue;
        const along = ((x0 + (x + 0.5) * texel - b.cx) * wx + (z0 + (y + 0.5) * texel - b.cz) * wz) / (Math.max(b.rx, b.rz) * 0.75);
        rv[k * 4 + 1] = smooth(0.1, 0.9, along);
      }
      if (y % ROWS === 0) yield;
    }
    // Chamfer distance transform (texels), two passes.
    const g = Math.SQRT2;
    for (let y = 1; y < MAP_N; y++) {
      for (let x = 1; x < MAP_N - 1; x++) {
        const k = y * MAP_N + x;
        dist[k] = Math.min(dist[k], dist[k - 1] + 1, dist[k - MAP_N] + 1, dist[k - MAP_N - 1] + g, dist[k - MAP_N + 1] + g);
      }
      if (y % ROWS === 0) yield;
    }
    for (let y = MAP_N - 2; y >= 0; y--) {
      for (let x = MAP_N - 2; x > 0; x--) {
        const k = y * MAP_N + x;
        dist[k] = Math.min(dist[k], dist[k + 1] + 1, dist[k + MAP_N] + 1, dist[k + MAP_N + 1] + g, dist[k + MAP_N - 1] + g);
      }
      if (y % ROWS === 0) yield;
    }
    const h = out.half;
    const ah = out.auxHalf;
    for (let y = 0; y < MAP_N; y += 8) {
      for (let k = y * MAP_N; k < (y + 8) * MAP_N; k++) {
        v[k * 4] = Math.max(-3, v[k * 4]);
        rv[k * 4] = Math.min(60_000, Math.max(0, dist[k] - 1.5) * texel);
        for (let c = 0; c < 4; c++) {
          h[k * 4 + c] = DataUtils.toHalfFloat(v[k * 4 + c]);
          ah[k * 4 + c] = DataUtils.toHalfFloat(rv[k * 4 + c]);
        }
      }
      yield;
    }
    // Billows lift a crown by up to about a fifth of its height.
    out.top = top + 60 + 0.25 * (top - w.cloudBaseM);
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
  sampleAux(fx: number, fz: number, out: [number, number, number]): [number, number, number] {
    const u = (fx - this.rect.x) * this.rect.z * MAP_N - 0.5;
    const w = (fz - this.rect.y) * this.rect.w * MAP_N - 0.5;
    const x0 = Math.max(0, Math.min(MAP_N - 1, Math.floor(u)));
    const y0 = Math.max(0, Math.min(MAP_N - 1, Math.floor(w)));
    const x1 = Math.min(MAP_N - 1, x0 + 1);
    const y1 = Math.min(MAP_N - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, u - x0));
    const ty = Math.max(0, Math.min(1, w - y0));
    const v = this.auxValues;
    for (let c = 0; c < 3; c++) {
      const a = v[(y0 * MAP_N + x0) * 4 + c] * (1 - tx) + v[(y0 * MAP_N + x1) * 4 + c] * tx;
      const b = v[(y1 * MAP_N + x0) * 4 + c] * (1 - tx) + v[(y1 * MAP_N + x1) * 4 + c] * tx;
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
 * The two noise volumes' mean and spread (cloudShape.test.ts measures them), so a displacement can be centred on
 * zero and given in metres per spread.
 */
export const NOISE_STATS = { shape: { mean: 0.607, sd: 0.134 }, detail: { mean: 0.657, sd: 0.16 } } as const;

/**
 * The surface. The envelope is turned into an approximate signed distance in metres, positive inside: its value
 * above `e0` over the length of its gradient, which has a closed form for DOME_GAIN (q - s⁴/h⁴) given the dome's
 * radius (the second map holds it), held within ±`deep`. The flat base is a second distance, `s + lift` above
 * the floor, the two meeting in a rounded foot (a smooth minimum over `foot` of the dome's height, at most
 * `footMax` m), so a cloud's sides curve in toward its base instead of standing like a drum's. The shape volume
 * swells the surface by `macro` m per spread and lifts the base by `baseVar`; the base is ragged by `baseRag` m of
 * the middle bulges. The density then rises from 0 to 1 over `ramp` m across the surface (wider downwind).
 * `e0` puts the surface where the AI's line of sight stops seeing through (cloudShape.test.ts).
 */
export const SURFACE = {
  e0: 0.4,
  deep: 1000,
  ramp: 18,
  lift: 15,
  foot: 0.6,
  footMax: 240,
  macro: 0,
  baseVar: 10,
  baseRag: 6,
  baseFade: 160,
} as const;

/**
 * The cauliflower: octaves of the rounded cellular volume, each read at `period` metres (a period holds three
 * cells, so a bulge is about a third of it across) and pushing the surface out or in by `amp` metres per spread,
 * centred so the mean push is zero. Round bulges with sharp creases between them, as a cumulus top; at the base
 * only a quarter of it, and fading in over `SURFACE.baseFade` m up the side. The first octave is in the coarse
 * density too (the light toward the sun, the ground shadows, clouds at any distance), so bulges shade each other
 * and a distant cloud keeps its outline; the second is in the fine density; the third only near the camera.
 */
export const BULGES = [
  { period: 960, amp: 28, off: [0, 0, 0] },
  { period: 350, amp: 12, off: [0.37, 0.11, 0.73] },
  { period: 125, amp: 5, off: [0.61, 0.29, 0.17] },
] as const;
/** Metres over which the third octave fades out from the camera: full within `[0]`, gone beyond `[1]`. */
export const NEAR_BULGES_M = [1800, 3000] as const;
/** The wisps: downwind the surface sinks by `sink` metres and its ramp widens by `soften` times. */
export const WISP = { sink: 25, soften: 3 } as const;

/** Below this envelope value the surface is out of reach of the bulges: empty, without reading the noise or the radius. */
export const EMPTY_E = -1.2;

/** Smooth minimum of two distances (positive inside), rounding their meeting over k metres. */
export function sminCpu(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * Carved density from the envelope's signed distance `sd` (m), the height above the flat base `s` (m), the dome's
 * height (m), the shape noise, the bulge octaves read so far (null when not read), the third octave's weight and
 * the downwind share.
 */
export function carveCpu(sd: number, s: number, domeH: number, shape: number, b: readonly (number | null)[], near = 1, wisp = 0): number {
  const sh = (shape - NOISE_STATS.shape.mean) / NOISE_STATS.shape.sd;
  const amp = 0.25 + 0.75 * smooth(0, SURFACE.baseFade, s);
  let push = sh * SURFACE.macro;
  let rag = 0;
  for (let i = 0; i < BULGES.length; i++) {
    const v = b[i];
    if (v === null || v === undefined) continue;
    const z = (v - NOISE_STATS.detail.mean) / NOISE_STATS.detail.sd;
    push += z * BULGES[i].amp * (i === 2 ? near : 1);
    if (i === 1) rag = z;
  }
  const side = sd + push * amp - wisp * WISP.sink;
  const base = s + SURFACE.lift + sh * SURFACE.baseVar + rag * SURFACE.baseRag;
  const dist = sminCpu(side, base, Math.max(1, Math.min(SURFACE.footMax, SURFACE.foot * domeH)));
  return sat(dist / (SURFACE.ramp * (1 + WISP.soften * wisp)) + 0.5);
}

/**
 * Envelope at height y for one texel of the map: the AI's density for that texel's dome before clamping,
 * DOME_GAIN (q - s⁴/h⁴) with s the height above the flat base (and s = 0 below it, so the base is flat), the soft
 * base layer as the AI's, the height in the whole heap (0 base .. 1 tallest crown), the height above the base s and
 * the signed distance to the surface `e = e0` in metres (positive inside), given the dome's radius r.
 */
export function envelopeCpu(
  q: number,
  floor: number,
  h: number,
  y: number,
  heap = h,
  r = h,
): { e: number; base: number; h: number; s: number; sd: number } {
  const s = y - floor;
  const dy = Math.max(s, 0) / h;
  const dy2 = dy * dy;
  const e = DOME_GAIN * (q - dy2 * dy2);
  const grad = DOME_GAIN * Math.sqrt((4 * Math.max(1 - q, 0)) / (r * r) + (16 * dy2 * dy2 * dy2) / (h * h));
  const sd = Math.min(SURFACE.deep, Math.max(-SURFACE.deep, (e - SURFACE.e0) / Math.max(grad, 1e-5)));
  return { e, base: sat(s / BASE_RAMP_M + 0.5), h: sat(s / Math.max(heap, 40)), s, sd };
}

/** How far the noise can move the surface (m): beyond it, inside is solid and outside empty without reading it. */
export function reachM(octaves: number, near = 1): number {
  let a = SURFACE.macro;
  for (let i = 0; i < octaves; i++) a += BULGES[i].amp * (i === 2 ? near : 1);
  return 2.5 * a + SURFACE.ramp * (1 + WISP.soften) + WISP.sink + SURFACE.footMax * 0.25;
}

export interface ShapeInputs {
  map: CloudMap;
  noise: CloudNoise;
  weather: Weather;
}

const _m: [number, number, number, number] = [0, 0, 0, 0];
const _r: [number, number, number] = [0, 0, 0];

/** One bulge octave at drifting-frame point (fx, y, fz). */
function bulgeCpu(s: ShapeInputs, i: number, fx: number, y: number, fz: number): number {
  const o = BULGES[i];
  return sampleVolume(s.noise.detail, DETAIL_N, fx / o.period + o.off[0], y / o.period + o.off[1], fz / o.period + o.off[2]);
}

/**
 * CPU twin of `cloudDensity`: carved density 0..1 at drifting-frame point (fx, y, fz); `detail` false is the
 * coarse density, `near` the third octave's weight (1 near the camera).
 */
export function densityCpu(s: ShapeInputs, fx: number, y: number, fz: number, detail = true, near = 1): number {
  const m = s.map.sample(fx, fz, _m);
  const r = s.map.sampleAux(fx, fz, _r);
  let d = 0;
  const env = envelopeCpu(m[0], m[1], m[2], y, m[3], r[2]);
  const octaves = detail ? (near > 0 ? 3 : 2) : 1;
  const reach = reachM(octaves, near);
  const inner = env.e > EMPTY_E ? Math.min(env.sd, env.s + SURFACE.lift) : -1e9;
  if (inner > reach) d = 1;
  else if (inner > -reach) {
    const shape = sampleVolume(s.noise.shape, SHAPE_N, fx / SHAPE_M, (y * 1.3) / SHAPE_M, fz / SHAPE_M);
    const b: (number | null)[] = [bulgeCpu(s, 0, fx, y, fz), null, null];
    if (octaves > 1) b[1] = bulgeCpu(s, 1, fx, y, fz);
    if (octaves > 2) b[2] = bulgeCpu(s, 2, fx, y, fz);
    d = carveCpu(env.sd, env.s, m[2], shape, b, near, detail ? r[1] : 0);
  }
  const slab = overcastSlab(s.weather);
  if (slab) d = Math.max(d, slabCpu(s, slab, fx, y, fz));
  return d;
}

/** The stratocumulus sheet: the AI's slab with a gently rolling base and top, cells inside, and a lumpy, torn base. */
export function slabCpu(s: ShapeInputs, slab: { lo: number; hi: number; density: number }, fx: number, y: number, fz: number): number {
  const roll = sampleVolume(s.noise.shape, SHAPE_N, fx / SLAB_ROLL.period, 0.37, fz / SLAB_ROLL.period) - NOISE_STATS.shape.mean;
  const lo = slab.lo + roll * SLAB_ROLL.lo;
  const hi = slab.hi + roll * SLAB_ROLL.hi;
  if (y < lo - SLAB_ROLL.reach || y > hi) return 0;
  const cells =
    sampleVolume(s.noise.shape, SHAPE_N, fx / SLAB.cell, (y * 1.6) / SLAB.cell, fz / SLAB.cell) * 0.65 +
    sampleVolume(s.noise.shape, SHAPE_N, fx / SLAB.fine + 0.5, y / SLAB.fine, fz / SLAB.fine) * 0.35;
  const cn = (cells - NOISE_STATS.shape.mean) / SLAB.sd;
  const rag =
    (sampleVolume(s.noise.shape, SHAPE_N, fx / SLAB_ROLL.rag + 0.21, y / SLAB_ROLL.rag, fz / SLAB_ROLL.rag + 0.63) -
      NOISE_STATS.shape.mean) /
    NOISE_STATS.shape.sd;
  const base = lo - Math.max(-2, Math.min(2, cn)) * SLAB_ROLL.hang + rag * SLAB_ROLL.tear;
  const inside = smooth(base - 40, base + 80, y) * (1 - smooth(hi - 90, hi, y));
  if (inside <= 0) return 0;
  const cover = Math.min(1, slab.density * SLAB.cover);
  const k = sat(((cn - (SLAB.th0 - SLAB.th1 * Math.sqrt(cover))) / SLAB.soft) * inside);
  return k * Math.min(1, slab.density / Math.max(cover, 0.05) + 0.12);
}

/**
 * The stratocumulus deck's relief (m): its base and top roll by `lo` and `hi` times the roll noise's departure from its
 * mean (which stays within `min`..`max`) over `period`; a dense cell hangs up to 2·`hang` lower than a thin place, and
 * the base is torn by `tear` per spread of a noise of period `rag`. At 900 and 1,200 m a spread the base and top rolled
 * ±450 m on slopes of up to 55°: seen from below at a grazing angle, smooth folds of draped cloth, and the band clipped
 * their extremes into flat, polished sheets. `reach` is how far below the rolled base the lowest belly can hang.
 */
export const SLAB_ROLL = {
  period: 5200,
  lo: 220,
  hi: 380,
  min: 0.1,
  max: 0.9,
  hang: 55,
  tear: 22,
  rag: 640,
  reach: 2 * 55 + 4 * 22 + 40,
} as const;
/**
 * Above the rolled base by this much (m) the tears change no sample: a dense cell lifts the base at most 2·`hang`, the tear
 * noise at most (1 - mean)/sd < 3 spreads of `tear`, and a sample 80 m over the base is fully inside the deck.
 */
export const TEAR_TOP_M = 2 * SLAB_ROLL.hang + 3 * SLAB_ROLL.tear + 80;
/** How steep the rolled base can be (m a metre; the roll noise's gradient is at most 8.6 a period): for skipping under the deck. */
export const SLAB_SLOPE = (SLAB_ROLL.lo * 8.6) / SLAB_ROLL.period;
/** Lowest and highest the deck can reach (m), for the march's band. */
export function slabExtent(slab: { lo: number; hi: number }): { lo: number; hi: number } {
  return { lo: slabExtentLo(slab.lo), hi: slabExtentHi(slab.hi) };
}
/** `slabExtent`'s lowest, from the slab's lo (no object made: it is read each frame). */
export function slabExtentLo(lo: number): number {
  return lo + (SLAB_ROLL.min - NOISE_STATS.shape.mean) * SLAB_ROLL.lo - SLAB_ROLL.reach;
}
/** `slabExtent`'s highest, from the slab's hi. */
export function slabExtentHi(hi: number): number {
  return hi + (SLAB_ROLL.max - NOISE_STATS.shape.mean) * SLAB_ROLL.hi;
}

/**
 * The stratocumulus cells: the AI's slab density d covers a share `cover`·d of the sky with cells (the rest are
 * gaps), where the cell noise (in units of its spread, `sd`; periods `cell` and `fine` metres) is above
 * `th0 - th1 · √share`, which follows the noise's own spread: in a straight line the cells covered a fifth of the sky as
 * soon as the slab began; `soft` is how soft a cell's edge is. So a thin slab is scattered cells with sky between, and a thick one a deck with rolls.
 */
export const SLAB = { cover: 1.25, sd: 0.134 * 0.85, th0: 2.05, th1: 3.56, soft: 0.6, cell: 4200, fine: 1500 } as const;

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
 * Carved density at drifting-frame point `q`, given its map texel `m` and second map texel `a` (the dome's radius,
 * and the downwind share for the wisps). `fine` adds the second bulge octave and the wisps (near the camera, not in
 * the light rays toward the sun); `near` is the third octave's weight (1 close by, 0 beyond NEAR_BULGES_M).
 * The same arithmetic as `densityCpu`. `crease`, when given, is set to how far the bulges push the surface here (m,
 * negative in the creases between them; 0 where no bulge was read), for the light. `slabDetail` (default `fine`) adds the
 * overcast deck's fine cells and torn base; the light toward the sun and the shadow map go without.
 */
export function cloudDensity(
  u: ShapeUniforms,
  q: V3,
  m: Node<'vec4'>,
  a: Node<'vec4'>,
  fine: boolean,
  near: F | null = null,
  crease: F | null = null,
  slabDetail: boolean = fine,
): F {
  const d = float(0).toVar();
  const s = q.y.sub(m.y).toVar();
  const dy = max(s, 0).div(m.z).toVar();
  const dy2 = dy.mul(dy).toVar();
  const e = float(DOME_GAIN)
    .mul(m.x.sub(dy2.mul(dy2)))
    .toVar();
  // Far outside every dome (the overcast slab alone, empty air above a cloud) no further reads: the second map included.
  If(e.greaterThan(EMPTY_E), () => {
    const grad = float(DOME_GAIN).mul(
      max(float(1).sub(m.x), 0)
        .mul(4)
        .div(a.z.mul(a.z))
        .add(dy2.mul(dy2).mul(dy2).mul(16).div(m.z.mul(m.z)))
        .sqrt(),
    );
    const sd = e.sub(SURFACE.e0).div(max(grad, 1e-5)).clamp(-SURFACE.deep, SURFACE.deep).toVar();
    const nearW = fine && near ? near : float(0);
    const wisp = fine ? a.y : float(0);
    // How far the noise can move the surface: beyond it, solid inside and empty outside, without a read.
    const reach = fine ? nearW.mul(2.5 * BULGES[2].amp).add(reachM(2)) : float(reachM(1));
    const inner = min(sd, s.add(SURFACE.lift)).toVar();
    If(inner.greaterThan(reach), () => {
      d.assign(1);
    }).ElseIf(inner.greaterThan(reach.negate()), () => {
      const sh = vol(u.shape, q.mul(vec3(1, 1.3, 1)).div(SHAPE_M))
        .sub(NOISE_STATS.shape.mean)
        .div(NOISE_STATS.shape.sd)
        .toVar();
      const bulge = (i: number): F => {
        const o = BULGES[i];
        return vol(u.detail, q.div(o.period).add(vec3(o.off[0], o.off[1], o.off[2])))
          .sub(NOISE_STATS.detail.mean)
          .div(NOISE_STATS.detail.sd);
      };
      const push = sh.mul(SURFACE.macro).add(bulge(0).mul(BULGES[0].amp)).toVar();
      const rag = float(0).toVar();
      if (fine) {
        rag.assign(bulge(1));
        push.addAssign(rag.mul(BULGES[1].amp));
        If(nearW.greaterThan(0), () => {
          push.addAssign(bulge(2).mul(BULGES[2].amp).mul(nearW));
        });
      }
      const amp = smoothstep(0, SURFACE.baseFade, s).mul(0.75).add(0.25);
      if (crease) crease.assign(push.mul(amp));
      const side = sd.add(push.mul(amp)).sub(wisp.mul(WISP.sink));
      const base = s.add(SURFACE.lift).add(sh.mul(SURFACE.baseVar)).add(rag.mul(SURFACE.baseRag));
      // The rounded foot: a smooth minimum of the side and the base.
      const k = max(min(m.z.mul(SURFACE.foot), SURFACE.footMax), 1).toVar();
      const hk = max(k.sub(side.sub(base).abs()), 0).div(k);
      const dist = min(side, base).sub(hk.mul(hk).mul(k).mul(0.25));
      d.assign(dist.div(wisp.mul(WISP.soften).add(1).mul(SURFACE.ramp)).add(0.5).clamp(0, 1));
    });
  });
  If(u.slab.z.greaterThan(0), () => {
    const span = slabSpan(u, q.xz).toVar();
    If(q.y.greaterThan(span.x.sub(SLAB_ROLL.reach)).and(q.y.lessThan(span.y)), () => {
      // The light toward the sun (and the shadow map) leave out the deck's fine cells and tears: two of its four reads,
      // six times a lit sample.
      const cells = vol(u.shape, q.mul(vec3(1, 1.6, 1)).div(SLAB.cell))
        .mul(0.65)
        .add(slabDetail ? vol(u.shape, q.div(SLAB.fine).add(vec3(0.5, 0, 0))).mul(0.35) : float(NOISE_STATS.shape.mean * 0.35));
      const cn = cells.sub(NOISE_STATS.shape.mean).div(SLAB.sd).toVar();
      // The tears only move the base: above the highest they can lift it they change nothing, so the noise isn't read there.
      const rag = float(0).toVar();
      if (slabDetail)
        If(q.y.lessThan(span.x.add(TEAR_TOP_M)), () => {
          rag.assign(
            vol(u.shape, q.div(SLAB_ROLL.rag).add(vec3(0.21, 0, 0.63)))
              .sub(NOISE_STATS.shape.mean)
              .div(NOISE_STATS.shape.sd),
          );
        });
      const base = span.x.sub(cn.clamp(-2, 2).mul(SLAB_ROLL.hang)).add(rag.mul(SLAB_ROLL.tear)).toVar();
      const inside = smoothstep(base.sub(40), base.add(80), q.y).mul(float(1).sub(smoothstep(span.y.sub(90), span.y, q.y)));
      const cover = min(u.slab.z.mul(SLAB.cover), 1);
      const k = cn
        .sub(float(SLAB.th0).sub(cover.sqrt().mul(SLAB.th1)))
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

/** The deck's rolled base and top (m) over drifting-frame (x, z), before its cells hang and its base tears (`slabCpu`). */
export function slabSpan(u: ShapeUniforms, qxz: Node<'vec2'>): Node<'vec2'> {
  const roll = vol(u.shape, vec3(qxz.x.div(SLAB_ROLL.period), 0.37, qxz.y.div(SLAB_ROLL.period))).sub(NOISE_STATS.shape.mean);
  return vec2(u.slab.x.add(roll.mul(SLAB_ROLL.lo)), u.slab.y.add(roll.mul(SLAB_ROLL.hi)));
}
