/**
 * Where the cumulus clouds are: a deterministic hash over a 3 km cell grid that
 * drifts with the wind, plus the stratus deck of heavy overcast. Pure math, no
 * scene code. The renderer's CloudLayer builds its puffs from these bodies and the
 * AI tests lines of sight against the same density, so a pilot can only hide in a
 * cloud the player can see.
 *
 * The drift is a function of mission time (offset = wind × t), so the renderer and
 * the AI agree on where every cloud is at any moment.
 */
import type { Weather } from '../core/types';

export const CLOUD_CELL = 3000;

/** Density that the in-cloud fog (and the AI's line of sight) treats as opaque over ~80 m. */
const OPAQUE_PATH_M = 80;
const RAY_STEP_M = 100;

export function cloudHash(a: number, b: number, k: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(k, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/**
 * One dome of a cumulus cloud (drifting frame): a turret standing on the cloud's flat base, centre x, z, horizontal
 * radius r and height h above the base. Its density is DOME_GAIN (1 - ρ²/r² - s⁴/h⁴), s the height above the base,
 * clamped to 0..1: steep sides and a rounded crown.
 */
export interface CloudDome {
  x: number;
  z: number;
  r: number;
  h: number;
}

/** One cumulus cloud in the drifting frame (world position = frame position + wind offset). */
export interface CloudBody {
  /** Cell and index within the cell (seed for the renderer's puffs). */
  ix: number;
  iz: number;
  c: number;
  cx: number;
  cz: number;
  /** The old ellipsoid's bottom and top (m), which set the heap's height. */
  base: number;
  top: number;
  rx: number;
  rz: number;
  size: number;
  /** The flat base every dome stands on, near the condensation level (m), and the tallest crown's top. */
  floor: number;
  crown: number;
  /** The heap: a tall crown near the middle, lower domes toward the ragged edge. */
  domes: CloudDome[];
  /** Horizontal distance from (cx, cz) beyond which every dome's density is 0. */
  reach: number;
}

/**
 * The heap of domes (docs/world.md, "Clouds"). `width` is a dome's radius as a share of its height (a dome is
 * about as tall as it is wide); `most` caps the domes in one cloud (the AI reads each one); `fill` how much larger
 * their footprints add up to than the old ellipse's, so that the heap covers as much sky and blocks as many
 * lines of sight (docs/world.md gives the measured figures); `gap` the share of the middle ring left out of a large
 * cloud; `spread` how far out the domes stand (share of the ellipse), `lift` how tall the crowns are (share of the old
 * ellipsoid's height), `core` the core dome's radius (share of the ellipse's) and height.
 */
export const DOMES = { width: 0.6, most: 24, fill: 1.15, gap: 0.18, spread: 0.78, lift: 1.18, core: [0.8, 0.55] as const } as const;

/** Density per unit of a dome's e = 1 - ρ²/r² - s⁴/h⁴ (clamped to 1): the old ellipsoid's 1.5, a little denser. */
export const DOME_GAIN = 1.65;

/** Thickness of the soft layer at the flat base (m): density rises from 0 to full over it. */
export const BASE_RAMP_M = 30;

/**
 * How far above the weather's cloud top the crowns may rise (m), and the AI reads cloud: one limit for both, so no drawn
 * crown hides nobody. Thin layers (the seasonal weather makes them from 90 m) have heaps taller than the layer.
 */
export const CROWN_OVER_TOP_M = 100;

function bodyDomes(
  ix: number,
  iz: number,
  c: number,
  cx: number,
  cz: number,
  ax: number,
  az: number,
  height: number,
  ceiling: number,
): CloudDome[] {
  const seed = (k: number) => cloudHash(ix * 7 + c, iz * 13 + k, 500 + c);
  // As many domes as fit at about their natural width, fewer when the layer is thin (they grow flatter).
  const natural = Math.max(120, height * DOMES.width);
  const n = Math.max(1, Math.min(DOMES.most, Math.round((DOMES.fill * ax * az) / (natural * natural))));
  if (n === 1) return [{ x: cx, z: cz, r: Math.sqrt(ax * az), h: height }];
  // The dome radius that gives the heap `fill` times the ellipse's area.
  const rMean = Math.sqrt((DOMES.fill * ax * az) / n);
  const phase = seed(1) * Math.PI * 2;
  const out: CloudDome[] = [];
  for (let k = 0; k < n; k++) {
    // A sunflower spread over the ellipse: even, with some jitter, the first dome at the middle.
    const rr = k === 0 ? 0.08 * seed(2) : DOMES.spread * Math.sqrt((k + 0.3 * seed(k * 4 + 3)) / n);
    const a = phase + k * 2.39996 + 0.5 * (seed(k * 4 + 4) - 0.5);
    // Leave a gap or two in the middle ring of a large cloud.
    if (n >= 8 && k > 1 && rr > 0.35 && rr < 0.65 && seed(k * 4 + 5) < DOMES.gap) continue;
    const mid = Math.sqrt(Math.max(0, 1 - rr * rr));
    // Tallest near the middle, ragged and lower toward the edge; the crowns may rise above the old ellipsoid's top,
    // up to the layer's. The first dome is the heap's core, wide and lower than the crowns that stand round and on
    // it: the dense middle a pilot hides in.
    const crown = Math.min(1 - 0.7 * rr * rr, (0.6 + 0.4 * mid) * (0.75 + 0.35 * seed(k * 4 + 6))) * DOMES.lift;
    const h = Math.min(ceiling, height * (k === 0 ? DOMES.core[1] : crown));
    const r =
      k === 0 ? Math.max(rMean * 1.15, DOMES.core[0] * Math.sqrt(ax * az)) : rMean * (0.7 + 0.35 * mid) * (0.85 + 0.3 * seed(k * 4 + 7));
    out.push({ x: cx + Math.cos(a) * rr * ax, z: cz + Math.sin(a) * rr * az, r, h: Math.max(60, h) });
  }
  return out;
}

/** The cumulus bodies in one drifting-frame cell. */
export function cloudBodiesInCell(w: Weather, ix: number, iz: number): CloudBody[] {
  const out: CloudBody[] = [];
  const cover = w.cloudCover;
  if (cover <= 0.02) return out;
  const n = Math.floor(cover * 2.2 + cloudHash(ix, iz, 1));
  const thick = Math.max(200, w.cloudTopM - w.cloudBaseM);
  for (let c = 0; c < n; c++) {
    const cx = (ix + 0.1 + 0.8 * cloudHash(ix, iz, 10 + c)) * CLOUD_CELL;
    const cz = (iz + 0.1 + 0.8 * cloudHash(ix, iz, 20 + c)) * CLOUD_CELL;
    const size = (500 + 1300 * cloudHash(ix, iz, 30 + c)) * (0.7 + cover * 0.6);
    const rx = size * (0.8 + 0.4 * cloudHash(ix, iz, 40 + c));
    const rz = size * (0.8 + 0.4 * cloudHash(ix, iz, 50 + c));
    const base = w.cloudBaseM + (cloudHash(ix, iz, 60 + c) - 0.5) * 120;
    const top = base + thick * (0.35 + 0.65 * cloudHash(ix, iz, 70 + c)) * Math.min(1, size / 1200 + 0.3);
    // One condensation level for the whole sky, within a few tens of metres.
    const floor = w.cloudBaseM - 20 + (cloudHash(ix, iz, 80 + c) - 0.5) * 30;
    const height = Math.max(80, top - floor);
    const ceiling = Math.min(Math.max(height, w.cloudTopM - floor), w.cloudTopM + CROWN_OVER_TOP_M - floor);
    const domes = bodyDomes(ix, iz, c, cx, cz, rx * 0.75, rz * 0.75, height, ceiling);
    let reach = 0;
    let crown = 0;
    for (const d of domes) {
      reach = Math.max(reach, Math.hypot(d.x - cx, d.z - cz) + d.r);
      crown = Math.max(crown, floor + d.h);
    }
    out.push({ ix, iz, c, cx, cz, base, top, rx, rz, size, floor, crown, domes, reach });
  }
  return out;
}

/** 0..1 density of one body at drifting-frame (lx, y, lz), before the base ramp; 0 outside its domes. */
export function bodyDensity(b: CloudBody, lx: number, y: number, lz: number): number {
  const s = Math.max(0, y - b.floor);
  let best = 0;
  for (const d of b.domes) {
    const dx = lx - d.x;
    const dz = lz - d.z;
    const sh = (s / d.h) * (s / d.h);
    // s⁴, not s²: steep sides and a rounded crown, a turret rather than a bun.
    const e = 1 - (dx * dx + dz * dz) / (d.r * d.r) - sh * sh;
    if (e > best) best = e;
  }
  return best;
}

/**
 * Below this line-of-sight transmittance an aircraft can't be made out at any range (optical
 * depth ~1.2, about 100 m of cumulus core). Perception's contrast limit (D-081) and the quick
 * builder's clear head-on start both use it.
 */
export const SIGHT_MIN_TRANSMITTANCE = 0.3;

/** Wind drift of the cloud frame at mission time t (x, z metres). */
export function cloudDrift(w: Weather, t: number): { x: number; z: number } {
  return { x: w.wind[0] * t, z: w.wind[2] * t };
}

/** Cached cloud field for one weather; answers density and line-of-sight queries. */
export class CloudField {
  private readonly cells = new Map<number, CloudBody[]>();

  constructor(readonly weather: Weather) {}

  /** True when there are no clouds at all (every query returns 0 / 1). */
  get clear(): boolean {
    return this.weather.cloudCover <= 0.02;
  }

  bodiesInCell(ix: number, iz: number): CloudBody[] {
    const key = (ix + 32768) * 65536 + (iz + 32768);
    let list = this.cells.get(key);
    if (!list) {
      if (this.cells.size > 1500) this.cells.clear();
      list = cloudBodiesInCell(this.weather, ix, iz);
      this.cells.set(key, list);
    }
    return list;
  }

  /** Altitude band (m) outside which density is always 0. */
  band(): { lo: number; hi: number } {
    const w = this.weather;
    return { lo: w.cloudBaseM - 110, hi: w.cloudTopM + CROWN_OVER_TOP_M };
  }

  /** 0..1 cloud density at a world position at mission time t. */
  densityAt(x: number, y: number, z: number, t: number): number {
    const w = this.weather;
    // The overcast's layer, under which the heaps still stand: the denser of the two counts.
    const inLayer = w.cloudCover > 0.6 && y > w.cloudBaseM + 40 && y < w.cloudBaseM + (w.cloudTopM - w.cloudBaseM) * 0.6;
    const layer = inLayer ? Math.min(1, (w.cloudCover - 0.6) * 3) : 0;
    if (layer === 1) return 1;
    if (w.cloudCover <= 0.02 || y < w.cloudBaseM - 50 || y > w.cloudTopM + CROWN_OVER_TOP_M) return 0;
    const lx = x - w.wind[0] * t;
    const lz = z - w.wind[2] * t;
    const ix = Math.floor(lx / CLOUD_CELL);
    const iz = Math.floor(lz / CLOUD_CELL);
    let best = layer;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const c of this.bodiesInCell(ix + i, iz + j)) {
          // Below the flat base, above the tallest crown or beyond the heap's reach: nothing to read.
          if (y < c.floor - BASE_RAMP_M / 2 || y > c.crown) continue;
          const dx = lx - c.cx;
          const dz = lz - c.cz;
          if (dx * dx + dz * dz > c.reach * c.reach) continue;
          // Each body's own base fade before the greatest is taken: where a higher base overlaps a lower cloud, the
          // higher body's faded density must not replace the lower one's.
          const d = Math.min(1, bodyDensity(c, lx, y, lz) * DOME_GAIN) * Math.min(1, (y - c.floor) / BASE_RAMP_M + 0.5);
          if (d > best) best = d;
        }
    return best;
  }

  /**
   * Centre of the nearest cloud a pilot at (x, y, z) could hide in, within `maxR`
   * metres horizontally, at mission time t: a cumulus body's core, or, under a solid
   * overcast, the deck straight above or below. Null when there is none in reach.
   */
  nearestCloud(x: number, _y: number, z: number, t: number, maxR: number): { x: number; y: number; z: number; radius: number } | null {
    const w = this.weather;
    if (this.clear) return null;
    if (w.cloudCover > 0.6) return { x, y: w.cloudBaseM + (w.cloudTopM - w.cloudBaseM) * 0.3, z, radius: Infinity };
    const lx = x - w.wind[0] * t;
    const lz = z - w.wind[2] * t;
    const ix = Math.floor(lx / CLOUD_CELL);
    const iz = Math.floor(lz / CLOUD_CELL);
    const rc = Math.ceil(maxR / CLOUD_CELL) + 1;
    let best: CloudBody | null = null;
    let bestD = Infinity;
    for (let i = -rc; i <= rc; i++)
      for (let j = -rc; j <= rc; j++)
        for (const c of this.bodiesInCell(ix + i, iz + j)) {
          // Too thin to hide in.
          if (c.top - c.base < 250 || Math.min(c.rx, c.rz) < 450) continue;
          const d = Math.hypot(c.cx - lx, c.cz - lz);
          if (d < bestD && d <= maxR) {
            bestD = d;
            best = c;
          }
        }
    if (!best) return null;
    return {
      x: best.cx + w.wind[0] * t,
      // Inside the tall crown in the middle, below its widest part.
      y: best.floor + best.domes[0].h * 0.3,
      z: best.cz + w.wind[2] * t,
      // The core dome: a heap's crowns and ragged edge are too thin to circle in.
      radius: Math.min(Math.min(best.rx, best.rz) * 0.75, best.domes[0].r),
    };
  }

  /**
   * Fraction of light that gets through the cloud between two points (1 = clear,
   * → 0 through a cloud core). Beer–Lambert over the sampled density, with ~80 m of
   * full density treated as one optical depth (the renderer's in-cloud fog).
   */
  transmittance(ax: number, ay: number, az: number, bx: number, by: number, bz: number, t: number): number {
    if (this.clear) return 1;
    const { lo, hi } = this.band();
    // Clip the segment to the cloud band.
    let s0 = 0;
    let s1 = 1;
    const dy = by - ay;
    if (Math.abs(dy) < 1e-6) {
      if (ay < lo || ay > hi) return 1;
    } else {
      const u0 = (lo - ay) / dy;
      const u1 = (hi - ay) / dy;
      s0 = Math.max(0, Math.min(u0, u1));
      s1 = Math.min(1, Math.max(u0, u1));
      if (s1 <= s0) return 1;
    }
    const len = Math.hypot(bx - ax, dy, bz - az) * (s1 - s0);
    if (len < 1) return 1;
    const n = Math.max(1, Math.ceil(len / RAY_STEP_M));
    const ds = len / n;
    let depth = 0;
    for (let k = 0; k < n; k++) {
      const s = s0 + ((k + 0.5) / n) * (s1 - s0);
      depth += this.densityAt(ax + (bx - ax) * s, ay + dy * s, az + (bz - az) * s, t) * ds;
      if (depth > OPAQUE_PATH_M * 5) return 0;
    }
    return Math.exp(-depth / OPAQUE_PATH_M);
  }
}
