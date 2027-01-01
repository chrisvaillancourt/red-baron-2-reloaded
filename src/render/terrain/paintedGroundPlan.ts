/**
 * The arithmetic of the painted ground (paintedGround.ts), apart from any GPU: which texels of which level need
 * painting as the camera moves, where they live in a texture addressed with wrap-around, and in what order they are
 * painted within a budget.
 *
 * Level k is a square window of `size` × `size` texels, each `texel · 2^k` metres across, over the world texel grid
 * of that level (texel (i, j) covers x in [i·T, (i+1)·T), z likewise). World texel (i, j) lives at texture texel
 * (i mod size, j mod size), so a window that moves keeps what it shares with its old position and only the new
 * strips are painted. A window follows the camera in steps of `step` texels, or up to twice that when several levels
 * would move in one frame (the coarser wait), so the camera is always at least `size/2 − 2·step` texels from its edges
 * (`coverageHalfWidth` also keeps two texels for the bilinear read).
 */

/** Texels [x0, x1) × [z0, z1) of one level's world grid. */
export interface TexelRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** A piece to paint: world texels `rect` of `level`, drawn at texture texel (tx, tz). */
export interface Tile {
  level: number;
  rect: TexelRect;
  tx: number;
  tz: number;
}

export interface PlanOptions {
  /** Texels along a side of every level. */
  size: number;
  levels: number;
  /** Metres per texel in level 0. */
  texel: number;
  /** The window moves when the camera is this many texels from where it would centre it. */
  step: number;
  /** Longest side of a tile, texels (a unit of the budget). */
  maxTile?: number;
  /** Texels a side of the blocks stale land use is repainted in; divides `size` (default size/16). */
  block?: number;
  /** Most tiles a frame for the budgeted work, beyond the new strips (default 4): each is a draw of the chunks. */
  maxDraws?: number;
  /**
   * Most texels of new strips painted at once in a frame (default no limit). A readable level whose strips would pass it
   * (a camera cut) is repainted as after a jump instead, within the recovery budget, and read computed meanwhile.
   */
  stripCap?: number;
}

/** Metres from the camera within which level k can always be read (the ring it is trusted for). */
export function coverageHalfWidth(level: number, texel: number, size: number, step: number): number {
  return (size / 2 - 2 * step - 2) * texel * 2 ** level;
}

/** The fewest levels whose coarsest covers `distance` metres around the camera. */
export function levelsFor(distance: number, texel: number, size: number, step: number): number {
  let L = 1;
  while (coverageHalfWidth(L - 1, texel, size, step) < distance) L++;
  return L;
}

