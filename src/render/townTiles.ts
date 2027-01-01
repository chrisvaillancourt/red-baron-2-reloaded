/**
 * Building placement for one 8 km town tile. Pure (three math only) so it runs in a web worker
 * (townWorker.ts): a city tile takes 15 ms or more, far too long for the main thread. The result is
 * packed instance matrices and colours, ready for InstancedMesh.
 *
 * A place is laid out the way the villages of Artois, Picardy and Flanders stood in 1917. The roads of
 * `roadNetwork` that meet there are its streets; where fewer than three do, lanes are added. The
 * church stands on a small square where they meet. Houses stand in rows along both sides of every
 * street, fronting it behind a small setback with the ridge mostly along it: shoulder to shoulder at
 * the centre, with gaps farther out. Side lanes branch off the streets. Behind the houses lie gardens
 * and orchards with low hedges and a few fruit trees. Courtyard farms (house, barn and stables around a
 * yard) stand at the ends of the streets and alone in the fields, linked to the nearest road by a
 * track. Towns and cities have a main square and a grid of blocks of brick row houses around it.
 * Near the front, buildings lie in ruins as the shelling history says.
 *
 * Nothing overlaps: each building is checked against the others, the streets and the water before it
 * is placed, and one that doesn't fit is left out.
 */
import { Color, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { aerodromesActiveOn } from '../data/aerodromes';
import { seasonOf } from './environment';
import { SEASON_LEAF } from './treeCells';
import { frontOn, type FrontDay } from '../world/frontline';
import { forestDensityAt, TOWNS_WORLD, townDensityAt, type TownWorld } from '../world/landuse';
import { ON_GROUND } from './groundLayers';
import { roadNetwork } from '../world/roads';
import type { Pt } from '../world/segmentIndex';
import { coastDistance, riverQuery, terrainHeightAt } from '../world/terrain';

export const TILE = 8000;

export interface TownTileRequest {
  id: number;
  cx: number;
  cz: number;
  date: string;
  buildingDistance: number;
}

/** Packed instances: matrices (16 floats) and optional colours (3 floats) per instance. */
export interface InstanceSet {
  m: Float32Array;
  c: Float32Array | null;
  n: number;
}

export interface TownTileData {
  walls: InstanceSet;
  roofs: InstanceSet;
  ruins: InstanceSet;
  churches: InstanceSet;
  ruinedChurches: InstanceSet;
  /** Barns, stables and sheds: plain walls without windows. Their roofs are in `roofs`. */
  barns: InstanceSet;
  /** Low garden hedges: unit bushes scaled to each stretch. */
  hedges: InstanceSet;
  /** Fruit trees in gardens and orchards. */
  gardenTrees: InstanceSet;
  /** Lanes, town streets and squares: flat unit quads laid on the ground, a few metres each. */
  lanes: InstanceSet;
  /** Gardens, orchard meadows and grass plots: flat unit quads laid on the ground, one a plot. */
  plots: InstanceSet;
}

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function hashXY(x: number, z: number, k = 0): number {
  let h = Math.imul(Math.floor(x) | 0, 0x27d4eb2d) ^ Math.imul(Math.floor(z) | 0, 0x165667b1) ^ Math.imul(k, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

/** A building: a wall box `w` across (local x) and `d` along the ridge (local z), turned `rot` about the vertical. */
export interface Building {
  x: number;
  z: number;
  y: number;
  rot: number;
  w: number;
  d: number;
  h: number;
  roofH: number;
  wall: Color;
  roof: Color;
  /** These lighten or darken the colours, so that neighbours differ. */
  wallShade: number;
  roofShade: number;
  ruined: boolean;
  /** A barn, stable or shed: plain walls. */
  plain: boolean;
  /** For a house on a street: the unit direction from the house to the street it fronts, and which street. */
  front?: Pt;
  street?: number;
}

export interface Church {
  x: number;
  y: number;
  z: number;
  rot: number;
  /** Scale. */
  s: number;
  ruined: boolean;
  /** The town it belongs to. */
  town: string;
}

/** A street, lane or track: a polyline of the given width. Roads of the network are drawn by RoadRibbons; the rest here. */
export interface Street {
  pts: Pt[];
  width: number;
  /** Part of `roadNetwork`, drawn elsewhere. */
  network: boolean;
  /** Cobbled (town streets and squares) or earth (lanes and tracks). */
  paved: boolean;
}

/** Something small in a garden: a stretch of hedge or a fruit tree. */
interface GardenItem {
  x: number;
  z: number;
  rot: number;
  /** Hedge: length along local z, height, thickness. Tree: scale in `len`. */
  len: number;
  h: number;
  t: number;
  shade: number;
}

export interface TownPlan {
  houses: Building[];
  churches: Church[];
  streets: Street[];
  /** Paved squares: centre, size along the two axes, turn. */
  squares: { x: number; z: number; w: number; d: number; rot: number }[];
  hedges: GardenItem[];
  trees: GardenItem[];
  /** The old towns' blocks, for checking. */
  blocks: TownBlock[];
  /** Ground cover in and around the place. */
  plots: Plot[];
  /** The places laid out in the tile: centre and radius. */
  places: { x: number; z: number; r: number }[];
}

export type PlotKind = 'garden' | 'orchard' | 'grass' | 'path';

/** A garden, orchard meadow or grass plot: centre, size along local x and z, turn. */
export interface Plot {
  x: number;
  z: number;
  rot: number;
  w: number;
  d: number;
  kind: PlotKind;
  shade: number;
}

// Weathered brick of Artois and Flanders, limewashed and cob walls of Picardy, grey stone. Roofs are mostly
// dull orange-red pantiles and dark slate, in a narrow range: a roofscape, not a patchwork.
const BRICK = ['#7c5243', '#845a47', '#76503f', '#80584a', '#8a604c'].map((c) => new Color(c));
const WASH = ['#b3ab9c', '#a9a08e', '#bab3a3', '#a3927a', '#9a948a'].map((c) => new Color(c));
const TILES = ['#8d5439', '#864e35', '#93603f', '#7f4d38', '#8a5a3e'].map((c) => new Color(c));
const SLATE = ['#4a4a4d', '#525153', '#454547'].map((c) => new Color(c));
/** The town hall: dressed stone. */
const HALL_WALL = new Color('#948b7a');
const THATCH = ['#6d604a', '#615641', '#72644b'].map((c) => new Color(c));
const BARN_WALLS = ['#8a7a5c', '#7d4a39', '#9a8d72', '#86523f'].map((c) => new Color(c));
const RUIN = new Color('#5f5850');
const LANE_EARTH = [new Color('#8f8570'), new Color('#897f6a'), new Color('#948a74')];
const LANE_COBBLE = [new Color('#7b7364'), new Color('#766e60'), new Color('#7f7768')];
/**
 * Lanes and streets are lit quads, which come out lighter than the terrain's own shading: darkened
 * by this, so that they sit in the town's ground rather than stand out on it.
 */
const LANE_SHADE = 0.7;
/** The road ribbons' own colour (roadRibbons.ts), which the network's roads turn back into by a place's edge. */
const RIBBON = new Color(0x8f8672);
/** 0 inside the middle of the nearest place, rising to 1 by its edge. */
function outward(plan: TownPlan, x: number, z: number): number {
  let t = 1;
  for (const p of plan.places) t = Math.min(t, Math.max(0, (Math.hypot(x - p.x, z - p.z) / p.r - 0.35) / 0.6));
  return t;
}
/** The town's bare ground, lit as a quad: for the verges of the network's roads through a place. */
const LANE_GROUND = new Color('#7a7262');

/** Garden hedge and fruit-tree tones by season. */
const HEDGE_TONE: Record<string, string[]> = {
  spring: ['#4d6e38', '#58783e', '#466634'],
  summer: ['#426136', '#4a6a3a', '#3c5831'],
  autumn: ['#5e5a34', '#6a6038', '#565834'],
  winter: ['#5a5444', '#625a48', '#524d40'],
};
const FRUIT_TONE: Record<string, string[]> = {
  spring: ['#7c9a52', '#8aa25a', '#c9c4b0'],
  summer: ['#46652f', '#507036', '#3e5a2b'],
  autumn: ['#6e6a3a', '#7d6538', '#5e6634'],
  // Bare, as every other tree in winter.
  winter: SEASON_LEAF.winter,
};
/**
 * Plot tones by season, to come out near the terrain's own pasture and soil in the same light, never
 * brighter. Lit quads take on more green and blue than the terrain's shading, so these are warmer than
 * the pasture's own colour, and darkened by the plot's shade (about 0.56–0.69). Chosen by comparing pixels.
 */
const PLOT_TONE: Record<string, Record<PlotKind, string[]>> = {
  spring: {
    garden: ['#7d7846', '#80704c', '#797a44'],
    orchard: ['#878f4d', '#818a49'],
    grass: ['#858c4e', '#8d9353'],
    path: ['#9b7b64'],
  },
  summer: {
    garden: ['#7b7345', '#7f6e4c', '#777242'],
    orchard: ['#808546', '#798043'],
    grass: ['#84874a', '#7c8246'],
    path: ['#a07f67'],
  },
  autumn: {
    garden: ['#816a47', '#7d7046', '#7d6947'],
    orchard: ['#85824a', '#7f7c47'],
    grass: ['#89854d', '#818049'],
    path: ['#987963'],
  },
  winter: {
    garden: ['#775842', '#725441', '#795d4a'],
    orchard: ['#807850', '#78714c'],
    grass: ['#827a53', '#7b734e'],
    path: ['#907669'],
  },
};

/** Probability a building here lies in ruins: shelled within artillery range of the line, or fought over before. */
function ruinChance(front: FrontDay, x: number, z: number): number {
  const cr = front.craterIntensity(x, z);
  const d = Math.abs(front.signedDistance(x, z));
  const shelled = (1 - Math.min(1, Math.max(0, (d - 1500) / 7500))) ** 1.5 * 0.85;
  return Math.min(0.97, Math.max(cr * 1.4 - 0.15, shelled));
}

// --- footprints ---------------------------------------------------------------------------------

/** An oriented rectangle: centre, unit axes (local x, local z) and half sizes. */
export interface Box {
  x: number;
  z: number;
  ux: number;
  uz: number;
  vx: number;
  vz: number;
  hu: number;
  hv: number;
}

export function boxOf(x: number, z: number, rot: number, w: number, d: number): Box {
  // Local x turns to (cos, −sin), local z to (sin, cos).
  return { x, z, ux: Math.cos(rot), uz: -Math.sin(rot), vx: Math.sin(rot), vz: Math.cos(rot), hu: w / 2, hv: d / 2 };
}

/** Whether two rectangles overlap, with `gap` metres of clearance (separating axes). */
export function boxesOverlap(a: Box, b: Box, gap = 0): boolean {
  const dx = b.x - a.x,
    dz = b.z - a.z;
  for (const [ax, az] of [
    [a.ux, a.uz],
    [a.vx, a.vz],
    [b.ux, b.uz],
    [b.vx, b.vz],
  ]) {
    const ra = a.hu * Math.abs(a.ux * ax + a.uz * az) + a.hv * Math.abs(a.vx * ax + a.vz * az);
    const rb = b.hu * Math.abs(b.ux * ax + b.uz * az) + b.hv * Math.abs(b.vx * ax + b.vz * az);
    if (Math.abs(dx * ax + dz * az) >= ra + rb + gap) return false;
  }
  return true;
}

/** Distance from the segment a–b to the rectangle (0 if they touch). */
export function segmentBoxDistance(b: Box, ax: number, az: number, bx: number, bz: number): number {
  // Into the box's frame.
  const pu = (ax - b.x) * b.ux + (az - b.z) * b.uz,
    pv = (ax - b.x) * b.vx + (az - b.z) * b.vz;
  const qu = (bx - b.x) * b.ux + (bz - b.z) * b.uz,
    qv = (bx - b.x) * b.vx + (bz - b.z) * b.vz;
  // Does the segment cross the box? (Liang–Barsky)
  let t0 = 0,
    t1 = 1;
  const du = qu - pu,
    dv = qv - pv;
  let inside = true;
  for (const [p, q] of [
    [-du, pu + b.hu],
    [du, b.hu - pu],
    [-dv, pv + b.hv],
    [dv, b.hv - pv],
  ]) {
    if (p === 0) {
      if (q < 0) inside = false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  if (inside && t0 <= t1) return 0;
  const ptBox = (u: number, v: number) => Math.hypot(Math.max(0, Math.abs(u) - b.hu), Math.max(0, Math.abs(v) - b.hv));
  const ptSeg = (u: number, v: number) => {
    const l2 = du * du + dv * dv || 1;
    const t = Math.min(1, Math.max(0, ((u - pu) * du + (v - pv) * dv) / l2));
    return Math.hypot(u - (pu + du * t), v - (pv + dv * t));
  };
  return Math.min(ptBox(pu, pv), ptBox(qu, qv), ptSeg(-b.hu, -b.hv), ptSeg(b.hu, -b.hv), ptSeg(-b.hu, b.hv), ptSeg(b.hu, b.hv));
}

const GRID = 40;

/**
 * Where nothing of a place may stand on `date`: for each aerodrome active then, its landing ground and camp (the
 * 560 m mown field and the hangars beside it, aerodromes.ts), and the ground beyond each end of the strip that
 * aircraft take off and land over. Rectangles as `boxOf` makes them.
 */
export function airfieldKeepOut(date: string): Box[] {
  return aerodromesActiveOn(date).flatMap((a) => {
    // aerodromes.ts turns its local frame by −heading about y: local x across the field, z along the strip.
    const rot = -(a.runwayHeadingDeg * Math.PI) / 180;
    const field = a.runwayLength + 120;
    return [boxOf(a.x, a.z, rot, 620, field + 100), boxOf(a.x, a.z, rot, 300, field + 900)];
  });
}

/** What is already placed in a tile: building footprints and street segments, found by a 40 m grid. */
class Ground {
  private readonly boxes = new Map<number, Box[]>();
  private readonly segs = new Map<number, { ax: number; az: number; bx: number; bz: number; hw: number }[]>();

  private static key(i: number, j: number): number {
    return (i + 30000) * 65536 + (j + 30000);
  }

  private cells(x0: number, z0: number, x1: number, z1: number, f: (k: number) => void): void {
    for (let i = Math.floor(x0 / GRID); i <= Math.floor(x1 / GRID); i++)
      for (let j = Math.floor(z0 / GRID); j <= Math.floor(z1 / GRID); j++) f(Ground.key(i, j));
  }

  private static reach(b: Box): number {
    return Math.hypot(b.hu, b.hv);
  }

  addBox(b: Box): void {
    const r = Ground.reach(b);
    this.cells(b.x - r, b.z - r, b.x + r, b.z + r, (k) => {
      let a = this.boxes.get(k);
      if (!a) this.boxes.set(k, (a = []));
      a.push(b);
    });
  }

  addStreet(s: Street): void {
    for (let i = 0; i < s.pts.length - 1; i++) {
      const a = s.pts[i],
        b = s.pts[i + 1];
      const seg = { ax: a.x, az: a.z, bx: b.x, bz: b.z, hw: s.width / 2 };
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const n = Math.max(1, Math.ceil(len / (GRID / 2)));
      const seen = new Set<number>();
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const x = a.x + (b.x - a.x) * t,
          z = a.z + (b.z - a.z) * t;
        this.cells(x - seg.hw - 1, z - seg.hw - 1, x + seg.hw + 1, z + seg.hw + 1, (c) => {
          if (seen.has(c)) return;
          seen.add(c);
          let arr = this.segs.get(c);
          if (!arr) this.segs.set(c, (arr = []));
          arr.push(seg);
        });
      }
    }
  }

  /** The direction (unit x, z) of the street segment nearest a point within about one grid cell, or null. */
  streetNear(x: number, z: number): Pt | null {
    let best = Infinity;
    let dir: Pt | null = null;
    this.cells(x - GRID, z - GRID, x + GRID, z + GRID, (k) => {
      for (const s of this.segs.get(k) ?? []) {
        const dx = s.bx - s.ax,
          dz = s.bz - s.az;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
        const d = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
        if (d < best) {
          best = d;
          const l = Math.sqrt(l2);
          dir = { x: dx / l, z: dz / l };
        }
      }
    });
    return dir;
  }

  /** Whether a rectangle is clear of every placed footprint (by `gap`) and every street (by `streetGap` beyond its edge). */
  clear(b: Box, gap: number, streetGap: number): boolean {
    const r = Ground.reach(b) + Math.max(gap, streetGap) + 1;
    let ok = true;
    const seenB = new Set<Box>();
    this.cells(b.x - r, b.z - r, b.x + r, b.z + r, (k) => {
      if (!ok) return;
      for (const o of this.boxes.get(k) ?? []) {
        if (seenB.has(o)) continue;
        seenB.add(o);
        if (boxesOverlap(b, o, gap)) {
          ok = false;
          return;
        }
      }
      for (const s of this.segs.get(k) ?? []) {
        if (segmentBoxDistance(b, s.ax, s.az, s.bx, s.bz) < s.hw + streetGap) {
          ok = false;
          return;
        }
      }
    });
    return ok;
  }
}

/**
 * Whether a rectangle lies clear of rivers and the sea, with `margin` metres to spare at its corners as well as
 * its centre (a long garden strip or hedge checked only at its centre could end in the river).
 */
function dryBox(x: number, z: number, rot: number, w: number, d: number, margin: number): boolean {
  // Far enough from the sea and every river at the centre, the corners are too (no river is over 80 m wide).
  const reach = Math.hypot(w, d) / 2;
  const cd = coastDistance(x, z);
  if (cd < margin + 40) return false;
  const rq = riverQuery(x, z, 250);
  if (rq.river && rq.distance < rq.river.width * 0.5 + margin) return false;
  if (cd >= margin + 40 + reach && (rq.river ? rq.distance - reach >= 40 + margin : reach + margin + 40 < 250)) return true;
  const ux = Math.cos(rot) * w * 0.5,
    uz = -Math.sin(rot) * w * 0.5,
    vx = Math.sin(rot) * d * 0.5,
    vz = Math.cos(rot) * d * 0.5;
  for (const [a, c] of CORNERS) if (!dry(x + ux * a + vx * c, z + uz * a + vz * c, margin)) return false;
  return true;
}
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;

/** Whether a rectangle reaches into a wood, where trees would stand in it (they start at about 0.44, treeCells.ts). */
function inWood(x: number, z: number, rot: number, w: number, d: number): boolean {
  if (forestDensityAt(x, z) > 0.3) return true;
  const ux = Math.cos(rot) * w * 0.5,
    uz = -Math.sin(rot) * w * 0.5,
    vx = Math.sin(rot) * d * 0.5,
    vz = Math.cos(rot) * d * 0.5;
  return CORNERS.some(([a, c]) => forestDensityAt(x + ux * a + vx * c, z + uz * a + vz * c) > 0.3);
}

/**
 * A coast distance to pass to `terrainHeightAt` for every point within `reach` of (x, z): the height uses it only
 * within 1.5 km of the shore, so farther inland one look serves them all, with the same heights. Undefined (each
 * point looks for itself) near the shore.
 */
function inlandCoast(x: number, z: number, reach: number): number | undefined {
  const cd = coastDistance(x, z);
  return cd > 1500 + reach ? cd : undefined;
}

/** Clear of rivers and the sea, with `margin` metres to spare. */
function dry(x: number, z: number, margin: number): boolean {
  if (coastDistance(x, z) < margin + 40) return false;
  const rq = riverQuery(x, z, 250);
  return !(rq.river && rq.distance < rq.river.width * 0.5 + margin);
}

// --- streets --------------------------------------------------------------------------------------

/** The polyline cut to the points within `r` of (x, z), resampled every `step` metres; null if nothing is in range. */
function clipToDisk(pts: Pt[], x: number, z: number, r: number, step: number): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i],
      b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    // Skip segments that come nowhere near.
    const l2 = len * len || 1;
    const t = Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / l2));
    if (Math.hypot(a.x + (b.x - a.x) * t - x, a.z + (b.z - a.z) * t - z) > r) {
      if (cur.length > 1) out.push(cur);
      cur = [];
      continue;
    }
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
      if (Math.hypot(p.x - x, p.z - z) <= r) {
        const last = cur[cur.length - 1];
        if (!last || last.x !== p.x || last.z !== p.z) cur.push(p);
      } else if (cur.length) {
        if (cur.length > 1) out.push(cur);
        cur = [];
      }
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** A gently bending lane from (x, z) along `ang` for `len` metres. */
function bentLane(x: number, z: number, ang: number, len: number, r: () => number, bend = 0.35): Pt[] {
  const pts: Pt[] = [{ x, z }];
  const n = Math.max(2, Math.round(len / 25));
  let a = ang;
  let px = x,
    pz = z;
  const turn = (r() - 0.5) * bend;
  for (let i = 1; i <= n; i++) {
    a += (turn + (r() - 0.5) * 0.12) / n;
    px += Math.cos(a) * (len / n);
    pz += Math.sin(a) * (len / n);
    pts.push({ x: px, z: pz });
  }
  return pts;
}

/** Walk along a polyline: every point at arc length s, with the unit direction there. */
function walker(pts: Pt[]): { len: number; at: (s: number) => { x: number; z: number; dx: number; dz: number } } {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const len = cum[cum.length - 1];
  return {
    len,
    at(s: number) {
      let i = 1;
      while (i < pts.length - 1 && cum[i] < s) i++;
      const a = pts[i - 1],
        b = pts[i];
      const l = cum[i] - cum[i - 1] || 1;
      const t = Math.min(1, Math.max(0, (s - cum[i - 1]) / l));
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: (b.x - a.x) / l, dz: (b.z - a.z) / l };
    },
  };
}

