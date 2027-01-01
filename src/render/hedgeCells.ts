/**
 * Hedgerow placement for one 500 m cell: bushy stretches a few metres long along the field edges the
 * terrain shader paints with a hedge, varied in height and tone, with gaps and gates, and now and then
 * a tree standing in the hedge. Pure (three math only), so it runs in a web worker (hedgeWorker.ts).
 *
 * The field layout comes from `world/fields.ts`, the shader's own on the processor. The cell is sampled
 * on a 4 m grid; where two neighbouring samples lie in different fields and either carries a hedge, the
 * edge between them is found by halving, and a stretch is stood in the middle of the painted band: on
 * the edge if both fields are hedged, 1.4 m into the hedged one if only one is. It runs along the edge,
 * turned by the gradient of the shader's distance to it.
 */
import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import { fieldAt, HEDGE_BAND, newFieldSample, type FieldSample } from '../world/fields';
import { frontOn } from '../world/frontline';
import { aerodromeClearance, forestDensityAt, TOWNS_WORLD } from '../world/landuse';
import { roadNetwork } from '../world/roads';
import { coastDistance, riverQuery, terrainHeightAt } from '../world/terrain';
import { SEASON_LEAF, type Season } from './treeCells';
import { airfieldKeepOut, FARM_TRACK_WIDTH, farmSites, farmTracks } from './townTiles';

export const HEDGE_CELL = 500;
export const KIND_BUSH = 0;
/** Pollarded trees standing in the hedge. */
export const KIND_HEDGE_TREE = 1;
/** Tall hedgerow oaks and ashes, grown out. */
export const KIND_TALL_TREE = 2;
export const HEDGE_KINDS = 3;
/** At most this many stretches and trees in a cell (a Flanders cell holds about 900 stretches). */
export const MAX_BUSHES = 4000;
export const MAX_HEDGE_TREES = 150;
/** The grid the cell is sampled on, m. */
const STEP = 4;
/** At most one stretch stands in each square this wide, m: stretches are spaced about this far apart. */
const SPOT = 2.6;
/** A stretch's length, m: longer than the spacing, so that neighbours overlap into one hedge. */
export const HEDGE_LEN: [number, number] = [5.2, 6.6];
/** Trees in a hedge stand at least this far apart, m. */
export const TREE_SPACING = 28;

export interface HedgeCellRequest {
  id: number;
  ix: number;
  iz: number;
  date: string;
  season: Season;
}

export interface HedgeCellData {
  key: string;
  cx: number;
  cz: number;
  kinds: { m: Float32Array; c: Float32Array; n: number }[];
}

/** A stretch of hedge: centre, turn (local z along the hedge), length, height and thickness, m. */
export interface Bush {
  x: number;
  z: number;
  rot: number;
  len: number;
  h: number;
  t: number;
  shade: number;
  /** How far into the hedged field it should stand: 0 on the edge, HEDGE_BAND / 2 inside one field. */
  offset: number;
}

export interface HedgePlan {
  bushes: Bush[];
  trees: { x: number; z: number; rot: number; s: number; shade: number; tall: boolean }[];
}

export const HEDGE_TONES: Record<Season, string[]> = {
  spring: ['#44663a', '#4e7036', '#3e5c32', '#55763c'],
  summer: ['#3a5630', '#425f33', '#35502d', '#466234'],
  autumn: ['#585430', '#645c36', '#524f31', '#5f5131'],
  // Bare hawthorn and hazel: brown-grey twigs.
  winter: ['#4f473a', '#5a5040', '#47423a', '#554b3c'],
};
/** Hedgerow trees wear the season of every other tree. */
const TREE_TONES = SEASON_LEAF;

function hash(x: number, z: number, k: number): number {
  let h = Math.imul(Math.floor(x) | 0, 0x27d4eb2d) ^ Math.imul(Math.floor(z) | 0, 0x165667b1) ^ Math.imul(k, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

const keyOf = (s: FieldSample) =>
  ((s.dcx * 73856093) ^ (s.dcy * 19349663) ^ (s.fa * 83492791) ^ (s.fb * 45989) ^ (s.irregular ? 1 : 0)) | 0;

type Seg = { ax: number; az: number; bx: number; bz: number; hw: number };

function roadsNear(x0: number, z0: number, x1: number, z1: number): Seg[] {
  const out: Seg[] = [];
  for (const r of roadNetwork())
    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i],
        b = r.points[i + 1];
      if (Math.max(a.x, b.x) < x0 - 20 || Math.min(a.x, b.x) > x1 + 20 || Math.max(a.z, b.z) < z0 - 20 || Math.min(a.z, b.z) > z1 + 20)
        continue;
      out.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, hw: r.width / 2 });
    }
  return out;
}