/** The texels of window `b` (origin, size n) that window `a` doesn't have: up to two rects, or all of `b`. */
export function moveStrips(a: { x: number; z: number }, b: { x: number; z: number }, n: number): TexelRect[] {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  if (Math.abs(dx) >= n || Math.abs(dz) >= n) return [{ x0: b.x, z0: b.z, x1: b.x + n, z1: b.z + n }];
  const out: TexelRect[] = [];
  if (dx > 0) out.push({ x0: a.x + n, z0: b.z, x1: b.x + n, z1: b.z + n });
  else if (dx < 0) out.push({ x0: b.x, z0: b.z, x1: a.x, z1: b.z + n });
  // The z strip, without the part the x strip took.
  const sx0 = Math.max(a.x, b.x);
  const sx1 = Math.min(a.x, b.x) + n;
  if (dz > 0) out.push({ x0: sx0, z0: a.z + n, x1: sx1, z1: b.z + n });
  else if (dz < 0) out.push({ x0: sx0, z0: b.z, x1: sx1, z1: a.z });
  return out.filter((r) => r.x1 > r.x0 && r.z1 > r.z0);
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** A world rect (no wider than n) as the texture rects it occupies with wrap-around: one to four. */
export function splitWrapped(r: TexelRect, n: number): { world: TexelRect; tx: number; tz: number }[] {
  const xs: [number, number][] = [];
  const zs: [number, number][] = [];
  const cut = (a0: number, a1: number, into: [number, number][]) => {
    const t = mod(a0, n);
    if (t + (a1 - a0) <= n) into.push([a0, a1]);
    else {
      const m = a0 + (n - t);
      into.push([a0, m], [m, a1]);
    }
  };
  cut(r.x0, r.x1, xs);
  cut(r.z0, r.z1, zs);
  const out: { world: TexelRect; tx: number; tz: number }[] = [];
  for (const [x0, x1] of xs) for (const [z0, z1] of zs) out.push({ world: { x0, z0, x1, z1 }, tx: mod(x0, n), tz: mod(z0, n) });
  return out;
}

/** A rect cut into tiles no longer than `max` a side. */
export function tiles(r: TexelRect, max: number): TexelRect[] {
  const out: TexelRect[] = [];
  for (let x = r.x0; x < r.x1; x += max)
    for (let z = r.z0; z < r.z1; z += max) out.push({ x0: x, z0: z, x1: Math.min(r.x1, x + max), z1: Math.min(r.z1, z + max) });
  return out;
}

function clip(r: TexelRect, w: { x: number; z: number }, n: number): TexelRect | null {
  const x0 = Math.max(r.x0, w.x);
  const z0 = Math.max(r.z0, w.z);
  const x1 = Math.min(r.x1, w.x + n);
  const z1 = Math.min(r.z1, w.z + n);
  return x1 > x0 && z1 > z0 ? { x0, z0, x1, z1 } : null;
}

const area = (r: TexelRect) => (r.x1 - r.x0) * (r.z1 - r.z0);

/** A block's key: world block coordinates packed into one number (blocks stay well within ±2^20). */
const blockKey = (bx: number, bz: number) => (bx + 1_048_576) * 2_097_152 + (bz + 1_048_576);
const blockOf = (key: number) => ({ bx: Math.floor(key / 2_097_152) - 1_048_576, bz: (key % 2_097_152) - 1_048_576 });

interface Level {
  /** Window origin, world texels; null until first placed. */
  at: { x: number; z: number } | null;
  /** Readable: everything in the window has been painted once since the last reset. */
  ready: boolean;
  /** World rects still to paint before the level is readable (after a reset or a jump), painted in rows. */
  pending: TexelRect[];
  /** Blocks of a readable level whose picture is stale (a chunk swapped, a new palette): repainted while read. */
  stale: Set<number>;
}

export class PaintPlan {
  readonly size: number;
  readonly levels: number;
  readonly texel: number;
  readonly step: number;
  readonly maxTile: number;
  /** Texels a side of the blocks stale land use is repainted in (divides `size`). */
  readonly block: number;
  /** Most tiles (draws of the chunks) a frame for budgeted work, beyond the new strips. */
  readonly maxDraws: number;
  /** Texels of new strips a frame beyond which a level that may wait does (two strips of the finest level). */
  readonly stripBudget: number;
  /** Most texels of new strips painted at once in a frame (PlanOptions.stripCap). */
  readonly stripCap: number;
  private readonly L: Level[];

  constructor(o: PlanOptions) {
    this.size = o.size;
    this.levels = o.levels;
    this.texel = o.texel;
    this.step = o.step;
    this.maxTile = o.maxTile ?? 512;
    this.block = o.block ?? Math.max(1, o.size / 16);
    if (o.size % this.block) throw new Error(`block ${this.block} must divide size ${o.size}`);
    this.maxDraws = o.maxDraws ?? 4;
    this.stripBudget = 2 * o.step * o.size;
    this.stripCap = o.stripCap ?? Infinity;
    this.L = Array.from({ length: o.levels }, () => ({ at: null, ready: false, pending: [], stale: new Set<number>() }));
  }

  /** The finest level from which every level is readable; `levels` when none is (read the computed ground). */
  get finestReady(): number {
    let k = this.levels;
    while (k > 0 && this.L[k - 1].ready) k--;
    return k;
  }

  /** Nothing left to paint. */
  get idle(): boolean {
    return this.L.every((l) => l.ready && l.pending.length === 0 && l.stale.size === 0);
  }

  /** Texels still to paint, all levels (stale blocks counted whole). */
  get pendingTexels(): number {
    let s = 0;
    for (const l of this.L) {
      for (const r of l.pending) s += area(r);
      s += l.stale.size * this.block * this.block;
    }
    return s;
  }

  window(level: number): { x: number; z: number } {
    return this.L[level].at ?? { x: 0, z: 0 };
  }

  /** Forget everything painted (a new date): nothing is readable until repainted, coarse levels first. */
  reset(): void {
    for (const l of this.L) {
      l.ready = false;
      l.stale.clear();
      l.pending = l.at ? [{ x0: l.at.x, z0: l.at.z, x1: l.at.x + this.size, z1: l.at.z + this.size }] : [];
    }
  }

  /** Repaint everything, reading the old picture meanwhile (a new palette). */
  invalidateAll(): void {
    for (let k = 0; k < this.levels; k++) {
      const l = this.L[k];
      if (l.at) this.markStale(k, { x0: l.at.x, z0: l.at.z, x1: l.at.x + this.size, z1: l.at.z + this.size });
    }
  }

  private markStale(k: number, r: TexelRect): void {
    const l = this.L[k];
    const B = this.block;
    // A block still to be painted (a level being repainted) needs nothing more; one already painted is stale.
    const pending = (bx: number, bz: number) =>
      l.pending.some((p) => p.x0 <= bx * B && p.z0 <= bz * B && p.x1 >= bx * B + B && p.z1 >= bz * B + B);
    for (let bx = Math.floor(r.x0 / B); bx * B < r.x1; bx++)
      for (let bz = Math.floor(r.z0 / B); bz * B < r.z1; bz++) if (!pending(bx, bz)) l.stale.add(blockKey(bx, bz));
  }

  /**
   * Repaint the ground in [x0, x1] × [z0, z1] (metres) in levels `finest` to `coarsest` whose window it overlaps. In a
   * readable level it is repainted in whole blocks while the old picture is read; in a level being repainted, the blocks
   * it has already painted are marked likewise, for once it is readable.
   */
  invalidate(x0: number, z0: number, x1: number, z1: number, finest = 0, coarsest = this.levels - 1): void {
    const n = this.size;
    for (let k = Math.max(0, finest); k <= Math.min(coarsest, this.levels - 1); k++) {
      const l = this.L[k];
      if (!l.at) continue;
      const T = this.texel * 2 ** k;
      const r = clip({ x0: Math.floor(x0 / T), z0: Math.floor(z0 / T), x1: Math.ceil(x1 / T), z1: Math.ceil(z1 / T) }, l.at, n);
      if (r) this.markStale(k, r);
    }
  }

  /** Not readable until repainted: stale land in the part of the window kept is painted with the new strips. */
  private staleToPending(l: Level): void {
    const B = this.block;
    for (const key of l.stale) {
      const { bx, bz } = blockOf(key);
      const c = clip({ x0: bx * B, z0: bz * B, x1: bx * B + B, z1: bz * B + B }, l.at!, this.size);
      if (c) l.pending.push(c);
    }
    l.stale.clear();
  }

  /**
   * Follow the camera at (x, z) metres and return what to paint this frame (`recovery`: the budget while a level is
   * not readable, default `budget`). New strips of a readable level are
   * always painted at once (they are small in flight). Then, within `budget` texels and `maxDraws` tiles: levels not
   * yet readable, coarsest first, in rows; then stale blocks, finest level first and nearest the camera first, a row's
   * neighbours merged into one tile. A level whose strips exceed a quarter of its window (a jump) stops being readable
   * until it is repainted. An unlimited budget also lifts the limit on tiles.
   */
  update(x: number, z: number, budget: number, recovery = budget): Tile[] {
    const n = this.size;
    const out: Tile[] = [];
    const emit = (level: number, r: TexelRect) => {
      for (const p of splitWrapped(r, n))
        for (const t of tiles(p.world, this.maxTile)) out.push({ level, rect: t, tx: mod(t.x0, n), tz: mod(t.z0, n) });
    };
    let stripTexels = 0;
    for (let k = 0; k < this.levels; k++) {
      const l = this.L[k];
      const T = this.texel * 2 ** k;
      const ideal = { x: Math.round(x / T) - n / 2, z: Math.round(z / T) - n / 2 };
      if (!l.at) {
        l.at = ideal;
        l.pending = [{ x0: ideal.x, z0: ideal.z, x1: ideal.x + n, z1: ideal.z + n }];
        continue;
      }
      const off = Math.max(Math.abs(ideal.x - l.at.x), Math.abs(ideal.z - l.at.z));
      if (off < this.step) continue;
      const strips = moveStrips(l.at, ideal, n);
      const a = strips.reduce((s, r) => s + area(r), 0);
      // A readable level may wait a frame or two, up to twice the step, while finer levels' strips take this one.
      if (l.ready && off < 2 * this.step && stripTexels > 0 && stripTexels + a > this.stripBudget) continue;
      const atOnce = l.ready && a <= (n * n) / 4 && stripTexels + a <= this.stripCap;
      if (atOnce) stripTexels += a;
      const at = ideal;
      l.pending = l.pending.map((r) => clip(r, at, n)).filter((r): r is TexelRect => r !== null);
      l.at = at;
      // Stale blocks wholly outside the window are gone; the strips paint the new ground fresh.
      const B = this.block;
      for (const key of l.stale) {
        const { bx, bz } = blockOf(key);
        if (!clip({ x0: bx * B, z0: bz * B, x1: bx * B + B, z1: bz * B + B }, at, n)) l.stale.delete(key);
      }
      if (atOnce) for (const r of strips) emit(k, r);
      else {
        if (l.ready || a > (n * n) / 4) {
          l.ready = false;
          this.staleToPending(l);
        }
        l.pending.push(...strips);
      }
    }
    const unlimited = budget === Infinity;
    const drawsAtStart = out.length;
    let used = 0;
    const room = (b = budget) => used < b && (unlimited || out.length - drawsAtStart < this.maxDraws);
    const take = (k: number) => {
      const l = this.L[k];
      while (l.pending.length && room(recovery)) {
        const r = l.pending[0];
        // Cut a first piece no larger than the budget left (in whole rows of tiles), keep the rest pending.
        const w = r.x1 - r.x0;
        const rows = Math.max(1, Math.min(r.z1 - r.z0, Math.ceil(Math.max(recovery - used, 1) / w), this.maxTile));
        const piece = { x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z0 + rows };
        if (piece.z1 >= r.z1) l.pending.shift();
        else r.z0 = piece.z1;
        used += area(piece);
        emit(k, piece);
      }
      if (!l.pending.length) l.ready = true;
    };
    for (let k = this.levels - 1; k >= 0; k--) if (!this.L[k].ready) take(k);
    for (let k = 0; k < this.levels && room(); k++) {
      const l = this.L[k];
      if (!l.ready || !l.stale.size || !l.at) continue;
      const B = this.block;
      const T = this.texel * 2 ** k;
      const cx = x / T;
      const cz = z / T;
      const at = l.at;
      // Nearest first, by rings of blocks around the camera: one pass, not a sort (a backlog can be thousands of blocks).
      const rings: number[][] = [];
      for (const key of l.stale) {
        const { bx, bz } = blockOf(key);
        const d = Math.floor(Math.max(Math.abs((bx + 0.5) * B - cx), Math.abs((bz + 0.5) * B - cz)) / B);
        (rings[d] ??= []).push(key);
      }
      const order = rings.flat();
      // Take the nearest blocks within the budget, then merge neighbours along a row into one tile.
      const chosen: { bx: number; bz: number }[] = [];
      let texels = 0;
      for (const key of order) {
        if (used + texels >= budget && chosen.length) break;
        if (!unlimited && chosen.length >= this.maxDraws * 4) break;
        chosen.push(blockOf(key));
        texels += B * B;
      }
      chosen.sort((p, q) => p.bz - q.bz || p.bx - q.bx);
      const runs: TexelRect[] = [];
      for (const c of chosen) {
        const last = runs.at(-1);
        if (last && last.z0 === c.bz * B && last.x1 === c.bx * B) last.x1 += B;
        else runs.push({ x0: c.bx * B, z0: c.bz * B, x1: c.bx * B + B, z1: c.bz * B + B });
      }
      // Nearest runs first, so a cap on tiles leaves the farthest for later.
      const runDist = (r: TexelRect) =>
        Math.max(0, Math.abs((r.x0 + r.x1) / 2 - cx) - (r.x1 - r.x0) / 2, Math.abs((r.z0 + r.z1) / 2 - cz) - B / 2);
      runs.sort((p, q) => runDist(p) - runDist(q));
      for (const r of runs) {
        if (!room()) break;
        const c = clip(r, at, n);
        for (let bx = r.x0 / B; bx < r.x1 / B; bx++) l.stale.delete(blockKey(bx, r.z0 / B));
        if (!c) continue;
        used += area(c);
        emit(k, c);
      }
    }
    return out;
  }
}