// --- the plan ---------------------------------------------------------------------------------------

interface Ctx {
  front: FrontDay;
  ground: Ground;
  plan: TownPlan;
  density: number;
  /** 0 in the south (Picardy, whitewash and thatch) to 1 in Flanders (brick). */
  north: number;
  /** Streets already lined with houses. */
  lined: Set<number>;
  /** The aerodromes' keep-out near the tile (`airfieldKeepOut`). */
  airfields: Box[];
}

/** Whether a point lies on an aerodrome's keep-out. */
function onAirfield(c: Ctx, x: number, z: number, margin = 0): boolean {
  for (const b of c.airfields) {
    const dx = x - b.x,
      dz = z - b.z;
    if (Math.abs(dx * b.ux + dz * b.uz) < b.hu + margin && Math.abs(dx * b.vx + dz * b.vz) < b.hv + margin) return true;
  }
  return false;
}

function pick<T>(a: readonly T[], r: () => number): T {
  return a[Math.floor(r() * a.length) % a.length];
}

interface RowStyle {
  /** Frontage along the street, m. */
  frontage: [number, number];
  depth: [number, number];
  height: [number, number];
  /** Setback behind the street's edge, m. */
  setback: [number, number];
  /** Gap to the next house, m, at the centre and at the edge of the place. */
  gapIn: number;
  gapOut: number;
  /** Chance a house turns its gable to the street. */
  gable: number;
  town: boolean;
  gardens: boolean;
}

const VILLAGE: RowStyle = {
  frontage: [7, 12],
  depth: [6, 8.5],
  height: [4.2, 6.5],
  setback: [1.2, 4],
  gapIn: 0.6,
  gapOut: 26,
  gable: 0.15,
  town: false,
  gardens: true,
};
const TOWN_ROW: RowStyle = {
  frontage: [7, 11],
  depth: [12, 16],
  height: [7, 11],
  setback: [0.3, 0.8],
  gapIn: 0.15,
  gapOut: 1.5,
  gable: 0.2,
  town: true,
  gardens: false,
};
const FAUBOURG: RowStyle = {
  frontage: [6, 9.5],
  depth: [8, 10],
  height: [5.5, 8.5],
  setback: [0.5, 2.5],
  gapIn: 0.3,
  gapOut: 14,
  gable: 0.15,
  town: true,
  gardens: true,
};