function segDist(s: Seg, x: number, z: number): number {
  const dx = s.bx - s.ax,
    dz = s.bz - s.az;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
  return Math.hypot(s.ax + dx * t - x, s.az + dz * t - z);
}

/** Whether a point is in a box, or within `margin` of it. */
function inBox(b: ReturnType<typeof airfieldKeepOut>[number], x: number, z: number, margin: number): boolean {
  const dx = x - b.x,
    dz = z - b.z;
  return Math.abs(dx * b.ux + dz * b.uz) < b.hu + margin && Math.abs(dx * b.vx + dz * b.vz) < b.hv + margin;
}

/**
 * Why a hedge may not stand at a point: null if it may. A stretch from (x, z) − (hx, hz) to (x, z) + (hx, hz) is
 * kept off roads and farm tracks along its whole length.
 */
export function hedgeExcluded(
  x: number,
  z: number,
  ctx: {
    front: ReturnType<typeof frontOn>;
    roads: Seg[];
    tracks: Seg[];
    wooded: boolean;
    farms: { x: number; z: number }[];
    /** The ground kept clear at aerodromes in use, with their approaches (`airfieldKeepOut`). */
    airfields: ReturnType<typeof airfieldKeepOut>;
  },
  hx = 0,
  hz = 0,
): string | null {
  if (aerodromeClearance(x, z) < 1 || ctx.airfields.some((b) => inBox(b, x, z, Math.hypot(hx, hz) + 2))) return 'aerodrome';
  for (const t of TOWNS_WORLD) {
    const d = Math.hypot(t.x - x, t.z - z);
    if (d < t.radius * 1.3 + 60) return 'town';
  }
  for (const f of ctx.farms) if (Math.hypot(f.x - x, f.z - z) < 70) return 'farm';
  if (Math.abs(ctx.front.signedDistance(x, z)) < 700) return 'trench';
  if (ctx.front.craterIntensity(x, z) > 0.2) return 'churned';
  if (coastDistance(x, z) < 200) return 'coast';
  for (let t = -1; t <= 1; t += hx || hz ? 0.5 : 2) {
    const px = x + hx * t,
      pz = z + hz * t;
    for (const s of ctx.roads) if (segDist(s, px, pz) < s.hw + 2.5) return 'road';
    for (const s of ctx.tracks) if (segDist(s, px, pz) < s.hw + 2) return 'track';
  }
  const rq = riverQuery(x, z, 60);
  if (rq.river && rq.distance < rq.river.width / 2 + 5) return 'river';
  if (ctx.wooded && forestDensityAt(x, z) > 0.4) return 'wood';
  return null;
}

const sA = newFieldSample();
const sB = newFieldSample();

const sT = newFieldSample();

/** The shader's distance to the edge at (x, z) if that point is in field `key`, else −1. */
function edgeIn(x: number, z: number, key: number): number {
  fieldAt(x, z, sT);
  return keyOf(sT) === key ? sT.edge : -1;
}

/** The edge between (ax, az), in field `keyA`, and (bx, bz), by halving, to a few centimetres: where along a–b. */
function edgeBetween(ax: number, az: number, bx: number, bz: number, keyA: number): number {
  let lo = 0,
    hi = 1;
  for (let it = 0; it < 7; it++) {
    const t = (lo + hi) / 2;
    fieldAt(ax + (bx - ax) * t, az + (bz - az) * t, sT);
    if (keyOf(sT) === keyA) lo = t;
    else hi = t;
  }
  return (lo + hi) / 2;
}

/** One-sided where the other side lies in another field. */
function slope(e1: number, e0: number, e: number, h: number): number {
  if (e1 >= 0 && e0 >= 0) return (e1 - e0) / (2 * h);
  return e1 >= 0 ? (e1 - e) / h : (e - e0) / h;
}

/**
 * From (x, z) in field `key`, to where the shader's distance to the edge is `offset`, along its gradient
 * (slope about 1). Returns the point and the gradient there, which gives the way the hedge runs, or null.
 */
