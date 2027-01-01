/**
 * One shared way to draw anything placed in large numbers: trees now, later towns and hedgerows.
 *
 * A layer hands over a cell once, with the packed instance matrices (16 floats each) and colours
 * (3 floats each) of every kind of object in it, and may take it away again. It never touches a mesh.
 * Here each kind in each cell becomes one `InstancedMesh` that draws straight from the cell's own
 * arrays: nothing is copied, and the buffers are uploaded to the graphics card once, the first time the
 * cell is drawn. Each has a bounding sphere, so three leaves it out of every view it isn't in, the
 * camera's or a shadow map's. `view()` gives each cell the near or far shape of its kinds by its
 * distance, and hides the cells beyond the draw radius; for objects that don't move nothing is worked
 * out again in a frame.
 *
 * Every cell's meshes share the layer's material and all have instance colours: one material drawn
 * both with and without them makes three re-derive its shader for every draw. A hidden, empty stand-in
 * of each shape is kept from the start, so that warming up the shaders (`prewarm.ts`) finds them
 * before any cell has come.
 *
 * Taking a cell away frees its GPU buffers; `dispose()` frees everything, the shapes' geometry too.
 */
import { Color, InstancedBufferAttribute, InstancedMesh, Sphere, Vector3, type BufferGeometry, type Material } from 'three';
import { StillGroup } from './stillGroup';

/** The objects of one kind in one cell. */
export interface PlacedSet {
  /** Instance matrices, 16 floats each. */
  m: Float32Array;
  /** Instance colours, 3 floats each. */
  c: Float32Array;
  n: number;
}

export interface SceneryCell {
  key: string;
  /** The cell's centre, for its distance from the camera. */
  cx: number;
  cz: number;
  /** One set per kind, in the order of `SceneryBatchOptions.kinds`. */
  kinds: readonly PlacedSet[];
}

export interface BatchShape {
  geometry: BufferGeometry;
  receiveShadow: boolean;
}

export interface BatchKind {
  near: BatchShape;
  /** Drawn beyond the near distance; null to keep the near shape at every distance. */
  far: BatchShape | null;
}

export interface SceneryBatchOptions {
  kinds: readonly BatchKind[];
  /** Cells nearer than this, m, get the near shapes. */
  nearDistance: number;
}

/** Where the cells are seen from. A cell's distance is `hypot(cx − x, cz − z, lift)`. */
export interface BatchView {
  x: number;
  z: number;
  /** Added to the distance as height: draws distant shapes from higher up. */
  lift: number;
  /** Cells farther than this, m, aren't drawn. */
  drawRadius: number;
}

interface Batch {
  mesh: InstancedMesh;
  kind: BatchKind;
}

interface Cell {
  cx: number;
  cz: number;
  batches: Batch[];
  /** What the last view chose: 0 hidden, 1 near, 2 far. */
  state: number;
}

const HIDDEN = 0;
const NEAR = 1;
const FAR = 2;

const tmpCenter = new Vector3();

export class SceneryBatches {
  readonly group = new StillGroup('scenery-batches');
  private readonly cells = new Map<string, Cell>();
  private readonly standIns: InstancedMesh[] = [];
  private last: BatchView = { x: Infinity, z: Infinity, lift: 0, drawRadius: 0 };
  /** The objects drawn in range after the last view or change (before frustum culling). */
  shownCount = 0;

  constructor(
    private readonly material: Material,
    private readonly opts: SceneryBatchOptions,
  ) {
    const seen = new Set<string>();
    for (const k of opts.kinds)
      for (const s of [k.near, k.far]) {
        if (!s || seen.has(`${s.geometry.uuid}|${s.receiveShadow}`)) continue;
        seen.add(`${s.geometry.uuid}|${s.receiveShadow}`);
        const m = new InstancedMesh(s.geometry, material, 1);
        m.setColorAt(0, new Color(1, 1, 1));
        m.count = 0;
        m.visible = false;
        m.receiveShadow = s.receiveShadow;
        m.name = 'stand-in';
        this.standIns.push(m);
        this.group.add(m);
      }
  }

  get size(): number {
    return this.cells.size;
  }

  has(key: string): boolean {
    return this.cells.has(key);
  }