function houseColours(c: Ctx, r: () => number, style: RowStyle): Pick<Building, 'wall' | 'roof'> {
  const brick = style.town || r() < 0.35 + 0.55 * c.north;
  const wall = brick ? pick(BRICK, r) : pick(WASH, r);
  let roof: Color;
  if (style.town && r() < 0.35) roof = pick(SLATE, r);
  else if (!style.town && c.north < 0.5 && r() < 0.28) roof = pick(THATCH, r);
  else roof = pick(TILES, r);
  return { wall, roof };
}

/** Place a building if the ground is free; returns it, or null. */
function place(c: Ctx, b: Omit<Building, 'y' | 'ruined'>, r: () => number, gap: number, streetGap: number): Building | null {
  const box = boxOf(b.x, b.z, b.rot, b.w, b.d);
  if (!dry(b.x, b.z, Math.hypot(b.w, b.d) / 2 + 3)) return null;
  if (!c.ground.clear(box, gap, streetGap) || inWood(b.x, b.z, b.rot, b.w, b.d)) return null;
  // Sunk to its lowest corner, so that no side stands off a slope; none where the ground drops more than 2.5 m across it.
  const cd = inlandCoast(b.x, b.z, Math.hypot(b.w, b.d) / 2);
  let lo = terrainHeightAt(b.x, b.z, cd),
    hi = lo;
  for (const [a, k] of CORNERS) {
    const g = terrainHeightAt(b.x + box.ux * a * box.hu + box.vx * k * box.hv, b.z + box.uz * a * box.hu + box.vz * k * box.hv, cd);
    lo = Math.min(lo, g);
    hi = Math.max(hi, g);
  }
  if (hi - lo > 2.5) return null;
  c.ground.addBox(box);
  const full: Building = { ...b, y: lo, ruined: r() < ruinChance(c.front, b.x, b.z) };
  c.plan.houses.push(full);
  return full;
}

/**
 * Houses along one side of a street from arc length s0 to s1, fronting it. `far` gives how far out
 * in the place a point lies (0 at the centre, 1 at its edge), for the gaps and how many stand.
 */
function lineSide(
  c: Ctx,
  streetIdx: number,
  side: number,
  s0: number,
  s1: number,
  style: RowStyle,
  far: (x: number, z: number) => number,
  r: () => number,
): void {
  const st = c.plan.streets[streetIdx];
  const w = walker(st.pts);
  s1 = Math.min(s1, w.len);
  let s = s0;
  while (s < s1) {
    const p = w.at(s);
    const f = far(p.x, p.z);
    if (f > 1.08) {
      s += 6;
      continue;
    }
    const gableOn = r() < style.gable;
    let frontage = style.frontage[0] + r() * (style.frontage[1] - style.frontage[0]);
    let depth = style.depth[0] + r() * (style.depth[1] - style.depth[0]);
    if (gableOn) [frontage, depth] = [Math.max(5, frontage * 0.75), depth * 1.25];
    const keep = Math.min(1, 1.15 - Math.pow(Math.max(0, f), 2.2)) * c.density;
    const gap = style.gapIn + (style.gapOut - style.gapIn) * Math.pow(Math.min(1, f), 1.6) * (0.4 + r() * 1.2);
    const mid = w.at(Math.min(s + frontage / 2, w.len));
    if (r() < keep && s + frontage <= s1) {
      const setback = style.setback[0] + r() * (style.setback[1] - style.setback[0]);
      const off = st.width / 2 + setback + depth / 2;
      // Normal to the left of the direction of travel is (−dz, dx); `side` picks the side.
      const nx = -mid.dz * side,
        nz = mid.dx * side;
      const x = mid.x + nx * off,
        z = mid.z + nz * off;
      const along = Math.atan2(mid.dx, mid.dz);
      const h = style.height[0] + r() * (style.height[1] - style.height[0]);
      const col = houseColours(c, r, style);
      const b = place(
        c,
        {
          x,
          z,
          rot: gableOn ? along + Math.PI / 2 : along,
          w: gableOn ? frontage : depth,
          d: gableOn ? depth : frontage,
          h: h * (f < 0.35 ? 1.1 : 1),
          roofH: (gableOn ? 0.55 : 0.5) * depth * (0.55 + r() * 0.25),
          ...col,
          wallShade: 0.88 + r() * 0.2,
          roofShade: 0.85 + r() * 0.25,
          plain: false,
          front: { x: -nx, z: -nz },
          street: streetIdx,
        },
        r,
        style.town ? 0.05 : 0.4,
        setback - 0.2,
      );
      if (b && style.gardens && f > 0.2) garden(c, b, nx, nz, frontage + gap, r);
      s += frontage + (b ? gap : 2);
    } else s += frontage + gap;
  }
}

/** A garden behind a house: a hedge along the back, sometimes the sides, and a few fruit trees. */
function garden(c: Ctx, b: Building, nx: number, nz: number, width: number, r: () => number): void {
  if (r() > 0.8 * c.density) return;
  const depthB = Math.min(b.w, b.d) / 2;
  const back = depthB + 10 + r() * 18;
  const ax = -nz,
    az = nx; // along the street
  const bx = b.x + nx * back,
    bz = b.z + nz * back;
  const h = 1.0 + r() * 0.7;
  const rot = Math.atan2(ax, az);
  c.plan.hedges.push({ x: bx, z: bz, rot, len: width * (0.8 + r() * 0.2), h, t: 1.1 + r() * 0.6, shade: 0.85 + r() * 0.3 });
  if (r() < 0.5) {
    const sd = r() < 0.5 ? -1 : 1;
    const mid = (depthB + back) / 2 + 1;
    c.plan.hedges.push({
      x: b.x + nx * mid + ax * sd * width * 0.5,
      z: b.z + nz * mid + az * sd * width * 0.5,
      rot: Math.atan2(nx, nz),
      len: back - depthB - 2,
      h: h * 0.9,
      t: 1,
      shade: 0.85 + r() * 0.3,
    });
  }
  const trees = Math.floor(r() * (r() < 0.2 ? 4 : 2.4));
  for (let k = 0; k < trees; k++) {
    const u = (r() - 0.5) * width * 0.8;
    const v = depthB + 5 + r() * (back - depthB - 7);
    c.plan.trees.push({
      x: b.x + nx * v + ax * u,
      z: b.z + nz * v + az * u,
      rot: r() * 6.28,
      len: 0.55 + r() * 0.35,
      h: 0,
      t: 0,
      shade: 0.85 + r() * 0.3,
    });
  }
}

function addStreet(c: Ctx, s: Street): number {
  c.plan.streets.push(s);
  c.ground.addStreet(s);
  return c.plan.streets.length - 1;
}

/** A courtyard farm at (x, z) facing `rot` (its gate along local −z): a barn at the front, the house at the back, stables at the sides. */
function farmstead(c: Ctx, x: number, z: number, rot: number, r: () => number, front?: { pt: Pt; street: number }): boolean {
  const C = 20 + r() * 12;
  const cs = Math.cos(rot),
    sn = Math.sin(rot);
  // Local (u across, v toward the back) to world: u along local x, v along local z.
  const at = (u: number, v: number) => ({ x: x + u * cs + v * sn, z: z - u * sn + v * cs });
  const l = r() < 0.3; // L-shaped: house and one wing, barn apart.
  const brick = r() < 0.35 + 0.55 * c.north;
  const wall = brick ? pick(BRICK, r) : pick(WASH, r);
  const thatch = c.north < 0.5 && r() < 0.3;
  const roofOf = () => (thatch ? pick(THATCH, r) : pick(TILES, r));
  const parts: { u: number; v: number; along: boolean; len: number; dep: number; h: number; plain: boolean }[] = [];
  const bd = 9 + r() * 3;
  parts.push({ u: 0, v: C / 2 + 3.5, along: true, len: C * 0.85, dep: 7 + r(), h: 4.8 + r() * 1.2, plain: false }); // house at the back
  if (!l) {
    parts.push({ u: 0, v: -C / 2 - bd / 2, along: true, len: C + 8, dep: bd, h: 6 + r() * 1.5, plain: true }); // barn along the front
    parts.push({ u: -C / 2 - 3.5, v: 0, along: false, len: C * (0.6 + r() * 0.3), dep: 6.5, h: 3.8 + r(), plain: true });
    if (r() < 0.7) parts.push({ u: C / 2 + 3.5, v: 0, along: false, len: C * (0.5 + r() * 0.4), dep: 6.5, h: 3.8 + r(), plain: true });
  } else {
    parts.push({ u: -C * 0.425 - 3.2, v: C * 0.05, along: false, len: C * 0.9, dep: 6.4, h: 4.2, plain: true }); // wing
    parts.push({ u: C / 2 + bd / 2 + 4, v: -C * 0.1, along: false, len: C + 4, dep: bd, h: 6 + r() * 1.5, plain: true }); // barn apart
  }
  // Every part must fit before any is placed.
  const boxes = parts.map((p) => {
    const q = at(p.u, p.v);
    const prot = p.along ? rot + Math.PI / 2 : rot;
    return { q, prot, w: p.dep, d: p.len, p };
  });
  for (const b of boxes) {
    if (!c.ground.clear(boxOf(b.q.x, b.q.z, b.prot, b.w, b.d), 0.5, 2)) return false;
    if (!dry(b.q.x, b.q.z, b.d / 2 + 5)) return false;
  }
  for (const b of boxes) {
    const built = place(
      c,
      {
        x: b.q.x,
        z: b.q.z,
        rot: b.prot,
        w: b.w,
        d: b.d,
        h: b.p.h,
        roofH: b.w * (b.p.plain ? 0.55 : 0.5) * (0.8 + r() * 0.3),
        wall: b.p.plain ? pick(BARN_WALLS, r) : wall,
        roof: roofOf(),
        wallShade: 0.88 + r() * 0.2,
        roofShade: 0.85 + r() * 0.25,
        plain: b.p.plain,
      },
      r,
      0.3,
      1.5,
    );
    if (built && front && b === boxes[1] && !l) {
      built.front = unit(front.pt.x - built.x, front.pt.z - built.z, built.rot);
      built.street = front.street;
    }
  }
  // An orchard behind the house.
  if (r() < 0.6 * c.density) {
    const rows = 2 + Math.floor(r() * 3);
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < 4; j++) {
        if (r() < 0.2) continue;
        const q = at((j - 1.5) * 8 + (r() - 0.5) * 2, C / 2 + 14 + i * 8 + (r() - 0.5) * 2);
        c.plan.trees.push({ x: q.x, z: q.z, rot: r() * 6.28, len: 0.6 + r() * 0.35, h: 0, t: 0, shade: 0.85 + r() * 0.3 });
      }
    const hq = at(0, C / 2 + 16 + rows * 8);
    c.plan.hedges.push({ x: hq.x, z: hq.z, rot: rot + Math.PI / 2, len: 36, h: 1.3 + r() * 0.5, t: 1.4, shade: 0.85 + r() * 0.3 });
  }
  return true;
}

/** The direction, snapped to the building's nearer axis, from a building toward a point. */
function unit(dx: number, dz: number, rot: number): Pt {
  const ux = Math.cos(rot),
    uz = -Math.sin(rot),
    vx = Math.sin(rot),
    vz = Math.cos(rot);
  const a = dx * ux + dz * uz,
    b = dx * vx + dz * vz;
  return Math.abs(a) > Math.abs(b) ? { x: ux * Math.sign(a), z: uz * Math.sign(a) } : { x: vx * Math.sign(b), z: vz * Math.sign(b) };
}

/** The middle of the widest gap between the directions `angles`, radians. */
function widestGap(angles: number[]): number {
  const sorted = [...angles].sort((a, b) => a - b);
  let gap = 0,
    best = -1;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i],
      b = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + Math.PI * 2;
    if (b - a > best) {
      best = b - a;
      gap = (a + b) / 2;
    }
  }
  return gap;
}