function toBand(x: number, z: number, key: number, offset: number): { x: number; z: number; gx: number; gz: number } | null {
  const h = 0.3;
  let gx = 0,
    gz = 0;
  for (let it = 0; it < 5; it++) {
    const e = edgeIn(x, z, key);
    if (e < 0) return null;
    gx = slope(edgeIn(x + h, z, key), edgeIn(x - h, z, key), e, h);
    gz = slope(edgeIn(x, z + h, key), edgeIn(x, z - h, key), e, h);
    const g2 = gx * gx + gz * gz;
    if (!(g2 > 0.04)) return null;
    if (Math.abs(e - offset) < 0.05) return { x, z, gx, gz };
    x += (gx * (offset - e)) / g2;
    z += (gz * (offset - e)) / g2;
  }
  const e = edgeIn(x, z, key);
  return e >= 0 && Math.abs(e - offset) < 0.2 ? { x, z, gx, gz } : null;
}

/** Everything placed in cell (ix, iz), before packing. */
export function planHedgeCell(ix: number, iz: number, date: string): HedgePlan {
  const x0 = ix * HEDGE_CELL,
    z0 = iz * HEDGE_CELL;
  const plan: HedgePlan = { bushes: [], trees: [] };
  const front = frontOn(date);
  // Whole cells in a town, on the line or in the sea hold none: a cheap look first.
  let open = false;
  for (let j = 0; j <= 4 && !open; j++)
    for (let i = 0; i <= 4 && !open; i++) {
      const x = x0 + (i / 4) * HEDGE_CELL,
        z = z0 + (j / 4) * HEDGE_CELL;
      open = Math.abs(front.signedDistance(x, z)) > 600 && coastDistance(x, z) > 150 && front.craterIntensity(x, z) < 0.3;
    }
  if (!open) return plan;
  let forestMax = 0;
  for (let j = 0; j <= 6 && forestMax < 0.25; j++)
    for (let i = 0; i <= 6; i++) forestMax = Math.max(forestMax, forestDensityAt(x0 + (i / 6) * HEDGE_CELL, z0 + (j / 6) * HEDGE_CELL));
  const ctx = {
    front,
    roads: roadsNear(x0, z0, x0 + HEDGE_CELL, z0 + HEDGE_CELL),
    tracks: farmTracks(x0 - 20, z0 - 20, x0 + HEDGE_CELL + 20, z0 + HEDGE_CELL + 20).flatMap((pts) =>
      pts.slice(1).map((b, i) => ({ ax: pts[i].x, az: pts[i].z, bx: b.x, bz: b.z, hw: FARM_TRACK_WIDTH / 2 })),
    ),
    wooded: forestMax >= 0.25,
    farms: farmSites(x0 - 100, z0 - 100, x0 + HEDGE_CELL + 100, z0 + HEDGE_CELL + 100),
    airfields: airfieldKeepOut(date).filter((b) => Math.hypot(b.x - x0 - HEDGE_CELL / 2, b.z - z0 - HEDGE_CELL / 2) < 2500),
  };
  // The field at every grid point.
  const n = HEDGE_CELL / STEP + 1;
  const keys = new Int32Array(n * n);
  const hedged = new Uint8Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      fieldAt(x0 + i * STEP, z0 + j * STEP, sA);
      keys[j * n + i] = keyOf(sA);
      hedged[j * n + i] = sA.hedge ? 1 : 0;
    }
  const taken = new Set<number>();
  const spot = (x: number, z: number) => Math.floor(x / SPOT) * 100003 + Math.floor(z / SPOT);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      for (const [di, dj] of [
        [1, 0],
        [0, 1],
      ]) {
        if (i + di >= n || j + dj >= n) continue;
        // A pair along the cell's far side belongs to the next cell, which samples the same line.
        if ((di === 1 && j === n - 1) || (dj === 1 && i === n - 1)) continue;
        const k2 = (j + dj) * n + (i + di);
        if (keys[k] === keys[k2] || !(hedged[k] || hedged[k2])) continue;
        if (plan.bushes.length >= MAX_BUSHES) break;
        // The edge between them, then the middle of the painted band: on the edge if both fields are
        // hedged, inside the hedged one if only one is.
        const ax = x0 + i * STEP,
          az = z0 + j * STEP;
        const bx = ax + di * STEP,
          bz = az + dj * STEP;
        const t = edgeBetween(ax, az, bx, bz, keys[k]);
        const both = hedged[k] && hedged[k2];
        const intoA = hedged[k] === 1;
        // Start just inside the hedged field.
        const s = intoA ? t - 0.0125 : t + 0.0125;
        const offset = both ? 0 : HEDGE_BAND / 2;
        const at = toBand(ax + (bx - ax) * s, az + (bz - az) * s, intoA ? keys[k] : keys[k2], offset);
        if (!at) continue;
        const { x: px, z: pz } = at;
        if (taken.has(spot(px, pz))) continue;
        const rot = Math.atan2(-at.gz, at.gx); // local z along (−gz, gx)
        // Gaps and gates: whole stretches of about 7 m missing here and there.
        if (hash(px / 7, pz / 7, 21) < 0.08) continue;
        const len = HEDGE_LEN[0] + (HEDGE_LEN[1] - HEDGE_LEN[0]) * hash(px, pz, 22);
        if (hedgeExcluded(px, pz, ctx, (Math.sin(rot) * len) / 2, (Math.cos(rot) * len) / 2)) continue;
        taken.add(spot(px, pz));
        const fl = fieldAt(px, pz, sB).flanders;
        // Height and thickness vary smoothly along the line: a long swell and a shorter one.
        const tall = 0.5 + 0.5 * Math.sin(px * 0.031 + pz * 0.017) * Math.cos(px * 0.011 - pz * 0.027);
        const swell = 0.5 + 0.5 * Math.sin(px * 0.11 + pz * 0.083 + 2 * Math.sin(pz * 0.045 - px * 0.02));
        plan.bushes.push({
          x: px,
          z: pz,
          rot,
          len,
          h: (1.3 + 0.9 * fl) * (0.8 + 0.45 * tall) * (0.9 + 0.2 * swell) * (0.97 + 0.06 * hash(px, pz, 23)),
          t: (both ? 2.7 : 2.0) * (0.88 + 0.2 * swell),
          shade: 0.9 + 0.12 * swell + 0.06 * hash(px, pz, 25),
          offset,
        });
        // Now and then a tree in the hedge, never crowded: pollards mostly, a tall oak here and there.
        if (
          plan.trees.length < MAX_HEDGE_TREES &&
          hash(px, pz, 26) < 0.025 + 0.04 * fl &&
          !plan.trees.some((t) => Math.hypot(t.x - px, t.z - pz) < TREE_SPACING)
        ) {
          const tallTree = hash(px, pz, 32) < 0.35;
          plan.trees.push({
            x: px,
            z: pz,
            rot: hash(px, pz, 27) * 6.28,
            s: tallTree ? 0.85 + 0.35 * hash(px, pz, 28) : 0.85 + 0.4 * hash(px, pz, 28),
            shade: 0.88 + 0.24 * hash(px, pz, 29),
            tall: tallTree,
          });
        }
      }
    }
  return plan;
}

