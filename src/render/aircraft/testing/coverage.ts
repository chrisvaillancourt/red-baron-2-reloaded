/**
 * Openings in an aircraft's distant version: places where the detailed model covers the picture and
 * the distant one shows what is behind it. Both are drawn, flat and without light, into a small grid
 * from many directions, each with its own rule for which side of a triangle is drawn.
 */
import { Matrix4, Vector3, type Mesh, type Object3D } from 'three';
import type { DistantShape } from '../distant';

/**
 * Left out of the distant version on purpose: too thin or small to see at its size. This is a copy of `LEFT_OUT` in
 * distant.ts and must stay one: shared, a part left out there by mistake would be missing here too, and no check would see it.
 */
const SMALL_PARTS = /^(Gauge_|Wires|Guns|Gun_|Muzzle_|Pilot|Gunner|PropBlades|Bomb|Fixed_|\w*Detail(_\d+)?$)/;
/** What the detailed model draws on both sides (aircraftVisual.ts: these liveries, and the shared leather). */
const DETAILED_BOTH_SIDES = new Set(['Livery_Fuselage', 'Livery_Tail', 'Livery_Cowling', 'Leather']);

export interface Tri {
  readonly a: Vector3;
  readonly b: Vector3;
  readonly c: Vector3;
  readonly bothSides: boolean;
  /** Its mesh in the detailed model, or its source material in the distant one. */
  readonly name: string;
}

/** The detailed model's triangles in `root`'s frame, without the small parts and the glass. */
export function detailedTriangles(root: Object3D): Tri[] {
  root.updateWorldMatrix(true, true);
  const toRoot = root.matrixWorld.clone().invert();
  const out: Tri[] = [];
  const m = new Matrix4();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    for (let p: Object3D | null = mesh; p && p !== root; p = p.parent) if (SMALL_PARTS.test(p.name)) return;
    m.multiplyMatrices(toRoot, mesh.matrixWorld);
    const order = m.determinant() < 0 ? [0, 2, 1] : [0, 1, 2];
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    const index = g.getIndex();
    const count = index ? index.count : pos.count;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = Array.isArray(mesh.material) ? g.groups : [{ start: 0, count, materialIndex: 0 }];
    for (const grp of groups) {
      const name = (mats[grp.materialIndex ?? 0]?.name ?? '').replace(/\.\d+$/, '');
      if (/^(Glass|Gauge)/.test(name)) continue;
      const end = Math.min(count, grp.start + grp.count);
      for (let i = grp.start; i + 2 < end; i += 3) {
        const [a, b, c] = order.map((k) => new Vector3().fromBufferAttribute(pos, index ? index.getX(i + k) : i + k).applyMatrix4(m));
        out.push({ a, b, c, bothSides: DETAILED_BOTH_SIDES.has(name), name: mesh.name });
      }
    }
  });
  return out;
}

/** The distant shape's triangles: front faces only, as its single-sided material draws them. */
export function distantTriangles(s: DistantShape): Tri[] {
  const out: Tri[] = [];
  for (let t = 0; t < s.triangles; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(s.position, t * 9 + k * 3));
    out.push({ a, b, c, bothSides: false, name: s.sources[s.source[t]].name });
  }
  return out;
}

/** Per cell of an `n`×`n` grid over a circle of `radius` round `center`, looking along `dir`: the nearest triangle's name. */
function raster(tris: readonly Tri[], dir: Vector3, center: Vector3, radius: number, n: number): (string | null)[] {
  const d = dir.clone().normalize();
  const up = Math.abs(d.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const u = new Vector3().crossVectors(up, d).normalize();
  const v = new Vector3().crossVectors(d, u).normalize();
  const depth = new Float32Array(n * n).fill(Infinity);
  const who: (string | null)[] = new Array<string | null>(n * n).fill(null);
  const q = new Vector3();
  const e1 = new Vector3();
  const e2 = new Vector3();
  const onGrid = (p: Vector3) => {
    q.subVectors(p, center);
    return [((q.dot(u) / radius + 1) * n) / 2, ((q.dot(v) / radius + 1) * n) / 2, q.dot(d)];
  };
  for (const t of tris) {
    // Drawn from the front when its normal (counter-clockwise corners) points back at the viewer.
    const front = e1.subVectors(t.b, t.a).cross(e2.subVectors(t.c, t.a)).dot(d) < 0;
    if (!front && !t.bothSides) continue;
    const [ax, ay, az] = onGrid(t.a);
    const [bx, by, bz] = onGrid(t.b);
    const [cx, cy, cz] = onGrid(t.c);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-12) continue;
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(n - 1, Math.ceil(Math.max(ay, by, cy))); y++)
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(n - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * az + w1 * bz + w2 * cz;
        const k = y * n + x;
        if (z < depth[k]) {
          depth[k] = z;
          who[k] = t.name;
        }
      }
  }
  return who;
}

/** The six axes and eight diagonals, in the aircraft's frame (forward is -z). */
export const DIRECTIONS: readonly (readonly [string, Vector3])[] = [
  ['from above', new Vector3(0, -1, 0)],
  ['from below', new Vector3(0, 1, 0)],
  ['from ahead', new Vector3(0, 0, 1)],
  ['from behind', new Vector3(0, 0, -1)],
  ['from the left', new Vector3(1, 0, 0)],
  ['from the right', new Vector3(-1, 0, 0)],
  ...[-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => [`diagonal ${x},${y},${z}`, new Vector3(-x, -y, -z)] as const))),
];

export interface Opening {
  readonly direction: string;
  /** Cells the detailed model covers, all four neighbours too, where the distant version shows what is behind. */
  readonly cells: number;
  /** The detailed mesh seen in those cells, and how many each. */
  readonly seen: Readonly<Record<string, number>>;
}

/** Openings in the distant version from each direction, on an `n`×`n` grid over the shape's sphere. */
export function openings(detailed: readonly Tri[], distant: readonly Tri[], shape: DistantShape, n = 192): Opening[] {
  const { center, radius } = shape.sphere;
  const out: Opening[] = [];
  for (const [direction, dir] of DIRECTIONS) {
    const a = raster(detailed, dir, center, radius, n);
    const b = raster(distant, dir, center, radius, n);
    let cells = 0;
    const seen: Record<string, number> = {};
    for (let y = 1; y < n - 1; y++)
      for (let x = 1; x < n - 1; x++) {
        const k = y * n + x;
        // A cell on the outline is rounding: count only those inside the detailed model's picture.
        if (b[k] !== null || a[k] === null || !a[k - 1] || !a[k + 1] || !a[k - n] || !a[k + n]) continue;
        cells++;
        const name = a[k];
        seen[name] = (seen[name] ?? 0) + 1;
      }
    if (cells > 0) out.push({ direction, cells, seen });
  }
  return out;
}