/** The roads through the place become its streets; with fewer than three ways out, lanes go into the largest gaps. */
function townArms(town: TownWorld, c: Ctx, r: () => number): { arms: number[]; angles: number[] } {
  const R = town.radius;
  const village = town.size === 'village';
  const arms: number[] = [];
  const angles: number[] = [];
  for (const road of roadNetwork()) {
    if (road.from !== town.name && road.to !== town.name) {
      for (const part of clipToDisk(road.points, town.x, town.z, R * 1.1, 10))
        addStreet(c, { pts: part, width: road.width, network: true, paved: false });
      continue;
    }
    const pts = road.from === town.name ? road.points : [...road.points].reverse();
    const part = clipToDisk(pts, town.x, town.z, R * 1.15, 10)[0];
    if (!part) continue;
    arms.push(addStreet(c, { pts: part, width: road.width, network: true, paved: false }));
    angles.push(Math.atan2(part[part.length - 1].z - part[0].z, part[part.length - 1].x - part[0].x));
  }
  while (angles.length < 3) {
    const gapAng = (angles.length ? widestGap(angles) : r() * Math.PI * 2) + (r() - 0.5) * 0.4;
    const lane = bentLane(town.x, town.z, gapAng, R * (0.7 + r() * 0.35), r);
    // A lane ends where an aerodrome or a wood begins.
    const cut = lane.findIndex((q) => onAirfield(c, q.x, q.z) || forestDensityAt(q.x, q.z) > 0.3);
    const pts = cut < 0 ? lane : lane.slice(0, cut);
    if (pts.length >= 2) arms.push(addStreet(c, { pts, width: village ? 4.5 : 7, network: false, paved: !village }));
    angles.push(gapAng);
  }
  return { arms, angles };
}

/**
 * The church, facing east–west in the widest gap between the streets, as near the square as it fits; on the square if
 * nothing else does, and nowhere if the square is on an aerodrome in use.
 */
function placeChurch(town: TownWorld, c: Ctx, angles: number[], rs: number, sqW: number, r: () => number): void {
  const cs = town.size === 'village' ? 0.9 : town.size === 'city' ? 1.8 : 1.25;
  const gapAng = widestGap(angles);
  const rot = -Math.PI / 2 + (r() - 0.5) * 0.3;
  const ruined = ruinChance(c.front, town.x, town.z) > 0.55;
  for (let d = rs + 12 * cs; d < town.radius * 0.8; d += 4)
    for (const da of [0, 0.25, -0.25, 0.5, -0.5]) {
      const x = town.x + Math.cos(gapAng + da) * d,
        z = town.z + Math.sin(gapAng + da) * d;
      // The nave, tower and spire: 11 × 34 m at scale 1, centred 3 m toward the tower.
      const box = boxOf(x + Math.sin(rot) * 3 * cs, z + Math.cos(rot) * 3 * cs, rot, 12 * cs, 36 * cs);
      if (!c.ground.clear(box, 2, 2) || !dry(x, z, 20 * cs) || inWood(x, z, rot, 12 * cs, 36 * cs)) continue;
      c.ground.addBox(box);
      c.plan.churches.push({ x, z, y: terrainHeightAt(x, z), rot, s: cs, ruined, town: town.name });
      return;
    }
  if (onAirfield(c, town.x, town.z)) return;
  const s = Math.min(cs, (sqW * 0.9) / 36);
  c.plan.churches.push({ x: town.x, z: town.z, y: terrainHeightAt(town.x, town.z), rot, s, ruined, town: town.name });
}

/** Houses around the square, facing it. */
function squareSides(town: TownWorld, c: Ctx, sq: TownPlan['squares'][number], r: () => number): void {
  const ux = Math.cos(sq.rot),
    uz = -Math.sin(sq.rot),
    vx = Math.sin(sq.rot),
    vz = Math.cos(sq.rot);
  const corner = (u: number, v: number) => ({ x: sq.x + ux * u + vx * v, z: sq.z + uz * u + vz * v });
  const hw = sq.w / 2,
    hd = sq.d / 2;
  const ring = [corner(-hw, -hd), corner(hw, -hd), corner(hw, hd), corner(-hw, hd)];
  const style = town.size === 'village' ? { ...VILLAGE, gapOut: 0.6, setback: [0.3, 1] as [number, number] } : TOWN_ROW;
  for (let k = 0; k < 4; k++) {
    const a = ring[k],
      b = ring[(k + 1) % 4];
    const i = addStreet(c, { pts: [a, b], width: 0, network: false, paved: true });
    // The outside of the square is on the side away from its centre.
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const side = -dz * (sq.x - a.x) + dx * (sq.z - a.z) > 0 ? -1 : 1;
    lineSide(c, i, side, 2, Infinity, style, () => 0, r);
  }
}

/** Side lanes branching off the streets; their ground is kept before any house is placed. */
function sideLanes(town: TownWorld, c: Ctx, arms: number[], r: () => number): void {
  const village = town.size === 'village';
  const lanes = village ? 2 + Math.floor(r() * 3) : town.size === 'city' ? 10 : 6;
  for (let k = 0; k < lanes; k++) {
    const arm = c.plan.streets[arms[Math.floor(r() * arms.length)]];
    const w = walker(arm.pts);
    const p = w.at(w.len * (0.25 + r() * 0.45));
    // In a town the old town's blocks have their own streets: lanes branch off beyond them.
    if (!village && Math.hypot(p.x - town.x, p.z - town.z) < town.radius * 0.5) continue;
    const ang = Math.atan2(p.dz, p.dx) + (r() < 0.5 ? -1 : 1) * (Math.PI / 2 + (r() - 0.5) * 0.6);
    const o = arm.width / 2 + 0.5;
    const pts = bentLane(p.x + Math.cos(ang) * o, p.z + Math.sin(ang) * o, ang, town.radius * (0.25 + r() * 0.35), r, 0.6);
    const paved = !village && Math.hypot(p.x - town.x, p.z - town.z) < town.radius * 0.5;
    const lane: Street = { pts, width: village ? 3.5 : 6, network: false, paved };
    if (laneClear(c, lane)) addStreet(c, lane);
  }
}

/** Courtyard farms at the ends of the streets, their gates on the street. */
function edgeFarms(town: TownWorld, c: Ctx, arms: number[], r: () => number): void {
  for (const arm of arms) {
    if (r() > (town.size === 'village' ? 0.6 : 0.4)) continue;
    const st = c.plan.streets[arm];
    const w = walker(st.pts);
    for (let s = Math.min(w.len, town.radius * 0.95); s < w.len; s += 15) {
      const p = w.at(s);
      const sd = r() < 0.5 ? -1 : 1;
      const nx = -p.dz * sd,
        nz = p.dx * sd;
      const off = st.width / 2 + 24;
      // Gate toward the street: local −z points at it.
      if (farmstead(c, p.x + nx * off, p.z + nz * off, Math.atan2(nx, nz), r, { pt: { x: p.x, z: p.z }, street: arm })) break;
    }
  }
}

/**
 * A town's church, streets of houses and, unless it is a village, its blocks around the market square.
 * Returns the turn of the place's square, which its gardens follow.
 */
function placeTown(town: TownWorld, c: Ctx): number {
  const r = rng(hashXY(town.x, town.z, 5));
  const R = town.radius;
  const village = town.size === 'village';
  const far = (x: number, z: number) => Math.hypot(x - town.x, z - town.z) / (R * (0.85 + 0.3 * r()));
  const first = c.plan.streets.length;
  const { arms, angles } = townArms(town, c, r);
  const mainAng = angles[0];
  // The square, where the roads meet, with the church beside it. In a town it is the old town's middle block.
  const rs = village ? 14 + r() * 8 : town.size === 'city' ? 60 : 44;
  let sq = { x: town.x, z: town.z, w: rs * 2, d: rs * 1.6, rot: Math.atan2(Math.cos(mainAng), Math.sin(mainAng)) };
  let blocks: TownBlock[] = [];
  if (!village) {
    // The old town's streets first, so that the church and the lanes keep clear of them.
    const laid = townBlocks(town, c, mainAng);
    blocks = laid.blocks;
    sq = laid.square;
    townHall(town, c, sq, r);
  }
  if (!onAirfield(c, sq.x, sq.z)) c.plan.squares.push(sq);
  c.plan.blocks.push(...blocks);
  c.ground.addBox(boxOf(sq.x, sq.z, sq.rot, sq.w, sq.d));
  placeChurch(town, c, angles, rs, sq.w, r);
  sideLanes(town, c, arms, r);
  if (village) squareSides(town, c, sq, r);
  buildBlocks(c, blocks, r);
  // Both sides of every street, from the square out to the fields.
  const style = village ? VILLAGE : FAUBOURG;
  const n = c.plan.streets.length;
  for (let i = first; i < n; i++) {
    if (c.plan.streets[i].width === 0 || c.lined.has(i)) continue;
    for (const side of [-1, 1]) lineSide(c, i, side, 3, Infinity, style, far, r);
  }
  edgeFarms(town, c, arms, r);
  return sq.rot;
}

/** Whether a new lane's path is free of buildings. */
function laneClear(c: Ctx, s: Street): boolean {
  for (let i = 0; i < s.pts.length - 1; i++) {
    const a = s.pts[i],
      b = s.pts[i + 1];
    const mx = (a.x + b.x) / 2,
      mz = (a.z + b.z) / 2;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (!c.ground.clear(boxOf(mx, mz, Math.atan2(b.x - a.x, b.z - a.z), s.width + 1, len), 0, -Infinity)) return false;
    if (!dry(mx, mz, s.width) || forestDensityAt(mx, mz) > 0.3) return false;
  }
  return true;
}

/** One block of the old town: its corners (counter-clockwise or clockwise), the street along each side and how far out it lies. */
export interface TownBlock {
  corners: Pt[];
  /** The street each side (corner k to k + 1) fronts, as an index into `TownPlan.streets`. */
  streets: number[];
  /** 0 at the centre of the old town, 1 at its edge. */
  far: number;
}

/**
 * The old town: blocks of houses standing on all four sides around closed courtyards, between streets
 * that run both ways, bend at every crossing and vary in width. Block sizes vary from row to row, and
 * the crossings are moved a little each, so no street is straight-ruled. The block at the centre is
 * the market square. Lays out the streets and the square; `buildBlocks` puts up the houses.
 */
