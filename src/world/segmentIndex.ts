/**
 * Polyline index for fast nearest-segment queries in the XZ plane.
 * Used for front lines, rivers, coast and ridge lines.
 *
 * Signed queries use angle-weighted pseudo-normals at vertices so the sign is
 * correct even at sharp corners (salients) — see signedDistance().
 */

export interface Pt {
  x: number;
  z: number;
}

export interface NearestHit {
  /** Unsigned distance to the nearest point, m. */
  distance: number;
  /** Polyline (group) index the nearest segment belongs to. */
  line: number;
  /** Segment index within that polyline. */
  segment: number;
  /** Parameter along the segment 0..1. */
  t: number;
  /** Arc length from the polyline start to the nearest point, m. */
  along: number;
  /** +1 if the point is to the right of travel direction, -1 to the left. */
  side: number;
}

/** One polyline's nearest point (see nearestPerLine). */
export type LineHit = Pick<NearestHit, 'distance' | 'line' | 'segment' | 't'>;

interface Seg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  line: number;
  index: number;
  len: number;
  startAlong: number;
  // unit right-normal of this segment (travel direction rotated -90°)
  nx: number;
  nz: number;
  // pseudo-normals at endpoints (averaged with neighbours)
  pax: number;
  paz: number;
  pbx: number;
  pbz: number;
  // first and last column and row of cells its bounding box covers (see winsTie)
  col0: number;
  col1: number;
  row0: number;
  row1: number;
}

/**
 * A run of consecutive segments of one line, and its bounding box. The segments lie close
 * together, so halving a line again and again gives a tree of small boxes. The list holds each
 * box, then its first half with all its parts, then its second half: a search steps to the
 * next box, or past all of a box's parts when the box is too far away. The lines' trees follow
 * one another; a tree over all lines would start with boxes as big as the sector.
 */
interface Box {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** The segments, `from` up to but not including `to`. */
  from: number;
  to: number;
  /** Not halved any further. */
  leaf: boolean;
  /** Place in the list of the first box after this one that isn't part of it. */
  next: number;
}

/** Runs this short are not halved. */
const LEAF_SEGMENTS = 8;
/** Boxes are this much too big on every side (m), so rounding never rules out a segment that ties with the best. */
const BOX_PAD = 1e-3;

export class SegmentIndex {
  private readonly segs: Seg[] = [];
  private readonly boxes: Box[] = [];
  /** The nearest segment of the last `nearest` query. The next query is usually close by. */
  private last = 0;
  private readonly lineHits: { count: number; hits: LineHit[] } = { count: 0, hits: [] };
  readonly lineLengths: number[] = [];