export function buildHedgeCell(ix: number, iz: number, date: string, season: Season): HedgeCellData {
  const plan = planHedgeCell(ix, iz, date);
  const tones = HEDGE_TONES[season].map((c) => new Color(c));
  const leaf = TREE_TONES[season].map((c) => new Color(c));
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const p = new Vector3();
  const s = new Vector3();
  const bushes = { m: new Float32Array(plan.bushes.length * 16), c: new Float32Array(plan.bushes.length * 3), n: plan.bushes.length };
  plan.bushes.forEach((b, i) => {
    q.setFromAxisAngle(up, b.rot);
    m.compose(p.set(b.x, terrainHeightAt(b.x, b.z) - 0.25, b.z), q, s.set(b.t, b.h + 0.25, b.len)).toArray(bushes.m, i * 16);
    // The tone changes in patches of a few tens of metres, not from stretch to stretch.
    const c = tones[Math.floor(hash(b.x / 23, b.z / 23, 30) * tones.length) % tones.length];
    bushes.c.set([c.r * b.shade, c.g * b.shade, c.b * b.shade], i * 3);
  });
  const packTrees = (list: HedgePlan['trees']) => {
    const out = { m: new Float32Array(list.length * 16), c: new Float32Array(list.length * 3), n: list.length };
    list.forEach((t, i) => {
      q.setFromAxisAngle(up, t.rot);
      m.compose(p.set(t.x, terrainHeightAt(t.x, t.z) - 0.3, t.z), q, s.set(t.s, t.s, t.s)).toArray(out.m, i * 16);
      const c = leaf[Math.floor(hash(t.x, t.z, 31) * leaf.length) % leaf.length];
      out.c.set([c.r * t.shade, c.g * t.shade, c.b * t.shade], i * 3);
    });
    return out;
  };
  const kinds = [bushes, packTrees(plan.trees.filter((t) => !t.tall)), packTrees(plan.trees.filter((t) => t.tall))];
  return { key: `${ix},${iz}`, cx: x0c(ix), cz: x0c(iz), kinds };
}

const x0c = (i: number) => (i + 0.5) * HEDGE_CELL;