function townBlocks(town: TownWorld, c: Ctx, ang: number): { blocks: TownBlock[]; square: TownPlan['squares'][number] } {
  const big = town.size === 'city';
  const R = town.radius;
  const core = R * (big ? 0.5 : 0.5);
  const h = (a: number, b: number, k: number) => hashXY(a + 500, b + 500, k) / 4294967296;
  const ux = Math.cos(ang),
    uz = Math.sin(ang);
  const vx = -uz,
    vz = ux;
  const n = Math.ceil(core / 46) + 1;
  const N = 2 * n + 1;
  // Where the lines fall along u and v: line n and n + 1 bound the block at the centre.
  const line = (k: number, lo: number, hi: number) => {
    const p = new Array<number>(N);
    // The market square's block is larger than the rest; blocks are smallest by it, so that the
    // middle of the town is the densest.
    const size = (i: number) =>
      i === n ? hi * 1.5 : (lo + (hi - lo) * h(i, k, 51)) * (0.75 + 0.45 * Math.min(1, Math.abs(i - n) / (n * 0.8)));
    p[n] = -size(n) / 2;
    for (let i = n + 1; i < N; i++) p[i] = p[i - 1] + size(i - 1);
    for (let i = n - 1; i >= 0; i--) p[i] = p[i + 1] - size(i);
    return p;
  };
  const U = big ? line(1, 52, 76) : line(1, 48, 70);
  const V = big ? line(2, 42, 56) : line(2, 40, 54);
  const J = 3;
  const node: Pt[][] = [];
  for (let i = 0; i < N; i++) {
    node.push([]);
    for (let j = 0; j < N; j++) {
      // The crossings move a little each, and the whole grid bends gently.
      const du = U[i] + (h(i, j, 53) - 0.5) * 2 * J + 14 * Math.sin(V[j] / 130 + 1.3);
      const dv = V[j] + (h(i, j, 55) - 0.5) * 2 * J + 16 * Math.sin(U[i] / 150 + 0.4);
      node[i].push({ x: town.x + ux * du + vx * dv, z: town.z + uz * du + vz * dv });
    }
  }
  const centre = (i: number, j: number) => {
    const q = [node[i][j], node[i + 1][j], node[i + 1][j + 1], node[i][j + 1]];
    return { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, z: (q[0].z + q[1].z + q[2].z + q[3].z) / 4 };
  };
  const isSquare = (i: number, j: number) => i === n && j === n;
  const built = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= N - 1 || j >= N - 1) return false;
    if (isSquare(i, j)) return true;
    const p = centre(i, j);
    // A ragged edge: some blocks stand out beyond the rest, some are missing.
    return Math.hypot(p.x - town.x, p.z - town.z) < core * (0.82 + 0.36 * h(i, j, 57)) && dry(p.x, p.z, 20);
  };
  // Street widths: narrow, 5 to 8 m, a little wider by the square.
  const rowW = Array.from({ length: N }, (_, j) => (j === n || j === n + 1 ? 8 : 5 + 3 * h(j, 0, 59)));
  const colW = Array.from({ length: N }, (_, i) => (i === n || i === n + 1 ? 8 : 5 + 3 * h(i, 1, 61)));
  // Streets: runs of sides of built blocks along each line.
  const rowStreet = new Map<number, number>();
  const colStreet = new Map<number, number>();
  for (let j = 0; j < N; j++) {
    let run: Pt[] = [];
    let members: number[] = [];
    const flush = () => {
      if (run.length > 1) {
        const idx = addStreet(c, { pts: run, width: rowW[j], network: false, paved: true });
        c.lined.add(idx);
        for (const i of members) rowStreet.set(i * N + j, idx);
      }
      run = [];
      members = [];
    };
    for (let i = 0; i < N - 1; i++) {
      if (built(i, j - 1) || built(i, j)) {
        if (!run.length) run.push(node[i][j]);
        run.push(node[i + 1][j]);
        members.push(i);
      } else flush();
    }
    flush();
  }
  for (let i = 0; i < N; i++) {
    let run: Pt[] = [];
    let members: number[] = [];
    const flush = () => {
      if (run.length > 1) {
        const idx = addStreet(c, { pts: run, width: colW[i], network: false, paved: true });
        c.lined.add(idx);
        for (const j of members) colStreet.set(i * N + j, idx);
      }
      run = [];
      members = [];
    };
    for (let j = 0; j < N - 1; j++) {
      if (built(i - 1, j) || built(i, j)) {
        if (!run.length) run.push(node[i][j]);
        run.push(node[i][j + 1]);
        members.push(j);
      } else flush();
    }
    flush();
  }
  const blocks: TownBlock[] = [];
  for (let i = 0; i < N - 1; i++)
    for (let j = 0; j < N - 1; j++) {
      if (!built(i, j) || isSquare(i, j)) continue;
      const p = centre(i, j);
      blocks.push({
        corners: [node[i][j], node[i + 1][j], node[i + 1][j + 1], node[i][j + 1]],
        streets: [rowStreet.get(i * N + j)!, colStreet.get((i + 1) * N + j)!, rowStreet.get(i * N + j + 1)!, colStreet.get(i * N + j)!],
        far: Math.hypot(p.x - town.x, p.z - town.z) / core,
      });
    }
  // The square: the centre block, paved out to the streets around it.
  const q = [node[n][n], node[n + 1][n], node[n + 1][n + 1], node[n][n + 1]];
  const sc = centre(n, n);
  const proj = (p: Pt, ax: number, az: number) => (p.x - sc.x) * ax + (p.z - sc.z) * az;
  const half = (ax: number, az: number) => Math.min(...q.map((p) => Math.abs(proj(p, ax, az))));
  // In the square's own frame, local x is (cos rot, −sin rot): along u when rot = −ang.
  const square = { x: sc.x, z: sc.z, w: 2 * half(ux, uz) - 8, d: 2 * half(vx, vz) - 8, rot: -ang };
  return { blocks, square };
}

/** Houses along all four sides of each block, fronting its streets, with the corners closed. */
function buildBlocks(c: Ctx, blocks: TownBlock[], r: () => number): void {
  for (const b of blocks) {
    const inner = b.far < 0.7;
    const style = inner ? TOWN_ROW : FAUBOURG;
    // Each side keeps one depth, so the next side can start just behind it and the corner is closed.
    const setback = b.corners.map(() => style.setback[0] + r() * (style.setback[1] - style.setback[0]));
    // No deeper than half the block across, so that a small block's two rows meet back to back
    // round a light well rather than one of them being left out.
    const sideLen = b.corners.map((p, k) => Math.hypot(b.corners[(k + 1) % 4].x - p.x, b.corners[(k + 1) % 4].z - p.z));
    const depth = b.corners.map((_, k) => {
      const across = (sideLen[(k + 1) % 4] + sideLen[(k + 3) % 4]) / 2;
      const room = across / 2 - (c.plan.streets[b.streets[k]].width + c.plan.streets[b.streets[(k + 2) % 4]].width) / 4 - setback[k] - 0.6;
      return Math.max(6, Math.min(room, style.depth[0] + r() * (style.depth[1] - style.depth[0])));
    });
    // Which way is inside: the ring's turning sense, from its signed area (a bent block need not be convex).
    let area = 0;
    for (let k = 0; k < 4; k++) {
      const p = b.corners[k],
        q = b.corners[(k + 1) % 4];
      area += p.x * q.z - q.x * p.z;
    }
    const sense = Math.sign(area) || 1;
    const ring: { b: Building; nx: number; nz: number }[] = [];
    for (let k = 0; k < 4; k++) {
      const a = b.corners[k],
        e = b.corners[(k + 1) % 4];
      const st = c.plan.streets[b.streets[k]];
      const prev = c.plan.streets[b.streets[(k + 3) % 4]];
      const next = c.plan.streets[b.streets[(k + 1) % 4]];
      const len = Math.hypot(e.x - a.x, e.z - a.z);
      const dx = (e.x - a.x) / len,
        dz = (e.z - a.z) / len;
      // Inward normal: to the left of travel for a counter-clockwise ring in x–z with this sense.
      const nx = -dz * sense,
        nz = dx * sense;
      const along = Math.atan2(dx, dz);
      const off = st.width / 2 + setback[k] + depth[k] / 2;
      // Where the streets meet at a slant, a row's inner corner reaches past the square corner: so
      // much more room is left at each end, for this row by the cross street before and for the
      // next row's corner house after.
      const slant = (p: Pt, q: Pt) => {
        const lp = Math.hypot(q.x - p.x, q.z - p.z);
        const cos = Math.abs(((q.x - p.x) * dx + (q.z - p.z) * dz) / lp);
        return Math.min(4, cos / Math.sqrt(Math.max(0.05, 1 - cos * cos)));
      };
      const before = slant(b.corners[(k + 3) % 4], a),
        after = slant(e, b.corners[(k + 2) % 4]);
      let s = prev.width / 2 + setback[(k + 3) % 4] * 0.5 + before * depth[k];
      const end = len - (next.width / 2 + setback[(k + 1) % 4] + depth[(k + 1) % 4] + 0.3 + after * depth[k]);
      while (s < end - 3) {
        const f = Math.min(style.frontage[0] + r() * (style.frontage[1] - style.frontage[0]), end - s);
        const keep = inner ? 0.97 : Math.max(0.55, 1.2 - b.far * 0.75);
        const gap = inner ? 0.05 : r() < 0.25 ? 2 + r() * 6 : 0.1;
        if (f >= 4.5 && r() < keep * c.density) {
          const h = (style.height[0] + r() * (style.height[1] - style.height[0])) * (b.far < 0.35 ? 1.1 : 1);
          const d = depth[k] * (0.92 + r() * 0.08);
          const roofH = 0.5 * d * (0.5 + r() * 0.2);
          const colours = houseColours(c, r, style);
          const wallShade = 0.92 + r() * 0.12,
            roofShade = 0.9 + r() * 0.15;
          // Where a cross street meets this one at a slant, the corner house may not fit: then a
          // narrower one, pulled back from that end.
          for (const [cut0, cut1] of [
            [0, 0],
            [1.6, 0],
            [0, 1.6],
            [1.6, 1.6],
          ]) {
            const fw = f - cut0 - cut1;
            if (fw < 4.5) break;
            const at = s + cut0 + fw / 2;
            const house = place(
              c,
              {
                x: a.x + dx * at + nx * (off - (depth[k] - d) / 2),
                z: a.z + dz * at + nz * (off - (depth[k] - d) / 2),
                rot: along,
                w: d,
                d: fw,
                h,
                roofH,
                ...colours,
                wallShade,
                roofShade,
                plain: false,
                front: { x: -nx, z: -nz },
                street: b.streets[k],
              },
              r,
              0.02,
              // The corner houses stand close to the cross street too.
              inner ? 0.05 : setback[k] - 0.2,
            );
            if (house) {
              ring.push({ b: house, nx, nz });
              break;
            }
          }
        }
        s += f + gap;
      }
    }
    // Near the middle of the old town, back wings and workshops behind the houses fill most of the
    // courtyard, so that roofs cover about half the ground there; fewer farther out.
    const wings = Math.max(0, 0.75 - b.far * 0.9);
    for (const { b: hb, nx, nz } of ring) {
      if (r() >= wings) continue;
      const wd = 5 + r() * 5;
      const wf = hb.d * (0.45 + r() * 0.3);
      const slide = ((hb.d - wf) / 2) * (r() < 0.5 ? -1 : 1);
      const ax = Math.sin(hb.rot),
        az = Math.cos(hb.rot);
      place(
        c,
        {
          x: hb.x + nx * (hb.w / 2 + wd / 2 + 0.05) + ax * slide,
          z: hb.z + nz * (hb.w / 2 + wd / 2 + 0.05) + az * slide,
          rot: hb.rot,
          w: wd,
          d: wf,
          h: hb.h * (0.55 + r() * 0.2),
          roofH: 0.5 * wd * (0.5 + r() * 0.2),
          wall: hb.wall,
          roof: hb.roof,
          wallShade: hb.wallShade * 0.95,
          roofShade: hb.roofShade * 0.95,
          // Plain walls, and no street of its own: it stands behind the house.
          plain: true,
        },
        r,
        0.02,
        0.5,
      );
    }
  }
}

/** The town hall on one side of the square, facing across it. */
function townHall(town: TownWorld, c: Ctx, sq: TownPlan['squares'][number], r: () => number): void {
  const big = town.size === 'city';
  const w = big ? 18 : 15,
    d = Math.min(big ? 48 : 38, sq.w * 0.6);
  // Local x of the square is (cos rot, −sin rot), local z (sin rot, cos rot): along one of its long sides,
  // wherever the roads that cross the square leave room.
  const ux = Math.cos(sq.rot),
    uz = -Math.sin(sq.rot),
    vx = Math.sin(sq.rot),
    vz = Math.cos(sq.rot);
  const off = sq.d / 2 - w / 2 - 2;
  const slide = Math.max(0, sq.w / 2 - d / 2 - 2);
  for (const [a, b] of [
    [0, 1],
    [0, -1],
    [slide, 1],
    [-slide, 1],
    [slide, -1],
    [-slide, -1],
  ]) {
    const hall = place(
      c,
      {
        x: sq.x + ux * a + vx * off * b,
        z: sq.z + uz * a + vz * off * b,
        rot: sq.rot + Math.PI / 2,
        w,
        d,
        h: big ? 15 : 12,
        roofH: w * 0.55,
        wall: HALL_WALL,
        roof: pick(SLATE, r),
        wallShade: 1,
        roofShade: 1,
        plain: false,
      },
      r,
      0.5,
      0.5,
    );
    if (hall) return;
  }
}

