/**
 * The two tiling noise volumes the volumetric clouds are carved from (docs/world.md, "Clouds").
 *
 * - `shape` (SHAPE_N³): Perlin–Worley, the billows. Gradient noise remapped by cellular noise gives round
 *   lobes with creases between them, the cauliflower of a cumulus top.
 * - `detail` (DETAIL_N³): three octaves of inverted cellular noise with rounded cells, the cauliflower bulges
 *   that displace the surface (in metres, cloudShape.ts `BULGES`) and the wisps.
 *
 * Both tile in all three axes (every lattice and cell index wraps), so the shader can read them with repeat
 * wrapping at any scale. Pure arithmetic with an integer hash: the same bytes in a worker, on the main thread
 * and in Node, so the parity test reads exactly what the GPU reads.
 */

export const SHAPE_N = 96;
export const DETAIL_N = 32;

export interface CloudNoise {
  shape: Uint8Array;
  detail: Uint8Array;
}

/** Integer hash of a lattice point, 0..1, three decorrelated values. */
function hash3(x: number, y: number, z: number, k: number): number {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ Math.imul(k + 1, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const wrap = (i: number, n: number) => ((i % n) + n) % n;

/**
 * Tiling cellular noise at `f` cells per period: 1 at a feature point, falling to 0 a cell away; linearly (a cone),
 * or with `round` as 1 - d² (a rounded cap, with a sharp crease where two cells meet: a cauliflower bulge).
 */
function worley(x: number, y: number, z: number, f: number, seed: number, round = false): number {
  const px = x * f,
    py = y * f,
    pz = z * f;
  const ix = Math.floor(px),
    iy = Math.floor(py),
    iz = Math.floor(pz);
  let m = 1e9;
  for (let a = -1; a <= 1; a++)
    for (let b = -1; b <= 1; b++)
      for (let c = -1; c <= 1; c++) {
        const cx = wrap(ix + a, f),
          cy = wrap(iy + b, f),
          cz = wrap(iz + c, f);
        const dx = ix + a + hash3(cx, cy, cz, seed) - px;
        const dy = iy + b + hash3(cx, cy, cz, seed + 1) - py;
        const dz = iz + c + hash3(cx, cy, cz, seed + 2) - pz;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < m) m = d;
      }
  return 1 - Math.min(1, round ? m : Math.sqrt(m));
}

/** Tiling gradient noise at `f` lattice cells per period, about -0.7..0.7. */
function gradient(x: number, y: number, z: number, f: number, seed: number): number {
  const px = x * f,
    py = y * f,
    pz = z * f;
  const ix = Math.floor(px),
    iy = Math.floor(py),
    iz = Math.floor(pz);
  const wx = px - ix,
    wy = py - iy,
    wz = pz - iz;
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const ux = fade(wx),
    uy = fade(wy),
    uz = fade(wz);
  let s = 0;
  for (let a = 0; a < 2; a++)
    for (let b = 0; b < 2; b++)
      for (let c = 0; c < 2; c++) {
        const cx = wrap(ix + a, f),
          cy = wrap(iy + b, f),
          cz = wrap(iz + c, f);
        const gx = hash3(cx, cy, cz, seed) * 2 - 1;
        const gy = hash3(cx, cy, cz, seed + 1) * 2 - 1;
        const gz = hash3(cx, cy, cz, seed + 2) * 2 - 1;
        const k = (a ? ux : 1 - ux) * (b ? uy : 1 - uy) * (c ? uz : 1 - uz);
        s += (gx * (wx - a) + gy * (wy - b) + gz * (wz - c)) * k;
      }
  return s;
}

const sat = (v: number) => Math.min(1, Math.max(0, v));
const remap = (v: number, a: number, b: number, c: number, d: number) => c + ((v - a) / (b - a)) * (d - c);

/** Perlin–Worley value at a point of the unit cube, 0..1. */
export function shapeNoiseAt(x: number, y: number, z: number): number {
  let n = 0,
    amp = 1,
    f = 3,
    total = 0;
  for (let o = 0; o < 4; o++) {
    n += amp * gradient(x, y, z, f, 10 + o * 3);
    total += amp;
    f *= 2;
    amp *= 0.5;
  }
  const perlin = sat((n / total) * 1.5 + 0.5);
  const w = worley(x, y, z, 4, 40) * 0.625 + worley(x, y, z, 8, 43) * 0.25 + worley(x, y, z, 16, 46) * 0.125;
  // Perlin–Worley (Schneider 2015): gradient noise pushed up where the cells are, so lobes are round.
  return sat(remap(perlin, 0, 1, w * 0.85 - 0.15, 1)) * 0.6 + w * 0.4;
}

/** Cellular fbm of rounded cells at a point of the unit cube, 0..1: the bulges, and the wisps. */
export function detailNoiseAt(x: number, y: number, z: number): number {
  return worley(x, y, z, 3, 70, true) * 0.625 + worley(x, y, z, 6, 73, true) * 0.25 + worley(x, y, z, 12, 76, true) * 0.125;
}

function fill(n: number, at: (x: number, y: number, z: number) => number): Uint8Array {
  const out = new Uint8Array(n * n * n);
  let k = 0;
  // Row order x fastest, then y, then z: three's Data3DTexture layout.
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) out[k++] = Math.round(255 * sat(at((x + 0.5) / n, (y + 0.5) / n, (z + 0.5) / n)));
  // Stretch to the full byte range, so thresholds mean the same whatever the octaves add up to.
  let lo = 255,
    hi = 0;
  for (const v of out) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const s = 255 / Math.max(1, hi - lo);
  for (let i = 0; i < out.length; i++) out[i] = Math.round((out[i] - lo) * s);
  return out;
}

/** Both volumes, about 0.4 s of arithmetic: run it in cloudNoise.worker.ts. */
export function buildCloudNoise(): CloudNoise {
  return { shape: fill(SHAPE_N, shapeNoiseAt), detail: fill(DETAIL_N, detailNoiseAt) };
}

/** Trilinear read with repeat wrapping, as the GPU's linear filter: `u` in periods (any real number). */
export function sampleVolume(v: Uint8Array, n: number, u: number, w: number, s: number): number {
  const fx = u * n - 0.5,
    fy = w * n - 0.5,
    fz = s * n - 0.5;
  const x0 = Math.floor(fx),
    y0 = Math.floor(fy),
    z0 = Math.floor(fz);
  const tx = fx - x0,
    ty = fy - y0,
    tz = fz - z0;
  const at = (x: number, y: number, z: number) => v[(wrap(z, n) * n + wrap(y, n)) * n + wrap(x, n)] / 255;
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(at(x0, y0, z0), at(x0 + 1, y0, z0), tx), l(at(x0, y0 + 1, z0), at(x0 + 1, y0 + 1, z0), tx), ty),
    l(l(at(x0, y0, z0 + 1), at(x0 + 1, y0, z0 + 1), tx), l(at(x0, y0 + 1, z0 + 1), at(x0 + 1, y0 + 1, z0 + 1), tx), ty),
    tz,
  );
}