  /** Take over a cell's arrays and draw them from the next frame, as the last view calls for. Replaces a cell of the same key. */
  add(cell: SceneryCell): void {
    this.remove(cell.key);
    const c: Cell = { cx: cell.cx, cz: cell.cz, batches: [], state: -1 };
    cell.kinds.forEach((set, k) => {
      if (!set.n) return;
      const kind = this.opts.kinds[k];
      const mesh = new InstancedMesh(kind.near.geometry, this.material, 0);
      mesh.instanceMatrix = new InstancedBufferAttribute(set.m, 16);
      mesh.instanceColor = new InstancedBufferAttribute(set.c, 3);
      mesh.count = set.n;
      mesh.boundingSphere = boundsOf(set, kind);
      mesh.name = `${cell.key}:${k}`;
      c.batches.push({ mesh, kind });
    });
    this.cells.set(cell.key, c);
    if (c.batches.length) this.group.add(...c.batches.map((b) => b.mesh));
    this.place(c);
  }

  /** Stop drawing a cell and free its GPU buffers. */
  remove(key: string): void {
    const c = this.cells.get(key);
    if (!c) return;
    this.cells.delete(key);
    if (c.state !== HIDDEN) for (const b of c.batches) this.shownCount -= b.mesh.count;
    for (const b of c.batches) {
      this.group.remove(b.mesh);
      b.mesh.dispose();
    }
  }

  clear(): void {
    for (const key of this.cells.keys()) this.remove(key); // Deleting while iterating a Map is safe.
  }

  /** The cells' keys and centres, for choosing which to drop. */
  *entries(): IterableIterator<[string, { cx: number; cz: number }]> {
    yield* this.cells;
  }

  /** Give every cell its shapes for a camera here. Cheap: a distance per cell, and changes only where the choice does. */
  view(v: BatchView): void {
    this.last = { ...v };
    for (const c of this.cells.values()) this.place(c);
  }

  private place(c: Cell): void {
    const v = this.last;
    const d = Math.hypot(c.cx - v.x, c.cz - v.z, v.lift);
    const state = d > v.drawRadius ? HIDDEN : d < this.opts.nearDistance ? NEAR : FAR;
    if (state === c.state) return;
    for (const { mesh, kind } of c.batches) {
      if (c.state > HIDDEN) this.shownCount -= mesh.count;
      if (state > HIDDEN) this.shownCount += mesh.count;
      mesh.visible = state !== HIDDEN;
      const shape = state === FAR && kind.far ? kind.far : kind.near;
      mesh.geometry = shape.geometry;
      mesh.receiveShadow = shape.receiveShadow;
    }
    c.state = state;
  }

  dispose(): void {
    this.clear();
    const geos = new Set<BufferGeometry>();
    for (const m of this.standIns) {
      this.group.remove(m);
      m.dispose();
      geos.add(m.geometry);
    }
    this.standIns.length = 0;
    for (const g of geos) g.dispose();
    this.shownCount = 0;
  }
}

/** A sphere holding every object of the set in either shape: the box of their places, widened by the largest shape. */
function boundsOf(set: PlacedSet, kind: BatchKind): Sphere {
  let reach = 0;
  for (const s of [kind.near, kind.far]) {
    if (!s) continue;
    const g = s.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    reach = Math.max(reach, g.boundingSphere!.center.length() + g.boundingSphere!.radius);
  }
  const m = set.m;
  let x0 = Infinity,
    y0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity,
    z1 = -Infinity;
  for (let i = 0, o = 0; i < set.n; i++, o += 16) {
    // The longest axis of the instance's scale, squared.
    const s2 = Math.max(
      m[o] * m[o] + m[o + 1] * m[o + 1] + m[o + 2] * m[o + 2],
      m[o + 4] * m[o + 4] + m[o + 5] * m[o + 5] + m[o + 6] * m[o + 6],
      m[o + 8] * m[o + 8] + m[o + 9] * m[o + 9] + m[o + 10] * m[o + 10],
    );
    const e = reach * Math.sqrt(s2);
    const x = m[o + 12],
      y = m[o + 13],
      z = m[o + 14];
    if (x - e < x0) x0 = x - e;
    if (y - e < y0) y0 = y - e;
    if (z - e < z0) z0 = z - e;
    if (x + e > x1) x1 = x + e;
    if (y + e > y1) y1 = y + e;
    if (z + e > z1) z1 = z + e;
  }
  tmpCenter.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return new Sphere(tmpCenter.clone(), Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2);
}