/**
 * The rest of the place's painted ground, filled as it looks from the air: long narrow strips of
 * kitchen garden, orchard meadow and grass, at right angles to the nearest street, neighbours mostly
 * sharing a use so that they merge into larger areas, broken by hedges, fruit trees in rows, paths
 * and a shed here and there. Toward the edge the plots grow fewer and larger and bare ground shows
 * between them, so the place fades into the fields without an outline. Courtyards get theirs too.
 */
function fillGround(town: TownWorld, c: Ctx, rot: number): void {
  const r = rng(hashXY(town.x, town.z, 9));
  const R = town.radius;
  // Patches on a grid turned with the square; each is cut into strips.
  const P = town.size === 'city' ? 44 : town.size === 'town' ? 40 : 34;
  const ux = Math.cos(rot),
    uz = -Math.sin(rot),
    vx = Math.sin(rot),
    vz = Math.cos(rot);
  const ext = R * 1.1;
  const h = (x: number, z: number, k: number) => hashXY(x, z, k) / 4294967296;
  const fits = (x: number, z: number, w: number, d: number) =>
    c.ground.clear(boxOf(x, z, rot, w, d), 0.2, 0.4) &&
    dry(x, z, Math.max(w, d) * 0.5) &&
    dryBox(x, z, rot, w, d, 0.5) &&
    !inWood(x, z, rot, w, d);
  const push = (x: number, z: number, along: 'u' | 'v', len: number, wid: number, kind: PlotKind, shade: number) =>
    c.plan.plots.push({
      x,
      z,
      rot,
      w: (along === 'u' ? len : wid) - 0.3,
      d: (along === 'u' ? wid : len) - 0.3,
      kind,
      shade,
    });
  for (let a = -ext; a <= ext; a += P)
    for (let b = -ext; b <= ext; b += P) {
      const x0 = town.x + ux * a + vx * b,
        z0 = town.z + uz * a + vz * b;
      const f = Math.hypot(a, b) / R;
      const dens = townDensityAt(x0, z0);
      // A ragged edge where the painted ground fades, so the plots end in the fields, not on a line.
      if (Math.hypot(a, b) > ext || dens < 0.1 + 0.15 * h(x0 / 30, z0 / 30, 19)) continue;
      // Toward the edge, fewer plots and larger: bare ground between them.
      const outer = Math.min(1, Math.max(0, (f - 0.55) / 0.5, (0.55 - dens) / 0.45));
      if (h(x0 / 91, z0 / 91, 21) < 0.08 + 0.5 * outer) continue;
      // Strips run at right angles to the nearest street, along one of the grid's two axes.
      const st = c.ground.streetNear(x0, z0);
      const sx = st ? st.x : x0 - town.x,
        sz = st ? st.z : z0 - town.z;
      // With a street along u, strips run along v; with none near, they run out from the centre.
      const alongU = st
        ? Math.abs(sx * ux + sz * uz) < Math.abs(sx * vx + sz * vz)
        : Math.abs(sx * ux + sz * uz) > Math.abs(sx * vx + sz * vz);
      const along = alongU ? 'u' : 'v';
      const lx = alongU ? ux : vx,
        lz = alongU ? uz : vz,
        cx = alongU ? vx : ux,
        cz = alongU ? vz : uz;
      // Neighbouring patches share their use, in areas of a few patches: orchards toward the edge,
      // kitchen gardens inside. One tone an area; the strips differ from it only a little.
      const uUse = h(x0 / (P * 2.6), z0 / (P * 2.6), 13);
      const areaKind: PlotKind = uUse < 0.18 + 0.35 * Math.min(1, f) ? 'orchard' : uUse < 0.6 ? 'garden' : 'grass';
      const areaShade = 0.58 + 0.08 * h(x0 / (P * 2.6), z0 / (P * 2.6), 23);
      const hedged = f > 0.25 && h(x0 / 70, z0 / 70, 17) < 0.45;
      // Strip widths across the patch: 5–10 m inside, two or three wide ones toward the edge.
      const edge = outer > 0.5;
      const widths: number[] = [];
      if (edge) widths.push(...(r() < 0.5 ? [P / 2, P / 2] : [P / 3, P / 3, P / 3]));
      else {
        let left = P;
        while (left > 0) {
          const w = Math.min(left, 5 + r() * 5);
          widths.push(left - w < 4 ? left : w);
          left -= widths[widths.length - 1];
        }
      }
      // Now and then a path along the patch's edge.
      const path = outer < 0.5 && r() < 0.22;
      let off = -P / 2;
      widths.forEach((w, k) => {
        const m = off + w / 2;
        off += w;
        const px = x0 + cx * m,
          pz = z0 + cz * m;
        if (path && k === 0) {
          // Checked where it is laid: along the strip's outer side, the long way with the strip.
          const ex = px - cx * (w / 2 - 0.8),
            ez = pz - cz * (w / 2 - 0.8);
          if (w > 2.5 && (alongU ? fits(ex, ez, P, 1.6) : fits(ex, ez, 1.6, P))) push(ex, ez, along, P, 1.6, 'path', 0.62);
          return;
        }
        // At the edge, grass: meadow running into the pasture around.
        const kind =
          edge && areaKind === 'garden' ? 'grass' : r() < 0.88 ? areaKind : (['garden', 'grass', 'orchard'] as const)[Math.floor(r() * 3)];
        const shade = areaShade * (0.97 + r() * 0.05);
        // The whole strip, or its halves, or by the walls and along the roads its quarters, if narrow
        // enough to stay strips.
        const pieces: [number, number, number][] = [];
        const fit = (x: number, z: number, len: number) => (alongU ? fits(x, z, len, w - 0.3) : fits(x, z, w - 0.3, len));
        if (edge) {
          // Toward the edge half the strips are left to the ground, and the rest end raggedly.
          if (r() < 0.5) return;
          const len = P * (0.5 + 0.5 * r()),
            sh = (P - len) * (r() - 0.5);
          if (fit(px + lx * sh, pz + lz * sh, len)) pieces.push([px + lx * sh, pz + lz * sh, len]);
        } else if (fit(px, pz, P)) pieces.push([px, pz, P]);
        else
          for (const s1 of [-1, 1]) {
            const hx = px + lx * s1 * (P / 4),
              hz = pz + lz * s1 * (P / 4);
            if (fit(hx, hz, P / 2)) pieces.push([hx, hz, P / 2]);
            else if (w <= 6.5)
              for (const s2 of [-1, 1]) {
                const qx = hx + lx * s2 * (P / 8),
                  qz = hz + lz * s2 * (P / 8);
                if (fit(qx, qz, P / 4)) pieces.push([qx, qz, P / 4]);
              }
          }
        for (const [x, z, len] of pieces) {
          push(x, z, along, len, w, kind, shade);
          // Fruit trees in a row down the middle of an orchard strip, the rows running on across it.
          if (kind === 'orchard' && w >= 6 && len >= P / 2)
            for (let t = -len / 2 + 4; t < len / 2 - 2; t += 8 + r() * 2) {
              if (r() < 0.15) continue;
              c.plan.trees.push({
                x: x + lx * t + (r() - 0.5) * 1.2,
                z: z + lz * t + (r() - 0.5) * 1.2,
                rot: r() * 6.28,
                len: 0.7 + r() * 0.3,
                h: 0,
                t: 0,
                shade: 0.88 + r() * 0.2,
              });
            }
          // A hedge down one long side of a strip now and then.
          if (hedged && len === P && r() < 0.3)
            c.plan.hedges.push({
              x: x + cx * (w / 2 - 0.5),
              z: z + cz * (w / 2 - 0.5),
              rot: Math.atan2(lx, lz),
              len,
              h: 1.2 + r() * 0.5,
              t: 1.1,
              shade: 0.88 + r() * 0.2,
            });
          if (kind === 'garden' && len === P && w >= 6 && r() < 0.07) {
            // A shed at the far end of a garden.
            const e = r() < 0.5 ? -1 : 1;
            place(
              c,
              {
                x: x + lx * e * (len / 2 - 3),
                z: z + lz * e * (len / 2 - 3),
                rot,
                w: 3.5,
                d: 4.5,
                h: 2.4,
                roofH: 1.4,
                wall: pick(BARN_WALLS, r),
                roof: pick(TILES, r),
                wallShade: 0.9 + r() * 0.1,
                roofShade: 0.9 + r() * 0.12,
                plain: true,
              },
              r,
              0.3,
              0.5,
            );
          }
        }
      });
      // A hedge across the patch's end, between it and the next, in hedged country.
      if (hedged && r() < 0.35) {
        const e = r() < 0.5 ? -1 : 1;
        const hx = x0 + lx * e * (P / 2 - 0.4),
          hz = z0 + lz * e * (P / 2 - 0.4);
        c.plan.hedges.push({ x: hx, z: hz, rot: Math.atan2(cx, cz), len: P, h: 1.2 + r() * 0.5, t: 1.1, shade: 0.88 + r() * 0.2 });
      }
    }
}

/** Farms (courtyard farmsteads) on a 1.4 km grid, each linked to the nearest road by a track. */
const FC = 1400;

/**
 * Where a lone farm may stand in the box: the centres on its 1.4 km grid, before the checks that leave
 * some out. Cheap (hashes only), for keeping hedgerows out of farmyards.
 */
export function farmSites(x0: number, z0: number, x1: number, z1: number): Pt[] {
  const out: Pt[] = [];
  for (let fx = Math.floor(x0 / FC); fx * FC < x1; fx++)
    for (let fz = Math.floor(z0 / FC); fz * FC < z1; fz++) {
      const h = hashXY(fx, fz, 77);
      if (h % 100 > 55) continue;
      const r = rng(h);
      const x = (fx + 0.15 + r() * 0.7) * FC;
      const z = (fz + 0.15 + r() * 0.7) * FC;
      if (x >= x0 - 60 && x < x1 + 60 && z >= z0 - 60 && z < z1 + 60) out.push({ x, z });
    }
  return out;
}

/** A lone farm that may stand: where, facing which way, the track to its road (or none), and the rest of its random numbers. */
interface FarmSite {
  x: number;
  z: number;
  rot: number;
  track: Pt[] | null;
  r: () => number;
}

/**
 * The farm on grid square (fx, fz), if its ground allows one, with its track to the nearest road when that is
 * under 900 m away. Whether it is built is settled later, against what else stands in its tile; the track is
 * its own random numbers, so the hedgerows (`farmTracks`) can keep off it without planning the tile.
 * `inside` may rule the site out before the costlier checks.
 */
