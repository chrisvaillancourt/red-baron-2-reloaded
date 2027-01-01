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
import { seasonOf } from './environment';
import { frontOn, type FrontDay } from '../world/frontline';
import { forestDensityAt, TOWNS_WORLD, townDensityAt, type TownWorld } from '../world/landuse';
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
}

// Brick reds of Artois and Flanders, limewashed and cob walls of Picardy, grey stone.
const BRICK = ['#834736', '#8c513c', '#774233', '#7e4a3a', '#93573f'].map((c) => new Color(c));
const WASH = ['#b5ad9e', '#a9a08e', '#bdb6a6', '#a38e68', '#918b82'].map((c) => new Color(c));
const TILES = ['#823a2b', '#733426', '#86492f', '#663a2f', '#7a3d2a'].map((c) => new Color(c));
const SLATE = ['#4a4c52', '#56585e', '#505257'].map((c) => new Color(c));
const THATCH = ['#6d604a', '#615641', '#72644b'].map((c) => new Color(c));
const BARN_WALLS = ['#8a7a5c', '#7d4a39', '#9a8d72', '#86523f'].map((c) => new Color(c));
const RUIN = new Color('#5f5850');
const LANE_EARTH = [new Color('#a0957c'), new Color('#988d74'), new Color('#a59a80')];
const LANE_COBBLE = [new Color('#7a776e'), new Color('#716e66'), new Color('#807b70')];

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
  winter: ['#4a433d', '#514840', '#453f3a'],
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
interface Box {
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
  frontage: [5.5, 8.5],
  depth: [9, 12],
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
  if (style.town && r() < 0.45) roof = pick(SLATE, r);
  else if (!style.town && c.north < 0.5 && r() < 0.28) roof = pick(THATCH, r);
  else roof = pick(TILES, r);
  return { wall, roof };
}

/** Place a building if the ground is free; returns it, or null. */
function place(c: Ctx, b: Omit<Building, 'y' | 'ruined'>, r: () => number, gap: number, streetGap: number): Building | null {
  const box = boxOf(b.x, b.z, b.rot, b.w, b.d);
  if (!dry(b.x, b.z, Math.hypot(b.w, b.d) / 2 + 3)) return null;
  if (!c.ground.clear(box, gap, streetGap)) return null;
  c.ground.addBox(box);
  const full: Building = { ...b, y: terrainHeightAt(b.x, b.z), ruined: r() < ruinChance(c.front, b.x, b.z) };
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
  const trees = Math.floor(r() * (r() < 0.25 ? 6 : 3));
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
    arms.push(addStreet(c, { pts: lane, width: village ? 4.5 : 7, network: false, paved: !village }));
    angles.push(gapAng);
  }
  return { arms, angles };
}

/** The church, facing east–west in the widest gap between the streets, as near the square as it fits; on the square if nothing else does. */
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
      if (!c.ground.clear(box, 2, 2) || !dry(x, z, 20 * cs)) continue;
      c.ground.addBox(box);
      c.plan.churches.push({ x, z, y: terrainHeightAt(x, z), rot, s: cs, ruined, town: town.name });
      return;
    }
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

