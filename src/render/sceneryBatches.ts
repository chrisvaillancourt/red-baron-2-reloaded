/**
 * One shared way to draw anything placed in large numbers: trees now, later towns and hedgerows.
 *
 * A layer hands over a cell once, with the packed instance matrices (16 floats each) and colours
 * (3 floats each) of every kind of object in it, and may take it away again. It never touches a mesh.
 * Here each kind in each cell becomes one `InstancedMesh` that draws straight from the cell's own
 * arrays: nothing is copied, and the buffers are uploaded to the graphics card once, the first time the
 * cell is drawn. Each has a bounding sphere, so three leaves it out of every view it isn't in, the
 * camera's or a shadow map's. `view()` draws each cell near or far by its distance, and hides the
 * cells beyond the draw radius; for objects that don't move nothing is worked out again in a frame.
 * Near cells draw their own meshes. Far cells are drawn together in squares (`farBlock`), one mesh for
 * each far shape, copied from their arrays when one of the square's cells comes, goes or changes shape:
 * fewer draw calls where every object is far, at the cost of that copy and its upload.
 *
 * Every cell's meshes share the layer's material (or their shape's own) and all have instance colours: one material drawn
 * both with and without them makes three re-derive its shader for every draw. Hidden, empty stand-ins
 * of each shape are kept from the start, so that warming up the shaders (`prewarm.ts`) finds them
 * before any cell has come. They are all it draws there: the hidden meshes of the cells use the same
 * programs, and drawing them would upload buffers that may never be needed.
 *
 * Taking a cell away frees its GPU buffers; `dispose()` frees everything, the shapes' geometry too.
 */
import { InstancedBufferAttribute, InstancedMesh, Sphere, Vector3, type BufferGeometry, type Material } from 'three';
import { instancedStandIns, warmsWithStandIns } from './prewarm';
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
  /** Drawn with this material instead of the layer's, such as trees standing in a hedge. */
  material?: Material;
}

export interface BatchKind {
  near: BatchShape;
  /**
   * Cast in the sun's shadow maps in place of the near shape, or null to cast the near shape itself. A simpler
   * shape fits inside the near one, so a surface never sits in its own shadow. It is a second mesh on
   * `SHADOW_ONLY_LAYER`, sharing the near mesh's instance buffers, and the near mesh is marked `castsThroughProxy`
   * so that the shadow maps leave it out (sunShadows.ts). A kind whose `far` is null casts it from its far blocks too.
   */
  shadow?: BatchShape | null;
  /** Drawn beyond the near distance; null to keep the near shape at every distance. */
  far: BatchShape | null;
}

export interface SceneryBatchOptions {
  kinds: readonly BatchKind[];
  /** Cells nearer than this, m, get the near shapes. */
  nearDistance: number;
  /**
   * Far cells are drawn together in squares this wide, m, one mesh for each far shape, made from copies
   * of their arrays whenever a cell in the square comes, goes or changes shape. Fewer draws: at 1,500 m
   * every tree is far, and a mesh for each cell and kind cost the main thread more than it saved.
   */
  farBlock: number;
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
  /** Its stand-in in the shadow maps, if its kind has one. */
  shadow: InstancedMesh | null;
  kind: BatchKind;
  set: PlacedSet;
}

interface Cell {
  cx: number;
  cz: number;
  batches: Batch[];
  /** What the last view chose: 0 hidden, 1 near, 2 far. */
  state: number;
  /** The far block it belongs to. */
  block: Block;
}

/** Far cells in one square, drawn together: one mesh for each far shape. */
interface Block {
  key: string;
  /** Its cells that are far now. */
  far: Set<Cell>;
  meshes: InstancedMesh[];
  changed: boolean;
  /** How many cells it holds, far or not. */
  cells: number;
}

/** The layer of meshes drawn only into shadow maps: the sun's shadow cameras see it, no other camera does. */
export const SHADOW_ONLY_LAYER = 5;

const HIDDEN = 0;
const NEAR = 1;
const FAR = 2;

const tmpCenter = new Vector3();

export class SceneryBatches {
  readonly group = new StillGroup('scenery-batches');
  private readonly cells = new Map<string, Cell>();
  private readonly blocks = new Map<string, Block>();
  private readonly changed: Block[] = [];
  private readonly standIns: InstancedMesh[] = [];
  private last: BatchView = { x: Infinity, z: Infinity, lift: 0, drawRadius: 0 };
  /** The objects drawn in range after the last view or change (before frustum culling). */
  shownCount = 0;