function farmSite(fx: number, fz: number, inside: (x: number, z: number) => boolean): FarmSite | null {
  const h = hashXY(fx, fz, 77);
  if (h % 100 > 55) return null;
  const r = rng(h);
  const x = (fx + 0.15 + r() * 0.7) * FC;
  const z = (fz + 0.15 + r() * 0.7) * FC;
  if (!inside(x, z)) return null;
  if (coastDistance(x, z) < 300) return null;
  if (townDensityAt(x, z) > 0.05 || forestDensityAt(x, z) > 0.3) return null;
  const rq = riverQuery(x, z, 150);
  if (rq.river && rq.distance < 120) return null;
  // The nearest road, for the farm's gate and track.
  let best = Infinity,
    bx = 0,
    bz = 0;
  for (const road of roadNetwork())
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i],
        b = road.points[i + 1];
      if (Math.min(a.x, b.x) > x + 1500 || Math.max(a.x, b.x) < x - 1500 || Math.min(a.z, b.z) > z + 1500 || Math.max(a.z, b.z) < z - 1500)
        continue;
      const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2 || 1;
      const t = Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / l2));
      const px = a.x + (b.x - a.x) * t,
        pz = a.z + (b.z - a.z) * t;
      const d = Math.hypot(px - x, pz - z);
      if (d < best) {
        best = d;
        bx = px;
        bz = pz;
      }
    }
  if (best < 45) return null; // on the road
  const rot = best < 1500 ? Math.atan2(x - bx, z - bz) + (r() - 0.5) * 0.3 : r() * Math.PI * 2;
  let track: Pt[] | null = null;
  if (best < 900) {
    // The track from the gate to the road.
    const gx = x - Math.sin(rot) * 30,
      gz = z - Math.cos(rot) * 30;
    const len = Math.hypot(gx - bx, gz - bz);
    if (len > 10) {
      track = bentLane(gx, gz, Math.atan2(bz - gz, bx - gx), len, rng(hashXY(fx, fz, 78)), 0.15);
      track[track.length - 1] = { x: bx, z: bz };
      // A track stays in its farm's tile, 10 m clear of the seam: the next tile's houses are not known here, and
      // its own tracks keep to the same rule.
      const tx = Math.floor(x / TILE) * TILE,
        tz = Math.floor(z / TILE) * TILE;
      if (track.some((q) => q.x < tx + 10 || q.x > tx + TILE - 10 || q.z < tz + 10 || q.z > tz + TILE - 10)) track = null;
      // Nor does it run into a place, which may belong to the next tile and reach across the seam.
      else if (TOWNS_WORLD.some((t) => Math.hypot(t.x - x, t.z - z) < t.radius * 1.2 + 1000 && crossesPlace(track!, t))) track = null;
    }
  }
  return { x, z, rot, track, r };
}

/** Whether a track runs through the ground where a place's houses may stand. Its end, on the road, doesn't count. */
function crossesPlace(track: Pt[], t: TownWorld): boolean {
  return track.slice(0, -1).some((q) => Math.hypot(q.x - t.x, q.z - t.z) < t.radius * 1.2 + 5);
}

/** Width of a farm track, m. */
export const FARM_TRACK_WIDTH = 3;

/**
 * Every track a lone farm may have that comes into the box: the farms the tiles may build, whether or not
 * they do. For keeping hedgerows off them.
 */
export function farmTracks(x0: number, z0: number, x1: number, z1: number): Pt[][] {
  const out: Pt[][] = [];
  const m = 1000;
  for (let fx = Math.floor((x0 - m) / FC); fx * FC < x1 + m; fx++)
    for (let fz = Math.floor((z0 - m) / FC); fz * FC < z1 + m; fz++) {
      const s = farmSite(fx, fz, (x, z) => x > x0 - m && x < x1 + m && z > z0 - m && z < z1 + m);
      if (!s?.track) continue;
      let lx = Infinity,
        hx = -Infinity,
        lz = Infinity,
        hz = -Infinity;
      for (const p of s.track) {
        lx = Math.min(lx, p.x);
        hx = Math.max(hx, p.x);
        lz = Math.min(lz, p.z);
        hz = Math.max(hz, p.z);
      }
      if (hx > x0 - 10 && lx < x1 + 10 && hz > z0 - 10 && lz < z1 + 10) out.push(s.track);
    }
  return out;
}

function placeFarms(x0: number, z0: number, c: Ctx): void {
  for (let fx = Math.floor(x0 / FC); fx * FC < x0 + TILE; fx++)
    for (let fz = Math.floor(z0 / FC); fz * FC < z0 + TILE; fz++) {
      const s = farmSite(fx, fz, (x, z) => x >= x0 && x < x0 + TILE && z >= z0 && z < z0 + TILE);
      if (!s || !farmstead(c, s.x, s.z, s.rot, s.r)) continue;
      if (s.track) {
        const st: Street = { pts: s.track, width: FARM_TRACK_WIDTH, network: false, paved: false };
        if (laneClear(c, st)) addStreet(c, st);
      }
    }
}

/** Everything placed in the tile centred on (cx, cz), before packing. */
export function planTownTile(cx: number, cz: number, date: string, buildingDistance: number): TownPlan {
  const x0 = cx - TILE / 2;
  const z0 = cz - TILE / 2;
  const plan: TownPlan = { houses: [], churches: [], streets: [], squares: [], hedges: [], trees: [], blocks: [], plots: [], places: [] };
  const c: Ctx = {
    front: frontOn(date),
    ground: new Ground(),
    plan,
    density: buildingDistance < 12_000 ? 0.45 : 1,
    north: 0,
    lined: new Set(),
    airfields: airfieldKeepOut(date).filter((b) => Math.abs(b.x - cx) < TILE / 2 + 2000 && Math.abs(b.z - cz) < TILE / 2 + 2000),
  };
  // Aerodromes first: no house, garden, hedge, tree or lane on a landing ground, its camp or its approaches.
  for (const b of c.airfields) c.ground.addBox(b);
  // Towns whose centre lies in this tile; the larger first, so a village beside a town fits around it.
  const here = TOWNS_WORLD.filter((t) => t.x >= x0 && t.x < x0 + TILE && t.z >= z0 && t.z < z0 + TILE).sort((a, b) => b.radius - a.radius);
  const turns: number[] = [];
  for (const town of here) {
    c.north = Math.min(1, Math.max(0, (50.3 - town.z / 111_200 - 50.45) / 0.25));
    turns.push(placeTown(town, c));
    plan.places.push({ x: town.x, z: town.z, r: town.radius });
  }
  c.north = Math.min(1, Math.max(0, (50.3 - cz / 111_200 - 50.45) / 0.25));
  placeFarms(x0, z0, c);
  // Then the rest of each place's painted ground: gardens, orchards and plots.
  here.forEach((town, i) => fillGround(town, c, turns[i]));
  // The network's roads outside the places too, which a lone farm's orchard hedge must keep off.
  for (const road of roadNetwork())
    for (let i = 0; i < road.points.length - 1; i++) {
      const p = road.points[i],
        q = road.points[i + 1];
      if (
        Math.max(p.x, q.x) < x0 - 50 ||
        Math.min(p.x, q.x) > x0 + TILE + 50 ||
        Math.max(p.z, q.z) < z0 - 50 ||
        Math.min(p.z, q.z) > z0 + TILE + 50
      )
        continue;
      c.ground.addStreet({ pts: [p, q], width: road.width, network: true, paved: false });
    }
  // Garden hedges and trees go where nothing else stands.
  const clearOf = (x: number, z: number, rot: number, w: number, d: number) =>
    c.ground.clear(boxOf(x, z, rot, w, d), 0.3, 0.5) && dryBox(x, z, rot, w, d, 1) && !inWood(x, z, rot, w, d);
  plan.hedges = plan.hedges.filter((g) => g.len > 2 && clearOf(g.x, g.z, g.rot, g.t, g.len));
  plan.trees = plan.trees.filter((g) => clearOf(g.x, g.z, 0, 2.5, 2.5));
  // A place's own streets and lanes stop at an aerodrome: each keeps its longest run off it (indices stay, as blocks
  // and houses refer to them; a street with none left is not drawn).
  for (const st of plan.streets) {
    const half = st.width / 2 + 0.5;
    if (st.network || !st.pts.some((q) => onAirfield(c, q.x, q.z, half))) continue;
    let best: Pt[] = [],
      run: Pt[] = [];
    for (const q of st.pts) {
      if (onAirfield(c, q.x, q.z, half)) run = [];
      else if ((run = [...run, q]).length > best.length) best = run;
    }
    if (best.length >= 2) st.pts = best;
    else st.width = 0;
  }
  return plan;
}

export function buildTownTile(cx: number, cz: number, date: string, buildingDistance: number): TownTileData {
  return pack(planTownTile(cx, cz, date, buildingDistance), seasonOf(date).name, frontOn(date));
}

function paint(set: InstanceSet, i: number, color: Color, shade: number): void {
  set.c![i * 3] = color.r * shade;
  set.c![i * 3 + 1] = color.g * shade;
  set.c![i * 3 + 2] = color.b * shade;
}

const LANE_STEP = 8;