  /** `cellSize` sets the grid that decides between equally near segments (see winsTie). */
  constructor(
    lines: Pt[][],
    private readonly cellSize = 4000,
  ) {
    lines.forEach((pts, li) => {
      let along = 0;
      const first = this.segs.length;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) continue;
        // Right of travel: rotate direction (dx,dz) by -90° in the XZ plane viewed from +Y.
        // With +X east and +Z south, travelling north (dz<0) the right-hand side is east (+x).
        const nx = -dz / len;
        const nz = dx / len;
        this.segs.push({
          ax: a.x,
          az: a.z,
          bx: b.x,
          bz: b.z,
          line: li,
          index: i,
          len,
          startAlong: along,
          nx,
          nz,
          pax: nx,
          paz: nz,
          pbx: nx,
          pbz: nz,
          col0: Math.floor(Math.min(a.x, b.x) / cellSize),
          col1: Math.floor(Math.max(a.x, b.x) / cellSize),
          row0: Math.floor(Math.min(a.z, b.z) / cellSize),
          row1: Math.floor(Math.max(a.z, b.z) / cellSize),
        });
        along += len;
      }
      this.lineLengths[li] = along;
      // Pseudo-normals at shared vertices.
      for (let s = first; s < this.segs.length - 1; s++) {
        const cur = this.segs[s];
        const nxt = this.segs[s + 1];
        if (nxt.line !== cur.line) continue;
        let px = cur.nx + nxt.nx;
        let pz = cur.nz + nxt.nz;
        const pl = Math.hypot(px, pz) || 1;
        px /= pl;
        pz /= pl;
        cur.pbx = px;
        cur.pbz = pz;
        nxt.pax = px;
        nxt.paz = pz;
      }
      if (this.segs.length > first) this.addBox(first, this.segs.length);
    });
  }

  /** Add the box round segments `from` to `to` - 1, and its parts. */
  private addBox(from: number, to: number): void {
    const box: Box = {
      minX: Infinity,
      maxX: -Infinity,
      minZ: Infinity,
      maxZ: -Infinity,
      from,
      to,
      leaf: to - from <= LEAF_SEGMENTS,
      next: 0,
    };
    for (let i = from; i < to; i++) {
      const s = this.segs[i];
      box.minX = Math.min(box.minX, s.ax - BOX_PAD, s.bx - BOX_PAD);
      box.maxX = Math.max(box.maxX, s.ax + BOX_PAD, s.bx + BOX_PAD);
      box.minZ = Math.min(box.minZ, s.az - BOX_PAD, s.bz - BOX_PAD);
      box.maxZ = Math.max(box.maxZ, s.az + BOX_PAD, s.bz + BOX_PAD);
    }
    this.boxes.push(box);
    if (!box.leaf) {
      const mid = (from + to) >> 1;
      this.addBox(from, mid);
      this.addBox(mid, to);
    }
    box.next = this.boxes.length;
  }

  /** The next run to look at for segments within `reach` of (x, z): its place in the list, from `i` on, or -1. */
  private nextRun(i: number, x: number, z: number, reach: number): number {
    const reach2 = reach * reach;
    while (i < this.boxes.length) {
      const b = this.boxes[i];
      const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
      const dz = z < b.minZ ? b.minZ - z : z > b.maxZ ? z - b.maxZ : 0;
      if (dx * dx + dz * dz > reach2) i = b.next;
      else if (b.leaf) return i;
      else i++;
    }
    return -1;
  }

  /** Where along segment `si` (0..1) its nearest point to (x, z) lies. */
  private nearestT(si: number, x: number, z: number): number {
    const s = this.segs[si];
    const t = ((x - s.ax) * (s.bx - s.ax) + (z - s.az) * (s.bz - s.az)) / (s.len * s.len);
    return t < 0 ? 0 : t > 1 ? 1 : t;
  }

  /** Distance from (x, z) to the point `t` along segment `si`. */
  private distanceAt(si: number, t: number, x: number, z: number): number {
    const s = this.segs[si];
    const px = s.ax + (s.bx - s.ax) * t - x;
    const pz = s.az + (s.bz - s.az) * t - z;
    return Math.sqrt(px * px + pz * pz);
  }

  /**
   * Whether segment `a` wins a tie with `b`. Ties are common, because a corner is the nearest
   * point of both its segments. Callers interpolate along the segment they get, so the choice
   * must not depend on where the search began. The winner is the first one met going through
   * the cells from (col, row) up, column by column; within a cell, the lower index.
   */
  private winsTie(a: number, b: number, col: number, row: number): boolean {
    const p = this.segs[a];
    const q = this.segs[b];
    return (Math.max(col, p.col0) - Math.max(col, q.col0) || Math.max(row, p.row0) - Math.max(row, q.row0) || a - b) < 0;
  }

  /** `winsTie` going through the cells in square rings outward from (x, z). */
  private winsTieOutward(a: number, b: number, x: number, z: number): boolean {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const ring = (s: Seg) => Math.max(0, s.col0 - cx, cx - s.col1, s.row0 - cz, cz - s.row1);
    const ra = ring(this.segs[a]);
    const rb = ring(this.segs[b]);
    return ra === rb ? this.winsTie(a, b, cx - ra, cz - ra) : ra < rb;
  }

  /**
   * Nearest segment to (x, z). `maxDistance` caps the search (returns
   * distance = Infinity when nothing is that close).
   */
  nearest(x: number, z: number, maxDistance = Infinity, out?: NearestHit): NearestHit {
    const hit = out ?? { distance: Infinity, line: -1, segment: -1, t: 0, along: 0, side: 1 };
    hit.distance = Infinity;
    hit.line = -1;
    if (this.segs.length === 0) return hit;
    // The answer is no farther than the last query's segment, which rules out most boxes at once.
    let best = Math.min(maxDistance, this.distanceAt(this.last, this.nearestT(this.last, x, z), x, z) + BOX_PAD);
    let bestSeg = -1;
    let bestT = 0;
    for (let run = this.nextRun(0, x, z, best); run >= 0; run = this.nextRun(run + 1, x, z, best))
      for (let si = this.boxes[run].from; si < this.boxes[run].to; si++) {
        const t = this.nearestT(si, x, z);
        const d = this.distanceAt(si, t, x, z);
        if (d < best || (d === best && bestSeg >= 0 && this.winsTieOutward(si, bestSeg, x, z))) {
          best = d;
          bestSeg = si;
          bestT = t;
        }
      }
    if (bestSeg < 0) return hit;
    this.last = bestSeg;
    const s = this.segs[bestSeg];
    hit.distance = best;
    hit.line = s.line;
    hit.segment = s.index;
    hit.t = bestT;
    hit.along = s.startAlong + s.len * bestT;
    const qx = s.ax + (s.bx - s.ax) * bestT;
    const qz = s.az + (s.bz - s.az) * bestT;
    let nx = s.nx;
    let nz = s.nz;
    if (bestT <= 1e-9) {
      nx = s.pax;
      nz = s.paz;
    } else if (bestT >= 1 - 1e-9) {
      nx = s.pbx;
      nz = s.pbz;
    }
    hit.side = (x - qx) * nx + (z - qz) * nz >= 0 ? 1 : -1;
    return hit;
  }

  /**
   * The nearest point on every polyline closer than `maxDistance`, one entry per line in line
   * order. Entries are reused by the next call; `count` says how many are valid.
   */
  nearestPerLine(x: number, z: number, maxDistance: number): { count: number; hits: LineHit[] } {
    const out = this.lineHits;
    const col = Math.floor((x - maxDistance) / this.cellSize);
    const row = Math.floor((z - maxDistance) / this.cellSize);
    let hit: LineHit | undefined;
    let hitSeg = -1;
    out.count = 0;
    for (let run = this.nextRun(0, x, z, maxDistance); run >= 0; run = this.nextRun(run + 1, x, z, maxDistance))
      for (let si = this.boxes[run].from; si < this.boxes[run].to; si++) {
        const t = this.nearestT(si, x, z);
        const d = this.distanceAt(si, t, x, z);
        if (!(d < maxDistance)) continue;
        // Segments come line by line, so only the latest entry can be this line's.
        const { line, index } = this.segs[si];
        if (!hit || hit.line !== line) hit = out.hits[out.count++] ??= { distance: 0, line: 0, segment: 0, t: 0 };
        else if (d > hit.distance || (d === hit.distance && !this.winsTie(si, hitSeg, col, row))) continue;
        hit.distance = d;
        hit.line = line;
        hit.segment = index;
        hit.t = t;
        hitSeg = si;
      }
    return out;
  }

  /** Distance positive on the right-hand side of travel, negative on the left. */
  signedDistance(x: number, z: number, maxDistance = Infinity): number {
    const h = this.nearest(x, z, maxDistance, scratch);
    return h.distance * h.side;
  }
}

const scratch: NearestHit = { distance: 0, line: 0, segment: 0, t: 0, along: 0, side: 1 };

/** Resample a polyline to `n` points evenly spaced by arc length. */
export function resamplePolyline(pts: Pt[], n: number): Pt[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const total = cum[cum.length - 1];
  const out: Pt[] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    while (j < pts.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const t = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    out.push({ x: pts[j].x + (pts[j + 1].x - pts[j].x) * t, z: pts[j].z + (pts[j + 1].z - pts[j].z) * t });
  }
  return out;
}

/** Chaikin corner-cutting smoothing (keeps endpoints). */
export function smoothPolyline(pts: Pt[], iterations = 2): Pt[] {
  let p = pts;
  for (let it = 0; it < iterations; it++) {
    const q: Pt[] = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      q.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 });
      q.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}

/** Even-odd point-in-polygon test in XZ. */
export function pointInPolygon(x: number, z: number, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}
