/**
 * Finds aircraft parts that hang in mid-air: struts, wires, legs and pipes whose ends stop
 * short of the part they should meet, pieces that touch nothing, and wing roots that stop
 * short of the fuselage. From the cockpit a 10 cm gap at a cabane strut's foot is plain to
 * see (docs/models.md "Joints").
 */
import { Box3, Mesh, Ray, Triangle, Vector3, type Object3D } from 'three';

interface Face {
  tri: Triangle;
  box: Box3;
}

/** One connected piece of a mesh, in root space. */
export interface Island {
  mesh: string;
  verts: Vector3[];
  faces: Face[];
  box: Box3;
}

export interface Loose {
  mesh: string;
  at: Vector3;
  /** Distance to the nearest other part, m. */
  gap: number;
}

/** Split a part into its connected pieces (glTF splits vertices by normal and material: weld by position). */
function islandsOf(meshes: Mesh[], name: string): Island[] {
  const welded = new Map<string, number>();
  const pts: Vector3[] = [];
  const faces: number[][] = [];
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    const weld: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      const p = new Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const key = `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)},${Math.round(p.z * 1e4)}`;
      let w = welded.get(key);
      if (w === undefined) {
        welded.set(key, (w = pts.length));
        pts.push(p);
      }
      weld.push(w);
    }
    const n = index ? index.count : pos.count;
    for (let i = 0; i < n; i += 3) faces.push([0, 1, 2].map((k) => weld[index ? index.getX(i + k) : i + k]));
  }
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (const f of faces) {
    parent[find(f[1])] = find(f[0]);
    parent[find(f[2])] = find(f[0]);
  }
  const out = new Map<number, Island>();
  pts.forEach((p, i) => {
    const r = find(i);
    let isl = out.get(r);
    if (!isl) out.set(r, (isl = { mesh: name, verts: [], faces: [], box: new Box3() }));
    isl.verts.push(p);
    isl.box.expandByPoint(p);
  });
  for (const [a, b, c] of faces) {
    const tri = new Triangle(pts[a], pts[b], pts[c]);
    if (tri.getArea() < 1e-10) continue; // slivers left by welding
    out.get(find(a))!.faces.push({ tri, box: new Box3().setFromPoints([tri.a, tri.b, tri.c]) });
  }
  return [...out.values()];
}

/** Every connected piece of a model. A multi-material part loads as a group with one mesh per material. */
export function modelIslands(root: Object3D): Island[] {
  root.updateMatrixWorld(true);
  const parts = new Map<Object3D, Mesh[]>();
  root.traverse((o) => {
    if (!(o as Mesh).isMesh) return;
    const grouped = o.parent?.type === 'Group' && o.name.startsWith(o.parent.name);
    const part = grouped ? o.parent! : o;
    parts.set(part, [...(parts.get(part) ?? []), o as Mesh]);
  });
  return [...parts].flatMap(([part, meshes]) => islandsOf(meshes, part.name));
}

const _p = new Vector3();
const _q = new Vector3();

const centroid = (vs: Vector3[]) => vs.reduce((s, v) => s.add(v), new Vector3()).divideScalar(vs.length);

/**
 * A long thin piece's ends: the centroids of its end sections, two of them where rods that
 * share a corner make a V. Null for anything stubby.
 */
function rodEnds(isl: Island): Vector3[] | null {
  let a = isl.verts[0];
  let b = a;
  for (let pass = 0; pass < 3; pass++) {
    for (const v of isl.verts) if (v.distanceToSquared(a) > b.distanceToSquared(a)) b = v;
    [a, b] = [b, a];
  }
  const len = a.distanceTo(b);
  if (len < 0.12) return null;
  const axis = b.clone().sub(a).normalize();
  const ends: Vector3[][] = [[], []];
  let radius = 0;
  for (const v of isl.verts) {
    const t = _p.copy(v).sub(a).dot(axis);
    if (t < len * 0.12) ends[0].push(v);
    if (t > len * 0.88) ends[1].push(v);
    radius = Math.max(radius, Math.sqrt(Math.max(0, v.distanceToSquared(a) - t * t)));
  }
  if (radius > len * 0.35) return null;
  return ends.flatMap((vs) => {
    const near = vs.filter((v) => v.distanceTo(vs[0]) < 0.12);
    const far = vs.filter((v) => !near.includes(v));
    return far.length ? [centroid(near), centroid(far)] : [centroid(near)];
  });
}

const AXES = ['x', 'y'] as const;
/** A buried end has skin this close on one side... */
const BURIED_NEAR = 0.08;
/** ...and the same part's skin again within this on the other. */
const BURIED_FAR = 2;

/** A ray straight through a shared edge can miss both faces, and joints sit on spar and panel lines: probe a hair to one side. */
const NUDGE = new Vector3(0.0011, 0.0013, 0.0017);

/** Whether a point is just inside a closed part: its skin is near on one side and there again on the other. */
function buriedIn(at: Vector3, isl: Island): boolean {
  if (!isl.box.containsPoint(at)) return false;
  const p = at.clone().add(NUDGE);
  const ray = new Ray(p);
  for (const axis of AXES) {
    const other = axis === 'x' ? 'y' : 'x';
    const hits = [Infinity, Infinity];
    for (const { tri, box } of isl.faces) {
      if (p.z < box.min.z || p.z > box.max.z || p[other] < box.min[other] || p[other] > box.max[other]) continue;
      for (const k of [0, 1]) {
        ray.direction.set(0, 0, 0)[axis] = k ? 1 : -1;
        if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, _p)) hits[k] = Math.min(hits[k], _p.distanceTo(p));
      }
    }
    if (Math.min(...hits) <= BURIED_NEAR && Math.max(...hits) <= BURIED_FAR) return true;
  }
  return false;
}