/** Flat quads along the lanes, tilted with the ground along their length, and over the squares. */
function packLanes(plan: TownPlan): InstanceSet {
  const quads: { m: Matrix4; col: Color; lit: boolean }[] = [];
  const xa = new Vector3(),
    ya = new Vector3(),
    za = new Vector3();
  const tmp = new Color(),
    tmp2 = new Color();
  const quad = (ax: number, az: number, bx: number, bz: number, width: number, col: Color, lift: number = ON_GROUND.lane, lit = false) => {
    const ay = terrainHeightAt(ax, az) + lift,
      by = terrainHeightAt(bx, bz) + lift;
    za.set(bx - ax, by - ay, bz - az);
    const len = za.length();
    if (len < 0.1) return;
    za.divideScalar(len);
    xa.set(za.z, 0, -za.x).normalize();
    ya.crossVectors(za, xa).normalize();
    const m = new Matrix4().makeBasis(xa.multiplyScalar(width), ya, za.clone().multiplyScalar(len + 0.6));
    m.setPosition((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    quads.push({ m, col, lit });
  };
  for (const s of plan.streets) {
    if (s.width === 0) continue;
    const w = walker(s.pts);
    const steps = Math.max(1, Math.ceil(w.len / LANE_STEP));
    const tone = s.paved || s.network ? LANE_COBBLE : LANE_EARTH;
    for (let k = 0; k < steps; k++) {
      const a = w.at((k / steps) * w.len),
        b = w.at(((k + 1) / steps) * w.len);
      // The network's roads through a place are laid over its pale ribbons: in the middle in the
      // town's tones and narrower, the ribbon's edges covered with the town's ground, turning back
      // into the ribbon by the edge of the place.
      if (s.network) {
        const t = outward(plan, (a.x + b.x) / 2, (a.z + b.z) / 2);
        if (t >= 1) continue;
        const col = tmp
          .copy(tone[k % tone.length])
          .multiplyScalar(LANE_SHADE)
          .lerp(RIBBON, t);
        const verge = tmp2.copy(LANE_GROUND).multiplyScalar(LANE_SHADE).lerp(RIBBON, t);
        quad(a.x, a.z, b.x, b.z, s.width + 1, verge.clone(), ON_GROUND.verge, true);
        quad(a.x, a.z, b.x, b.z, Math.min(s.width, 6 + (s.width - 6) * t), col.clone(), ON_GROUND.townRoad, true);
      } else quad(a.x, a.z, b.x, b.z, s.width, tone[k % tone.length]);
    }
  }
  for (const [x, z, w, d, y, sx, sz, rot, k] of squareQuads(plan.squares)) {
    xa.set(Math.cos(rot) * w, sx, -Math.sin(rot) * w);
    za.set(Math.sin(rot) * d, sz, Math.cos(rot) * d);
    ya.crossVectors(za, xa).normalize();
    const m = new Matrix4().makeBasis(xa, ya, za);
    m.setPosition(x, y, z);
    quads.push({ m, col: LANE_COBBLE[k % 3], lit: false });
  }
  const out: InstanceSet = { m: new Float32Array(quads.length * 16), c: new Float32Array(quads.length * 3), n: quads.length };
  quads.forEach((q, i) => {
    q.m.toArray(out.m, i * 16);
    paint(out, i, q.col, q.lit ? 1 : LANE_SHADE);
  });
  return out;
}

const MIDS = [
  [0, 0],
  [-0.5, 0],
  [0.5, 0],
  [0, -0.5],
  [0, 0.5],
  [-0.25, 0],
  [0.25, 0],
  [0, -0.25],
  [0, 0.25],
] as const;

/**
 * A plot's quads on the ground: each a plane through the heights at its corners, tilted on both axes, lifted just
 * enough to clear the ground between them and no more than lanes are (0.12 m); cut in halves along its longer
 * side, up to four times, where the ground curves too much for one plane: where, at nine points, the quad would stand
 * over 0.17 m above the ground or 0.1 m under it.
 */
function plotQuads(
  p: Pick<Plot, 'x' | 'z' | 'rot' | 'w' | 'd'>,
  put: (x: number, z: number, w: number, d: number, y: number, sx: number, sz: number) => void,
  depth = 0,
): void {
  const ux = Math.cos(p.rot),
    uz = -Math.sin(p.rot),
    vx = Math.sin(p.rot),
    vz = Math.cos(p.rot);
  const cd = inlandCoast(p.x, p.z, Math.hypot(p.w, p.d) / 2);
  const at = (a: number, c: number) => terrainHeightAt(p.x + ux * a * p.w + vx * c * p.d, p.z + uz * a * p.w + vz * c * p.d, cd);
  const h00 = at(-0.5, -0.5),
    h10 = at(0.5, -0.5),
    h01 = at(-0.5, 0.5),
    h11 = at(0.5, 0.5);
  const y0 = (h00 + h10 + h01 + h11) / 4,
    sx = (h10 + h11 - h00 - h01) / 2,
    sz = (h01 + h11 - h00 - h10) / 2;
  // How far the ground rises above the plane and falls below it, at the middle and the middles of the sides.
  let rise = -Infinity,
    fall = -Infinity;
  for (const [a, c] of MIDS) {
    const e = at(a, c) - (y0 + sx * a + sz * c);
    rise = Math.max(rise, e);
    fall = Math.max(fall, -e);
  }
  const lift = Math.min(ON_GROUND.lane, Math.max(ON_GROUND.grass, rise + 0.04));
  if ((lift + fall > 0.17 || rise - lift > 0.1) && depth < 4 && Math.max(p.w, p.d) > 4) {
    const alongZ = p.d >= p.w;
    const s = (alongZ ? p.d : p.w) / 4;
    for (const k of [-1, 1]) {
      const half = alongZ ? { ...p, d: p.d / 2 } : { ...p, w: p.w / 2 };
      half.x = p.x + (alongZ ? vx : ux) * k * s;
      half.z = p.z + (alongZ ? vz : uz) * k * s;
      plotQuads(half, put, depth + 1);
    }
    return;
  }
  put(p.x, p.z, p.w, p.d, y0 + lift, sx, sz);
}

/**
 * The paving of market squares: pieces about 16 m wide and `LANE_STEP` deep, each laid like a plot. For each piece its
 * centre x and z, width, depth, height, the rise across its width and along its depth, its turn and its row.
 */
export function squareQuads(
  squares: TownPlan['squares'],
): [x: number, z: number, w: number, d: number, y: number, sx: number, sz: number, rot: number, row: number][] {
  const out: ReturnType<typeof squareQuads> = [];
  for (const q of squares) {
    const nw = Math.max(1, Math.round(q.w / 16)),
      nd = Math.max(1, Math.ceil(q.d / LANE_STEP));
    const w = q.w / nw,
      d = q.d / nd;
    for (let k = 0; k < nd; k++)
      for (let i = 0; i < nw; i++) {
        const u = (i + 0.5) * w - q.w / 2,
          v = (k + 0.5) * d - q.d / 2;
        const piece = {
          x: q.x + Math.cos(q.rot) * u + Math.sin(q.rot) * v,
          z: q.z - Math.sin(q.rot) * u + Math.cos(q.rot) * v,
          rot: q.rot,
          w,
          d,
        };
        plotQuads(piece, (x, z, pw, pd, y, sx, sz) => out.push([x, z, pw, pd, y, sx, sz, q.rot, k]));
      }
  }
  return out;
}

/** One flat quad a plot (or a few, on curved ground), tilted with the ground, just above it: below the lanes' height. */
function packPlots(plots: Plot[], season: string): InstanceSet {
  const cols: Color[] = [];
  const tones = Object.fromEntries(Object.entries(PLOT_TONE[season]).map(([k, v]) => [k, v.map((x) => new Color(x))])) as Record<
    PlotKind,
    Color[]
  >;
  const xa = new Vector3(),
    ya = new Vector3(),
    za = new Vector3();
  const m = new Matrix4();
  const out0: number[] = [];
  const shades: number[] = [];
  for (const p of plots) {
    const t = tones[p.kind];
    const col = t[hashXY(p.x, p.z, 43) % t.length];
    const ux = Math.cos(p.rot),
      uz = -Math.sin(p.rot),
      vx = Math.sin(p.rot),
      vz = Math.cos(p.rot);
    plotQuads(p, (x, z, w, d, y, sx, sz) => {
      // Local x and z run across the plot with the ground's slope; local y is the plane's normal (three's
      // instanced normals need it at right angles to both, and of unit length).
      xa.set(ux * w, sx, uz * w);
      za.set(vx * d, sz, vz * d);
      ya.crossVectors(za, xa).normalize();
      m.makeBasis(xa, ya, za);
      m.setPosition(x, y, z);
      m.toArray(out0, out0.length);
      cols.push(col);
      shades.push(p.shade);
    });
  }
  const n = cols.length;
  const out: InstanceSet = { m: new Float32Array(out0), c: new Float32Array(n * 3), n };
  cols.forEach((c, i) => paint(out, i, c, shades[i]));
  return out;
}

/**
 * A garden hedge laid on the ground: pieces with their ends at the ground's height, halved (up to three times)
 * where the ground between them curves by more than 0.1 m.
 */
function hedgeQuads(
  g: { x: number; z: number; rot: number; len: number },
  put: (x: number, z: number, len: number, ya: number, yb: number) => void,
  depth = 0,
): void {
  const dx = Math.sin(g.rot) * g.len,
    dz = Math.cos(g.rot) * g.len;
  const cd = inlandCoast(g.x, g.z, g.len / 2);
  const at = (t: number) => terrainHeightAt(g.x + dx * t, g.z + dz * t, cd);
  const ya = at(-0.5),
    yb = at(0.5);
  let off = 0;
  for (const t of [-0.25, 0, 0.25]) off = Math.max(off, Math.abs(at(t) - (ya + (yb - ya) * (t + 0.5))));
  if (off > 0.1 && depth < 3 && g.len > 4) {
    for (const k of [-0.25, 0.25]) hedgeQuads({ ...g, x: g.x + dx * k, z: g.z + dz * k, len: g.len / 2 }, put, depth + 1);
    return;
  }
  put(g.x, g.z, g.len, ya, yb);
}

/** Instance matrices and colours for everything placed, standing apart from ruined. */
function pack(plan: TownPlan, season: string, front: FrontDay): TownTileData {
  const { houses, churches } = plan;
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const scl = new Vector3();
  const set = (n: number, colors: boolean): InstanceSet => ({ m: new Float32Array(n * 16), c: colors ? new Float32Array(n * 3) : null, n });
  const intact = houses.filter((b) => !b.ruined);
  const ruined = houses.filter((b) => b.ruined);
  const homes = intact.filter((b) => !b.plain);
  const barnsIn = intact.filter((b) => b.plain);
  const walls = set(homes.length, true);
  const barns = set(barnsIn.length, true);
  const roofs = set(intact.length, true);
  homes.forEach((b, i) => {
    q.setFromAxisAngle(up, b.rot);
    m.compose(pos.set(b.x, b.y - 0.5, b.z), q, scl.set(b.w, b.h + 0.5, b.d)).toArray(walls.m, i * 16);
    paint(walls, i, b.wall, b.wallShade);
  });
  barnsIn.forEach((b, i) => {
    q.setFromAxisAngle(up, b.rot);
    m.compose(pos.set(b.x, b.y - 0.5, b.z), q, scl.set(b.w, b.h + 0.5, b.d)).toArray(barns.m, i * 16);
    paint(barns, i, b.wall, b.wallShade);
  });
  [...homes, ...barnsIn].forEach((b, i) => {
    q.setFromAxisAngle(up, b.rot);
    m.compose(pos.set(b.x, b.y + b.h, b.z), q, scl.set(b.w, b.roofH, b.d)).toArray(roofs.m, i * 16);
    paint(roofs, i, b.roof, b.roofShade);
  });
  const ruins = set(ruined.length, true);
  ruined.forEach((b, i) => {
    q.setFromAxisAngle(up, b.rot);
    m.compose(pos.set(b.x, b.y - 0.3, b.z), q, scl.set(b.w, b.h * 0.9, b.d)).toArray(ruins.m, i * 16);
    paint(ruins, i, RUIN, 0.8 + ((i * 37) % 10) * 0.04);
  });
  const o = new Object3D();
  const intactChurches = churches.filter((c) => !c.ruined);
  const ch = set(intactChurches.length, false);
  intactChurches.forEach((c, i) => {
    o.position.set(c.x, c.y - 0.5, c.z);
    o.rotation.set(0, c.rot, 0);
    o.scale.setScalar(c.s);
    o.updateMatrix();
    o.matrix.toArray(ch.m, i * 16);
  });
  const ruinedChurches = churches.filter((c) => c.ruined);
  const rch = set(ruinedChurches.length * 2, true);
  ruinedChurches.forEach((c, i) => {
    o.position.set(c.x, c.y - 0.3, c.z);
    o.rotation.set(0, c.rot, 0);
    o.scale.set(11 * c.s, 9 * c.s, 28 * c.s);
    o.updateMatrix();
    o.matrix.toArray(rch.m, i * 2 * 16);
    o.position.set(c.x + Math.sin(c.rot) * 16 * c.s, c.y - 0.3, c.z + Math.cos(c.rot) * 16 * c.s);
    o.scale.set(6.5 * c.s, 14 * c.s, 6.5 * c.s);
    o.updateMatrix();
    o.matrix.toArray(rch.m, (i * 2 + 1) * 16);
    paint(rch, i * 2, RUIN, 1);
    paint(rch, i * 2 + 1, RUIN, 1);
  });
  // Gardens near the line are churned up with the houses, and none are left on shell-cratered land
  // (as `landUseAt` has it), which the terrain shows.
  const cratered = (g: { x: number; z: number }) => front.craterIntensity(g.x, g.z) > 0.45;
  const churned = (g: { x: number; z: number }) => cratered(g) || hashXY(g.x * 3, g.z * 3, 41) / 4294967296 < ruinChance(front, g.x, g.z);
  const hedgeTone = HEDGE_TONE[season].map((x) => new Color(x));
  const fruitTone = FRUIT_TONE[season].map((x) => new Color(x));
  const hedgesIn = plan.hedges.filter((g) => !churned(g));
  const plotsIn = plan.plots.filter((g) => !cratered(g));
  const treesIn = plan.trees.filter((g) => !churned(g));
  const hedgeM: number[] = [],
    hedgeC: number[] = [];
  const up2 = new Vector3();
  hedgesIn.forEach((g, i) => {
    // Its foot runs from the ground at one end to the ground at the other, in pieces where the ground curves.
    hedgeQuads(g, (x, z, len, ya, yb) => {
      const k = hedgeM.length / 16;
      m.makeBasis(
        pos.set(Math.cos(g.rot) * g.t, 0, -Math.sin(g.rot) * g.t),
        scl.set(0, g.h + 0.2, 0),
        up2.set(Math.sin(g.rot) * len, yb - ya, Math.cos(g.rot) * len),
      );
      m.setPosition(x, (ya + yb) / 2 - 0.2, z);
      m.toArray(hedgeM, k * 16);
      hedgeC.push(
        hedgeTone[i % hedgeTone.length].r * g.shade,
        hedgeTone[i % hedgeTone.length].g * g.shade,
        hedgeTone[i % hedgeTone.length].b * g.shade,
      );
    });
  });
  const hedges: InstanceSet = { m: new Float32Array(hedgeM), c: new Float32Array(hedgeC), n: hedgeC.length / 3 };
  const gardenTrees = set(treesIn.length, true);
  treesIn.forEach((g, i) => {
    q.setFromAxisAngle(up, g.rot);
    const s = g.len;
    m.compose(pos.set(g.x, terrainHeightAt(g.x, g.z) - 0.2, g.z), q, scl.set(s, s, s)).toArray(gardenTrees.m, i * 16);
    paint(gardenTrees, i, fruitTone[i % fruitTone.length], g.shade);
  });
  return {
    walls,
    roofs,
    ruins,
    churches: ch,
    ruinedChurches: rch,
    barns,
    hedges,
    gardenTrees,
    lanes: packLanes(plan),
    plots: packPlots(plotsIn, season),
  };
}
