/**
 * Tiled, bilinearly-interpolated cache over the analytic terrain height
 * function. The world module's terrainHeightAt is exact but costs a few µs per
 * call; the sim, AI, combat (bullets) and atmosphere query it thousands of
 * times per simulated second. Sampling it once per CELL metres and
 * interpolating makes the whole flight loop several times faster, with sub-metre
 * error on this sector's gentle relief (see heightCache.test.ts).
 *
 * A sample is taken the first time a query needs it. Filling a whole tile on first
 * touch cost 4–5 ms in one frame, each time the player, an AI pilot or a bullet
 * crossed into new ground: a visible stutter on a 120 Hz screen.
 */

export interface HeightCache {
  (x: number, z: number): number;
  /** Sample every point of the tiles covering a square of `radius` metres around (x, z). */
  prefetch(x: number, z: number, radius: number): void;
  readonly tileCount: number;
}

const CELL = 32; // metres between samples
const TILE_CELLS = 32; // cells per tile side (1024 m tiles)
const TILE = CELL * TILE_CELLS;
const SIDE = TILE_CELLS + 1;
const MAX_TILES = 600; // ~2.6 MB of Float32 samples

interface TileEntry {
  key: number;
  /** Row-major heights; NaN until first needed. */
  samples: Float32Array;
  older: TileEntry | undefined;
  newer: TileEntry | undefined;
}

export function createHeightCache(exact: (x: number, z: number) => number): HeightCache {
  const tiles = new Map<number, TileEntry>();
  let oldest: TileEntry | undefined;
  let newest: TileEntry | undefined;

  function key(tx: number, tz: number): number {
    // Sector is well within ±2^15 tiles in each axis.
    return (tx + 32768) * 65536 + (tz + 32768);
  }

  function unlink(t: TileEntry): void {
    if (t.older) t.older.newer = t.newer;
    else oldest = t.newer;
    if (t.newer) t.newer.older = t.older;
    else newest = t.older;
  }

  function append(t: TileEntry): void {
    t.older = newest;
    t.newer = undefined;
    if (newest) newest.newer = t;
    else oldest = t;
    newest = t;
  }

  /** An empty tile, recycling the least recently used one at the bound. */
  function open(k: number): TileEntry {
    let t: TileEntry;
    if (tiles.size >= MAX_TILES && oldest) {
      t = oldest;
      unlink(t);
      tiles.delete(t.key);
      t.key = k;
    } else {
      t = { key: k, samples: new Float32Array(SIDE * SIDE), older: undefined, newer: undefined };
    }
    t.samples.fill(NaN);
    tiles.set(k, t);
    append(t);
    return t;
  }

  function tile(tx: number, tz: number): TileEntry {
    const k = key(tx, tz);
    // Nearby samples usually stay in the newest tile; skip its Map lookup too.
    if (newest && newest.key === k) return newest;
    const t = tiles.get(k);
    if (!t) return open(k);
    if (t !== newest) {
      unlink(t);
      append(t);
    }
    return t;
  }

  /** Take sample (i, j) of tile (tx, tz), key `k`, held by `t` when the query began; return it as stored. */
  function take(t: TileEntry, k: number, tx: number, tz: number, i: number, j: number): number {
    const h = Math.fround(exact(tx * TILE + i * CELL, tz * TILE + j * CELL));
    // `exact` is a callback: if it queried the cache, this entry may hold another tile by now.
    if (t.key === k) t.samples[j * SIDE + i] = h;
    return h;
  }

  const fn = ((x: number, z: number): number => {
    const tx = Math.floor(x / TILE);
    const tz = Math.floor(z / TILE);
    const t = tile(tx, tz);
    const k = t.key;
    const fx = (x - tx * TILE) / CELL;
    const fz = (z - tz * TILE) / CELL;
    const i = Math.min(TILE_CELLS - 1, Math.floor(fx));
    const j = Math.min(TILE_CELLS - 1, Math.floor(fz));
    const u = fx - i;
    const v = fz - j;
    const r = j * SIDE + i;
    let h00 = t.samples[r];
    let h10 = t.samples[r + 1];
    let h01 = t.samples[r + SIDE];
    let h11 = t.samples[r + SIDE + 1];
    // NaN is the only value that differs from itself: not sampled yet.
    if (h00 !== h00) h00 = take(t, k, tx, tz, i, j);
    if (h10 !== h10) h10 = take(t, k, tx, tz, i + 1, j);
    if (h01 !== h01) h01 = take(t, k, tx, tz, i, j + 1);
    if (h11 !== h11) h11 = take(t, k, tx, tz, i + 1, j + 1);
    return (h00 * (1 - u) + h10 * u) * (1 - v) + (h01 * (1 - u) + h11 * u) * v;
  }) as HeightCache;

  fn.prefetch = (x: number, z: number, radius: number) => {
    const a = Math.floor((x - radius) / TILE);
    const b = Math.floor((x + radius) / TILE);
    const c = Math.floor((z - radius) / TILE);
    const d = Math.floor((z + radius) / TILE);
    for (let tx = a; tx <= b; tx++)
      for (let tz = c; tz <= d; tz++) {
        const t = tile(tx, tz);
        const k = t.key;
        for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) if (Number.isNaN(t.samples[j * SIDE + i])) take(t, k, tx, tz, i, j);
      }
  };
  Object.defineProperty(fn, 'tileCount', { get: () => tiles.size });
  return fn;
}