function gapAt(p: Vector3, islands: Island[], self: Island, tolerance: number): number {
  const others = islands.filter((o) => o !== self);
  const near = others.filter((o) => o.box.distanceToPoint(p) <= tolerance);
  for (const o of near)
    for (const { tri, box } of o.faces)
      if (box.distanceToPoint(p) <= tolerance && tri.closestPointToPoint(p, _p).distanceTo(p) <= tolerance) return 0;
  if (near.some((o) => buriedIn(p, o))) return 0;
  let gap = Infinity;
  for (const o of others) for (const { tri } of o.faces) gap = Math.min(gap, tri.closestPointToPoint(p, _p).distanceTo(p));
  return gap;
}

/** Ends of the long thin pieces of `meshes` that stop more than `tolerance` short of any other part. */
export function looseEnds(islands: Island[], meshes: RegExp, tolerance = 0.012): Loose[] {
  const out: Loose[] = [];
  for (const isl of islands) {
    if (!meshes.test(isl.mesh)) continue;
    for (const at of rodEnds(isl) ?? []) {
      const gap = gapAt(at, islands, isl, tolerance);
      if (gap > 0) out.push({ mesh: isl.mesh, at, gap });
    }
  }
  return out;
}

/** Whether an edge of one piece passes through a face of the other. */
function pierces(a: Face[], b: Face[]): boolean {
  const ray = new Ray();
  for (const { tri: s, box } of a) {
    const cut = b.filter((f) => f.box.intersectsBox(box));
    if (cut.length === 0) continue;
    for (const [p, q] of [
      [s.a, s.b],
      [s.b, s.c],
      [s.c, s.a],
    ]) {
      const l = p.distanceTo(q);
      if (l < 1e-6) continue;
      ray.set(p, _q.copy(q).sub(p).divideScalar(l));
      for (const { tri: t } of cut) if (ray.intersectTriangle(t.a, t.b, t.c, false, _p) && _p.distanceTo(p) <= l) return true;
    }
  }
  return false;
}

/** Pieces of `meshes` that neither touch nor cross any other part. */
export function loosePieces(islands: Island[], meshes: RegExp, tolerance = 0.012): Loose[] {
  const out: Loose[] = [];
  for (const isl of islands) {
    if (!meshes.test(isl.mesh)) continue;
    const reach = isl.box.clone().expandByScalar(tolerance);
    const near = islands.filter((o) => o !== isl && o.box.intersectsBox(reach));
    const touching = near.some((o) => {
      const faces = o.faces.filter((f) => f.box.intersectsBox(reach));
      return (
        faces.some(({ tri, box }) =>
          isl.verts.some((v) => box.distanceToPoint(v) <= tolerance && tri.closestPointToPoint(v, _p).distanceTo(v) <= tolerance),
        ) ||
        pierces(isl.faces, faces) ||
        pierces(faces, isl.faces)
      );
    });
    if (touching) continue;
    let gap = Infinity;
    for (const o of islands)
      if (o !== isl)
        for (const { tri } of o.faces) for (const v of isl.verts) gap = Math.min(gap, tri.closestPointToPoint(v, _p).distanceTo(v));
    out.push({ mesh: isl.mesh, at: isl.box.getCenter(new Vector3()), gap });
  }
  return out;
}

/**
 * The worst distance (m) by which a wing's root section stops outside the fuselage skin.
 * Roots carried through to the centre line are joined whatever the skin does.
 */
export function wingRootGap(islands: Island[], wing: RegExp): number {
  const skin = islands.filter((i) => i.mesh === 'Fuselage' || i.mesh === 'Cowling').flatMap((i) => i.faces);
  const rootOf = (i: Island) => Math.min(...i.verts.map((v) => Math.abs(v.x)));
  // A wing with an aileron is two panels; only the innermost has a root at the fuselage.
  const inner = new Map<string, Island>();
  for (const w of islands) {
    const best = inner.get(w.mesh);
    if (wing.test(w.mesh) && (!best || rootOf(w) < rootOf(best))) inner.set(w.mesh, w);
  }
  let worst = 0;
  const ray = new Ray();
  const reach = (from: Vector3, dir: number): number => {
    ray.origin.copy(from);
    ray.direction.set(dir, 0, 0);
    let d = Infinity;
    for (const { tri, box } of skin) {
      if (from.y < box.min.y || from.y > box.max.y || from.z < box.min.z || from.z > box.max.z) continue;
      if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, _p)) d = Math.min(d, _p.distanceTo(from));
    }
    return d;
  };
  for (const w of inner.values()) {
    const root = rootOf(w);
    if (root < 0.02) continue;
    // Group the root section by chord station: joined where its upper or lower skin is inside.
    const section = w.verts.filter((v) => Math.abs(v.x) <= root + 1e-3);
    for (const v of section) {
      const sgn = Math.sign(v.x);
      const station = section.filter((u) => Math.abs(u.z - v.z) < 0.02 || u === v);
      if (station.some((u) => reach(u, sgn) < Infinity)) continue;
      worst = Math.max(worst, Math.min(root, reach(v, -sgn)));
    }
  }
  return worst;
}