/** A town's church, streets of houses and, unless it is a village, its grid of blocks around the main square. */
function placeTown(town: TownWorld, c: Ctx): void {
  const r = rng(hashXY(town.x, town.z, 5));
  const R = town.radius;
  const village = town.size === 'village';
  const big = town.size === 'city';
  const far = (x: number, z: number) => Math.hypot(x - town.x, z - town.z) / (R * (0.85 + 0.3 * r()));
  const first = c.plan.streets.length;
  const { arms, angles } = townArms(town, c, r);
  const mainAng = angles[0];
  // The square, where the roads meet, with the church beside it.
  const rs = village ? 14 + r() * 8 : big ? 60 : 44;
  const sq = {
    x: town.x,
    z: town.z,
    w: village ? rs * 2 : big ? 130 : 95,
    d: village ? rs * 1.6 : big ? 90 : 65,
    rot: Math.atan2(Math.cos(mainAng), Math.sin(mainAng)),
  };
  c.plan.squares.push(sq);
  c.ground.addBox(boxOf(sq.x, sq.z, sq.rot, sq.w, sq.d));
  // The old town's streets first, so that the church and the lanes keep clear of them.
  const grid = village ? [] : townGrid(town, c, mainAng);
  placeChurch(town, c, angles, rs, sq.w, r);
  sideLanes(town, c, arms, r);
  squareSides(town, c, sq, r);
  // Row houses along the old town's streets, shoulder to shoulder.
  const core = R * (big ? 0.4 : 0.42);
  for (const i of grid)
    for (const side of [-1, 1]) lineSide(c, i, side, 4, Infinity, TOWN_ROW, (x, z) => (Math.hypot(x - town.x, z - town.z) / core) * 0.6, r);
  // Both sides of every street, from the square out to the fields.
  const style = village ? VILLAGE : FAUBOURG;
  const n = c.plan.streets.length;
  for (let i = first; i < n; i++) {
    if (c.plan.streets[i].width === 0 || c.lined.has(i)) continue;
    for (const side of [-1, 1]) lineSide(c, i, side, 3, Infinity, style, far, r);
  }
  edgeFarms(town, c, arms, r);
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
    if (!dry(mx, mz, s.width)) return false;
  }
  return true;
}

