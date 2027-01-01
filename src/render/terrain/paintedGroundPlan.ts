/**
 * The arithmetic of the painted ground (paintedGround.ts), apart from any GPU: which texels of which level need
 * painting as the camera moves, where they live in a texture addressed with wrap-around, and in what order they are
 * painted within a budget.
 *
 * Level k is a square window of `size` × `size` texels, each `texel · 2^k` metres across, over the world texel grid
 * of that level (texel (i, j) covers x in [i·T, (i+1)·T), z likewise). World texel (i, j) lives at texture texel
 * (i mod size, j mod size), so a window that moves keeps what it shares with its old position and only the new
 * strips are painted. A window follows the camera in steps of `step` texels, so the camera is always at least
 * `size/2 − step` texels from its edges (`coverageHalfWidth` also keeps two texels for the bilinear read).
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
}

/** Metres from the camera within which level k can always be read (the ring it is trusted for). */
export function coverageHalfWidth(level: number, texel: number, size: number, step: number): number {
  return (size / 2 - step - 2) * texel * 2 ** level;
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

interface Level {
  /** Window origin, world texels; null until first placed. */
  at: { x: number; z: number } | null;
  /** Readable: everything in the window has been painted once since the last reset. */
  ready: boolean;
  /** World rects still to paint. */
  pending: TexelRect[];
}

export class PaintPlan {
  readonly size: number;
  readonly levels: number;
  readonly texel: number;
  readonly step: number;
  readonly maxTile: number;
  private readonly L: Level[];

  constructor(o: PlanOptions) {
    this.size = o.size;
    this.levels = o.levels;
    this.texel = o.texel;
    this.step = o.step;
    this.maxTile = o.maxTile ?? 512;
    this.L = Array.from({ length: o.levels }, () => ({ at: null, ready: false, pending: [] }));
  }

  /** The finest level from which every level is readable; `levels` when none is (read the computed ground). */
  get finestReady(): number {
    let k = this.levels;
    while (k > 0 && this.L[k - 1].ready) k--;
    return k;
  }

  /** Nothing left to paint. */
  get idle(): boolean {
    return this.L.every((l) => l.ready && l.pending.length === 0);
  }

  /** Texels still to paint, all levels. */
  get pendingTexels(): number {
    let s = 0;
    for (const l of this.L) for (const r of l.pending) s += area(r);
    return s;
  }

  window(level: number): { x: number; z: number } {
    return this.L[level].at ?? { x: 0, z: 0 };
  }

  /** Forget everything painted (a new date): nothing is readable until repainted, coarse levels first. */
  reset(): void {
    for (const l of this.L) {
      l.ready = false;
      l.pending = l.at ? [{ x0: l.at.x, z0: l.at.z, x1: l.at.x + this.size, z1: l.at.z + this.size }] : [];
    }
  }

  /** Repaint everything, reading the old picture meanwhile (a new palette). */
  invalidateAll(): void {
    for (const l of this.L) if (l.at) l.pending = [{ x0: l.at.x, z0: l.at.z, x1: l.at.x + this.size, z1: l.at.z + this.size }];
  }

  /**
   * Repaint the ground in [x0, x1] × [z0, z1] (metres) in each level from `finest` up whose window it overlaps
   * (also a level being repainted: what it has painted may be stale). A level whose list grows past a window's worth
   * repaints its window once instead.
   */
  invalidate(x0: number, z0: number, x1: number, z1: number, finest = 0): void {
    const n = this.size;
    for (let k = Math.max(0, finest); k < this.levels; k++) {
      const l = this.L[k];
      if (!l.at) continue;
      const T = this.texel * 2 ** k;
      const r = clip({ x0: Math.floor(x0 / T), z0: Math.floor(z0 / T), x1: Math.ceil(x1 / T), z1: Math.ceil(z1 / T) }, l.at, n);
      if (!r) continue;
      l.pending.push(r);
      if (l.pending.reduce((a, p) => a + area(p), 0) > n * n) l.pending = [{ x0: l.at.x, z0: l.at.z, x1: l.at.x + n, z1: l.at.z + n }];
    }
  }

  /**
   * Follow the camera at (x, z) metres and return what to paint this frame. New strips of a readable level are
   * always painted at once (they are small in flight). Then, within `budget` texels: levels not yet readable,
   * coarsest first, then invalidated rects, finest first. A level whose strips exceed a quarter of its window
   * (a jump) stops being readable until it is repainted.
   */
  update(x: number, z: number, budget: number): Tile[] {
    const n = this.size;
    const out: Tile[] = [];
    const emit = (level: number, r: TexelRect) => {
      for (const p of splitWrapped(r, n))
        for (const t of tiles(p.world, this.maxTile)) out.push({ level, rect: t, tx: mod(t.x0, n), tz: mod(t.z0, n) });
    };
    for (let k = 0; k < this.levels; k++) {
      const l = this.L[k];
      const T = this.texel * 2 ** k;
      const ideal = { x: Math.round(x / T) - n / 2, z: Math.round(z / T) - n / 2 };
      if (!l.at) {
        l.at = ideal;
        l.pending = [{ x0: ideal.x, z0: ideal.z, x1: ideal.x + n, z1: ideal.z + n }];
        continue;
      }
      if (Math.abs(ideal.x - l.at.x) < this.step && Math.abs(ideal.z - l.at.z) < this.step) continue;
      const strips = moveStrips(l.at, ideal, n);
      const at = ideal;
      l.pending = l.pending.map((r) => clip(r, at, n)).filter((r): r is TexelRect => r !== null);
      l.at = at;
      const a = strips.reduce((s, r) => s + area(r), 0);
      if (l.ready && a <= (n * n) / 4) for (const r of strips) emit(k, r);
      else {
        if (a > (n * n) / 4) l.ready = false;
        l.pending.push(...strips);
      }
    }
    let used = 0;
    const take = (k: number) => {
      const l = this.L[k];
      while (l.pending.length && used < budget) {
        const r = l.pending[0];
        // Cut a first piece no larger than the budget left (in whole rows of tiles), keep the rest pending.
        const w = r.x1 - r.x0;
        const rows = Math.max(1, Math.min(r.z1 - r.z0, Math.ceil(Math.max(budget - used, 1) / w), this.maxTile));
        const piece = { x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z0 + rows };
        if (piece.z1 >= r.z1) l.pending.shift();
        else r.z0 = piece.z1;
        used += area(piece);
        emit(k, piece);
      }
      if (!l.pending.length) l.ready = true;
    };
    for (let k = this.levels - 1; k >= 0; k--) if (!this.L[k].ready) take(k);
    for (let k = 0; k < this.levels; k++) if (this.L[k].ready && this.L[k].pending.length) take(k);
    return out;
  }
}