  constructor(
    private readonly material: Material,
    private readonly opts: SceneryBatchOptions,
  ) {
    warmsWithStandIns(this.group, this.standIns);
    const seen = new Set<string>();
    for (const k of opts.kinds)
      for (const s of [k.near, k.far, k.shadow ?? null]) {
        if (!s || seen.has(shapeKey(s))) continue;
        seen.add(shapeKey(s));
        for (const m of instancedStandIns(s.geometry, s.material ?? (s === k.shadow ? k.near.material : undefined) ?? material, {
          receiveShadow: s.receiveShadow,
          colors: true,
        })) {
          if (s === k.shadow) m.layers.set(SHADOW_ONLY_LAYER);
          this.standIns.push(m);
          this.group.add(m);
        }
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
    this.drop(cell.key);
    const b = this.opts.farBlock;
    const bk = `${Math.floor(cell.cx / b)},${Math.floor(cell.cz / b)}`;
    let block = this.blocks.get(bk);
    if (!block) this.blocks.set(bk, (block = { key: bk, far: new Set(), meshes: [], changed: false, cells: 0 }));
    block.cells++;
    const c: Cell = { cx: cell.cx, cz: cell.cz, batches: [], state: HIDDEN, block };
    cell.kinds.forEach((set, k) => {
      if (!set.n) return;
      const kind = this.opts.kinds[k];
      const mesh = new InstancedMesh(kind.near.geometry, kind.near.material ?? this.material, 0);
      mesh.instanceMatrix = new InstancedBufferAttribute(set.m, 16);
      mesh.instanceColor = new InstancedBufferAttribute(set.c, 3);
      mesh.count = set.n;
      mesh.boundingSphere = boundsOf([set], [kind.near, kind.far]);
      mesh.receiveShadow = kind.near.receiveShadow;
      mesh.visible = false;
      mesh.name = `${cell.key}:${k}`;
      let shadow: InstancedMesh | null = null;
      if (kind.shadow) {
        shadow = new InstancedMesh(kind.shadow.geometry, kind.shadow.material ?? kind.near.material ?? this.material, 0);
        shadow.instanceMatrix = mesh.instanceMatrix;
        shadow.instanceColor = mesh.instanceColor;
        shadow.count = set.n;
        shadow.boundingSphere = mesh.boundingSphere;
        shadow.layers.set(SHADOW_ONLY_LAYER);
        shadow.visible = false;
        shadow.name = `${cell.key}:${k}:shadow`;
        mesh.userData.castsThroughProxy = true;
      }
      c.batches.push({ mesh, shadow, kind, set });
    });
    this.cells.set(cell.key, c);
    if (c.batches.length) this.group.add(...c.batches.flatMap((x) => (x.shadow ? [x.mesh, x.shadow] : [x.mesh])));
    this.place(c);
    this.rebuild();
  }

  /** Stop drawing a cell and free its GPU buffers. */
  remove(key: string): void {
    this.drop(key);
    this.rebuild();
  }

  private drop(key: string): void {
    const c = this.cells.get(key);
    if (!c) return;
    this.cells.delete(key);
    // A far cell leaving changes its square (setState marks it); any other leaves it as it is.
    this.setState(c, HIDDEN);
    c.block.cells--;
    if (!c.block.cells && !c.block.changed) this.blocks.delete(c.block.key);
    for (const b of c.batches) {
      this.group.remove(b.mesh);
      b.mesh.dispose();
      if (b.shadow) {
        this.group.remove(b.shadow);
        b.shadow.dispose();
      }
    }
  }

  clear(): void {
    for (const key of this.cells.keys()) this.drop(key); // Deleting while iterating a Map is safe.
    this.rebuild();
  }

  /** The cells' keys and centres, for choosing which to drop. */
  *entries(): IterableIterator<[string, { cx: number; cz: number }]> {
    yield* this.cells;
  }

  /** Give every cell its shapes for a camera here. Cheap: a distance per cell, and changes only where the choice does. */
  view(v: BatchView): void {
    this.last = { ...v };
    for (const c of this.cells.values()) this.place(c);
    this.rebuild();
  }

  private place(c: Cell): void {
    const v = this.last;
    const d = Math.hypot(c.cx - v.x, c.cz - v.z, v.lift);
    this.setState(c, d > v.drawRadius ? HIDDEN : d < this.opts.nearDistance ? NEAR : FAR);
  }

  private setState(c: Cell, state: number): void {
    if (state === c.state) return;
    const n = c.batches.reduce((a, b) => a + b.set.n, 0);
    if (c.state !== HIDDEN) this.shownCount -= n;
    if (state !== HIDDEN) this.shownCount += n;
    if ((c.state === FAR) !== (state === FAR)) {
      if (state === FAR) c.block.far.add(c);
      else c.block.far.delete(c);
      if (!c.block.changed) {
        c.block.changed = true;
        this.changed.push(c.block);
      }
    }
    for (const b of c.batches) {
      b.mesh.visible = state === NEAR;
      if (b.shadow) b.shadow.visible = state === NEAR;
    }
    c.state = state;
  }

  /** Draw each changed block's far cells again: one mesh for each far shape, from copies of their arrays. */
  private rebuild(): void {
    for (const block of this.changed) {
      block.changed = false;
      for (const m of block.meshes) {
        this.group.remove(m);
        m.dispose();
      }
      block.meshes = [];
      const byShape = new Map<string, { shape: BatchShape; shadow: BatchShape | null; sets: PlacedSet[] }>();
      for (const c of block.far)
        for (const b of c.batches) {
          const shape = b.kind.far ?? b.kind.near;
          // A kind that keeps its near shape far keeps casting its shadow shape too, so its shadow doesn't change
          // at the near distance (a hedge pollard's leaf cards cast uncut in the shadow maps).
          const shadow = b.kind.far ? null : (b.kind.shadow ?? null);
          const k = shadow ? `${shapeKey(shape)}>${shapeKey(shadow)}` : shapeKey(shape);
          let e = byShape.get(k);
          if (!e) byShape.set(k, (e = { shape, shadow, sets: [] }));
          e.sets.push(b.set);
        }
      let i = 0;
      for (const { shape, shadow, sets } of byShape.values()) {
        const n = sets.reduce((a, s) => a + s.n, 0);
        const m = new Float32Array(n * 16);
        const col = new Float32Array(n * 3);
        let o = 0;
        for (const s of sets) {
          m.set(s.m.subarray(0, s.n * 16), o * 16);
          col.set(s.c.subarray(0, s.n * 3), o * 3);
          o += s.n;
        }
        const mesh = new InstancedMesh(shape.geometry, shape.material ?? this.material, 0);
        mesh.instanceMatrix = new InstancedBufferAttribute(m, 16);
        mesh.instanceColor = new InstancedBufferAttribute(col, 3);
        mesh.count = n;
        mesh.boundingSphere = boundsOf([{ m, c: col, n }], [shape]);
        mesh.receiveShadow = shape.receiveShadow;
        mesh.name = `far ${block.key}:${i++}`;
        block.meshes.push(mesh);
        if (shadow) {
          const sh = new InstancedMesh(shadow.geometry, shadow.material ?? shape.material ?? this.material, 0);
          sh.instanceMatrix = mesh.instanceMatrix;
          sh.instanceColor = mesh.instanceColor;
          sh.count = n;
          sh.boundingSphere = mesh.boundingSphere;
          sh.layers.set(SHADOW_ONLY_LAYER);
          sh.name = `${mesh.name}:shadow`;
          mesh.userData.castsThroughProxy = true;
          block.meshes.push(sh);
        }
      }
      if (block.meshes.length) this.group.add(...block.meshes);
      if (!block.cells) this.blocks.delete(block.key);
    }
    this.changed.length = 0;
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
    this.blocks.clear();
    this.shownCount = 0;
  }
}

const shapeKey = (s: BatchShape) => `${s.geometry.uuid}|${s.receiveShadow}|${s.material?.uuid ?? ''}`;

/** A sphere holding every object of the sets in any of the shapes: the box of their places, widened by the largest shape. */
function boundsOf(sets: readonly PlacedSet[], shapes: readonly (BatchShape | null)[]): Sphere {
  let reach = 0;
  for (const s of shapes) {
    if (!s) continue;
    const g = s.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    reach = Math.max(reach, g.boundingSphere!.center.length() + g.boundingSphere!.radius);
  }
  let x0 = Infinity,
    y0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity,
    z1 = -Infinity;
  for (const set of sets) {
    const m = set.m;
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
  }
  tmpCenter.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return new Sphere(tmpCenter.clone(), Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2);
}