/** The old town: a grid of blocks of row houses around the main square, aligned with the main road. */
function townGrid(town: TownWorld, c: Ctx, ang: number): number[] {
  const big = town.size === 'city';
  const R = town.radius;
  const core = R * (big ? 0.4 : 0.42);
  const bw = big ? 88 : 72,
    bd = big ? 74 : 60;
  const sw = big ? 9 : 8;
  const ux = Math.cos(ang),
    uz = Math.sin(ang);
  const vx = -uz,
    vz = ux;
  const n = Math.ceil(core / Math.min(bw, bd)) + 1;
  const jit = (k: number, s: number) => (hashXY(k, s, 31) / 4294967296 - 0.5) * 14;
  // Old streets are neither straight-ruled nor parallel: each leans a little, and ends raggedly short of the core's edge.
  const lean = (k: number, s: number) => (hashXY(k, s, 33) / 4294967296 - 0.5) * 0.14;
  const reach = (k: number, s: number) => 0.75 + 0.3 * (hashXY(k, s, 35) / 4294967296);
  // Streets along u (at v = const) and along v (at u = const), cut to the core.
  const lines: Pt[][] = [];
  for (let j = -n; j <= n; j++) {
    const v = (j + 0.5) * bd + jit(j, 1);
    if (Math.abs(v) > core) continue;
    const half = Math.sqrt(core * core - v * v);
    const a = half * reach(j, 1),
      b = half * reach(j, 3),
      l = lean(j, 1);
    lines.push([
      { x: town.x - ux * a + vx * (v - l * a), z: town.z - uz * a + vz * (v - l * a) },
      { x: town.x + ux * b + vx * (v + l * b), z: town.z + uz * b + vz * (v + l * b) },
    ]);
  }
  for (let i = -n; i <= n; i++) {
    const u = (i + 0.5) * bw + jit(i, 2);
    if (Math.abs(u) > core) continue;
    const half = Math.sqrt(core * core - u * u);
    const a = half * reach(i, 2),
      b = half * reach(i, 4),
      l = lean(i, 2);
    lines.push([
      { x: town.x + ux * (u - l * a) - vx * a, z: town.z + uz * (u - l * a) - vz * a },
      { x: town.x + ux * (u + l * b) + vx * b, z: town.z + uz * (u + l * b) + vz * b },
    ]);
  }
  const idx: number[] = [];
  for (const pts of lines) {
    const w = walker(pts);
    const fine: Pt[] = [];
    for (let s = 0; s <= w.len; s += 20) fine.push(w.at(s));
    fine.push(pts[1]);
    idx.push(addStreet(c, { pts: fine, width: sw, network: false, paved: true }));
  }
  for (const i of idx) c.lined.add(i);
  return idx;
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

function placeFarms(x0: number, z0: number, c: Ctx): void {
  const roads = roadNetwork();
  for (let fx = Math.floor(x0 / FC); fx * FC < x0 + TILE; fx++)
    for (let fz = Math.floor(z0 / FC); fz * FC < z0 + TILE; fz++) {
      const h = hashXY(fx, fz, 77);
      if (h % 100 > 55) continue;
      const r = rng(h);
      const x = (fx + 0.15 + r() * 0.7) * FC;
      const z = (fz + 0.15 + r() * 0.7) * FC;
      if (x < x0 || x >= x0 + TILE || z < z0 || z >= z0 + TILE) continue;
      if (coastDistance(x, z) < 300) continue;
      if (townDensityAt(x, z) > 0.05 || forestDensityAt(x, z) > 0.3) continue;
      const rq = riverQuery(x, z, 150);
      if (rq.river && rq.distance < 120) continue;
      // The nearest road, for the farm's gate and track.
      let best = Infinity,
        bx = 0,
        bz = 0;
      for (const road of roads)
        for (let i = 0; i < road.points.length - 1; i++) {
          const a = road.points[i],
            b = road.points[i + 1];
          if (
            Math.min(a.x, b.x) > x + 1500 ||
            Math.max(a.x, b.x) < x - 1500 ||
            Math.min(a.z, b.z) > z + 1500 ||
            Math.max(a.z, b.z) < z - 1500
          )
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
      if (best < 45) continue; // on the road
      const rot = best < 1500 ? Math.atan2(x - bx, z - bz) + (r() - 0.5) * 0.3 : r() * Math.PI * 2;
      if (!farmstead(c, x, z, rot, r)) continue;
      if (best < 900) {
        // The track from the gate to the road.
        const gx = x - Math.sin(rot) * 30,
          gz = z - Math.cos(rot) * 30;
        const len = Math.hypot(gx - bx, gz - bz);
        if (len > 10) {
          const track = bentLane(gx, gz, Math.atan2(bz - gz, bx - gx), len, r, 0.15);
          track[track.length - 1] = { x: bx, z: bz };
          const s: Street = { pts: track, width: 3, network: false, paved: false };
          if (laneClear(c, s)) addStreet(c, s);
        }
      }
    }
}

/** Everything placed in the tile centred on (cx, cz), before packing. */
export function planTownTile(cx: number, cz: number, date: string, buildingDistance: number): TownPlan {
  const x0 = cx - TILE / 2;
  const z0 = cz - TILE / 2;
  const plan: TownPlan = { houses: [], churches: [], streets: [], squares: [], hedges: [], trees: [] };
  const c: Ctx = {
    front: frontOn(date),
    ground: new Ground(),
    plan,
    density: buildingDistance < 12_000 ? 0.45 : 1,
    north: 0,
    lined: new Set(),
  };
  // Towns whose centre lies in this tile; the larger first, so a village beside a town fits around it.
  const here = TOWNS_WORLD.filter((t) => t.x >= x0 && t.x < x0 + TILE && t.z >= z0 && t.z < z0 + TILE).sort((a, b) => b.radius - a.radius);
  for (const town of here) {
    c.north = Math.min(1, Math.max(0, (50.3 - town.z / 111_200 - 50.45) / 0.25));
    placeTown(town, c);
  }
  c.north = Math.min(1, Math.max(0, (50.3 - cz / 111_200 - 50.45) / 0.25));
  placeFarms(x0, z0, c);
  // Garden hedges and trees go where nothing else stands.
  const clearOf = (x: number, z: number, rot: number, w: number, d: number) =>
    c.ground.clear(boxOf(x, z, rot, w, d), 0.3, 0.5) && dry(x, z, 3);
  plan.hedges = plan.hedges.filter((g) => g.len > 2 && clearOf(g.x, g.z, g.rot, g.t, g.len));
  plan.trees = plan.trees.filter((g) => clearOf(g.x, g.z, 0, 2.5, 2.5));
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
  const quads: { m: Matrix4; col: Color }[] = [];
  const xa = new Vector3(),
    ya = new Vector3(),
    za = new Vector3();
  const quad = (ax: number, az: number, bx: number, bz: number, width: number, col: Color) => {
    const ay = terrainHeightAt(ax, az) + 0.12,
      by = terrainHeightAt(bx, bz) + 0.12;
    za.set(bx - ax, by - ay, bz - az);
    const len = za.length();
    if (len < 0.1) return;
    za.divideScalar(len);
    xa.set(za.z, 0, -za.x).normalize();
    ya.crossVectors(za, xa).normalize();
    const m = new Matrix4().makeBasis(xa.multiplyScalar(width), ya, za.clone().multiplyScalar(len + 0.6));
    m.setPosition((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    quads.push({ m, col });
  };
  for (const s of plan.streets) {
    if (s.network || s.width === 0) continue;
    const w = walker(s.pts);
    const steps = Math.max(1, Math.ceil(w.len / LANE_STEP));
    const tone = s.paved ? LANE_COBBLE : LANE_EARTH;
    for (let k = 0; k < steps; k++) {
      const a = w.at((k / steps) * w.len),
        b = w.at(((k + 1) / steps) * w.len);
      quad(a.x, a.z, b.x, b.z, s.width, tone[k % tone.length]);
    }
  }
  for (const q of plan.squares) {
    // Strips across the square, so it follows the ground.
    const ux = Math.sin(q.rot),
      uz = Math.cos(q.rot);
    const n = Math.max(1, Math.ceil(q.d / LANE_STEP));
    for (let k = 0; k < n; k++) {
      const v0 = -q.d / 2 + (k / n) * q.d,
        v1 = -q.d / 2 + ((k + 1) / n) * q.d;
      quad(q.x + ux * v0, q.z + uz * v0, q.x + ux * v1, q.z + uz * v1, q.w, LANE_COBBLE[k % 3]);
    }
  }
  const out: InstanceSet = { m: new Float32Array(quads.length * 16), c: new Float32Array(quads.length * 3), n: quads.length };
  quads.forEach((q, i) => {
    q.m.toArray(out.m, i * 16);
    paint(out, i, q.col, 1);
  });
  return out;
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
  // Gardens near the line are churned up with the houses.
  const churned = (g: GardenItem) => hashXY(g.x * 3, g.z * 3, 41) / 4294967296 < ruinChance(front, g.x, g.z);
  const hedgeTone = HEDGE_TONE[season].map((x) => new Color(x));
  const fruitTone = FRUIT_TONE[season].map((x) => new Color(x));
  const hedgesIn = plan.hedges.filter((g) => !churned(g));
  const treesIn = plan.trees.filter((g) => !churned(g));
  const hedges = set(hedgesIn.length, true);
  hedgesIn.forEach((g, i) => {
    q.setFromAxisAngle(up, g.rot);
    m.compose(pos.set(g.x, terrainHeightAt(g.x, g.z) - 0.2, g.z), q, scl.set(g.t, g.h + 0.2, g.len)).toArray(hedges.m, i * 16);
    paint(hedges, i, hedgeTone[i % hedgeTone.length], g.shade);
  });
  const gardenTrees = set(treesIn.length, true);
  const bare = season === 'winter';
  treesIn.forEach((g, i) => {
    q.setFromAxisAngle(up, g.rot);
    const s = g.len * (bare ? 0.8 : 1);
    m.compose(pos.set(g.x, terrainHeightAt(g.x, g.z) - 0.2, g.z), q, scl.set(s, s, s)).toArray(gardenTrees.m, i * 16);
    paint(gardenTrees, i, fruitTone[i % fruitTone.length], g.shade);
  });
  return { walls, roofs, ruins, churches: ch, ruinedChurches: rch, barns, hedges, gardenTrees, lanes: packLanes(plan) };
}
