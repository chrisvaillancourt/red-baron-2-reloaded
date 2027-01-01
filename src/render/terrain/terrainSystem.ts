/**
 * Streamed quadtree LOD terrain. Chunks are generated in a worker pool,
 * cached LRU, and selected each frame by distance to the camera. A chunk
 * whose children aren't ready yet keeps drawing in their place, so there are
 * never holes.
 */
import { Box3, BufferAttribute, BufferGeometry, Mesh, Sphere, Vector3, type Camera, type Material } from 'three';
import { StillGroup } from '../stillGroup';
import { WorkerPool } from '../workerPool';
import { buildChunk, buildChunkIndices, type ChunkData, type ChunkRequest } from './chunkBuilder';

const ROOT_SIZE = 262_144;
const ROOT_MIN = -ROOT_SIZE / 2;
/** Chunks are selected again once the camera has moved this far (the finest are 256 m across, on Ultra). */
const RESELECT_M = 5;

/** A square of ground in the quadtree. It stays in the tree once made, whether or not its chunk is loaded. */
interface Node {
  readonly level: number;
  readonly ix: number;
  readonly iz: number;
  readonly size: number;
  readonly cx: number;
  readonly cz: number;
  /** Its four quarters, made when it is first split. */
  children: readonly Node[] | null;
  mesh: Mesh | null;
  pending: boolean;
  /** The last pass that drew it, or something in its place. */
  lastUsed: number;
  /** When it came into use, as a rank among the nodes; 0 if it isn't. Of those last used in the same pass, the first in is the first unloaded. */
  order: number;
  /** Height range of the ground, a guess until the chunk is there. */
  minY: number;
  maxY: number;
  /** The selection pass that `distance` and `covered` were worked out in: once each, when first asked for. */
  pass: number;
  distance: number;
  covered: boolean | null;
}

function createNode(level: number, ix: number, iz: number): Node {
  const size = ROOT_SIZE / 2 ** level;
  return {
    level,
    ix,
    iz,
    size,
    cx: ROOT_MIN + (ix + 0.5) * size,
    cz: ROOT_MIN + (iz + 0.5) * size,
    children: null,
    mesh: null,
    pending: false,
    lastUsed: 0,
    order: 0,
    minY: 0,
    maxY: 200,
    pass: 0,
    distance: Infinity,
    covered: null,
  };
}

/** The whole area as a 4x4 grid of level-2 nodes, which are always loaded. */
function createRoots(): Node[] {
  const roots: Node[] = [];
  for (let ix = 0; ix < 4; ix++) for (let iz = 0; iz < 4; iz++) roots.push(createNode(2, ix, iz));
  return roots;
}

export interface TerrainOptions {
  maxLevel: number; // finest level (size = ROOT_SIZE / 2^maxLevel)
  splitFactor: number;
  maxCached: number;
  workers: number;
  /** Max view distance: nodes entirely beyond are skipped. */
  farDistance: number;
}

export class TerrainSystem {
  readonly group = new StillGroup();
  private roots = createRoots();
  /** The nodes with a mesh. */
  private loaded: Node[] = [];
  private readonly index = new BufferAttribute(buildChunkIndices(), 1);
  private readonly pool: WorkerPool<Node, ChunkRequest, ChunkData>;
  /** Chunks wanted and not yet taken by the pool. */
  private queue: Node[] = [];
  /** Counts the selection passes. */
  private pass = 0;
  /** Counts the nodes that came into use (see `Node.order`). */
  private entered = 0;
  private date: string;
  private readonly camPos = new Vector3();
  private readonly selectedAt = new Vector3(Infinity, 0, 0);
  /** A chunk has arrived or gone since the last selection. */
  private changed = true;
  private readyResolvers: (() => void)[] = [];
  /** Number of chunks currently drawn (for stats). */
  drawnCount = 0;

  constructor(
    private readonly material: Material,
    date: string,
    private readonly opts: TerrainOptions,
  ) {
    this.date = date;
    this.group.name = 'terrain';
    this.pool = new WorkerPool({
      name: 'terrain',
      workers: opts.workers,
      perWorker: 2,
      budgetMs: 6,
      spawn: () => new Worker(new URL('./chunkWorker.ts', import.meta.url), { type: 'module' }),
      begin: (n, id) => ({ id, cx: n.cx, cz: n.cz, size: n.size, date: this.date }),
      build: (r) => buildChunk(r),
      settle: (n, chunk) => this.onChunk(n, chunk),
      skip: () => {}, // It stays pending, so it isn't asked for again and a coarse chunk above it is drawn instead.
    });
  }

  setDate(date: string): void {
    if (date === this.date) return;
    this.date = date;
    this.pool.abandon();
    this.clear();
    this.changed = true;
  }

  private clear(): void {
    for (const n of this.loaded) this.dropMesh(n);
    this.loaded = [];
    this.queue = [];
    this.roots = createRoots();
  }

  /** Resolves once the currently selected view has no pending chunks. */
  whenReady(): Promise<void> {
    return new Promise((r) => this.readyResolvers.push(r));
  }

  /** Metres from the camera to the nearest point of the node. */
  private distanceTo(n: Node): number {
    if (n.pass !== this.pass) {
      n.pass = this.pass;
      n.covered = null;
      const half = n.size / 2;
      const dx = Math.max(0, Math.abs(this.camPos.x - n.cx) - half);
      const dz = Math.max(0, Math.abs(this.camPos.z - n.cz) - half);
      const dy = Math.max(0, this.camPos.y - n.maxY, n.minY - this.camPos.y);
      n.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    return n.distance;
  }

  private wantsSplit(n: Node): boolean {
    return n.level < this.opts.maxLevel && this.distanceTo(n) < n.size * this.opts.splitFactor;
  }

  /** The quarters of n, which come into use with this if they weren't. */
  private children(n: Node): readonly Node[] {
    const l = n.level + 1;
    const x = n.ix * 2;
    const z = n.iz * 2;
    n.children ??= [createNode(l, x, z), createNode(l, x + 1, z), createNode(l, x, z + 1), createNode(l, x + 1, z + 1)];
    for (const k of n.children) k.order ||= ++this.entered;
    return n.children;
  }

  private request(n: Node): void {
    if (n.mesh || n.pending) return;
    n.pending = true;
    this.queue.push(n);
  }

  /** Whether the subtree under n can be drawn fully at the desired LOD. */
  private covered(n: Node): boolean {
    const distance = this.distanceTo(n); // First: in a new pass it forgets the last answer.
    if (n.covered === null) {
      if (distance > this.opts.farDistance) n.covered = true;
      else if (this.wantsSplit(n)) n.covered = this.allCovered(this.children(n));
      else n.covered = n.mesh !== null;
    }
    return n.covered;
  }

  private allCovered(nodes: readonly Node[]): boolean {
    for (const n of nodes) if (!this.covered(n)) return false;
    return true;
  }

  private draw(n: Node): void {
    if (this.distanceTo(n) > this.opts.farDistance) return;
    n.lastUsed = this.pass;
    if (this.wantsSplit(n)) {
      const kids = this.children(n);
      for (const k of kids) this.request(k);
      if (!n.mesh || this.allCovered(kids)) {
        for (const k of kids) this.draw(k);
        return;
      }
      // Children not ready: draw this node in their place, but keep requesting
      // the whole desired subtree so it eventually becomes drawable.
      for (const k of kids) this.prefetch(k);
    } else {
      this.request(n);
      if (!n.mesh) return;
    }
    n.mesh.visible = true;
    this.drawnCount++;
  }

  private prefetch(n: Node): void {
    if (this.distanceTo(n) > this.opts.farDistance) return;
    n.lastUsed = this.pass;
    this.request(n);
    if (this.wantsSplit(n)) for (const k of this.children(n)) this.prefetch(k);
  }

  update(camera: Camera): void {
    camera.getWorldPosition(this.camPos);
    if (this.changed || this.queue.length > 0 || this.camPos.distanceToSquared(this.selectedAt) >= RESELECT_M * RESELECT_M) this.select();
    if (this.readyResolvers.length && this.pendingCount === 0) this.resolveReady();
  }

  private resolveReady(): void {
    const rs = this.readyResolvers;
    this.readyResolvers = [];
    rs.forEach((r) => r());
  }

  /**
   * Choose the chunks to draw, ask for the missing ones and drop the stale. This runs up to once a frame,
   * so it avoids allocating while nothing is missing: garbage from rescans has caused pauses in flight.
   */
  private select(): void {
    this.pass++;
    this.changed = false;
    this.selectedAt.copy(this.camPos);
    for (const n of this.loaded) n.mesh!.visible = false;
    this.drawnCount = 0;
    for (const n of this.roots) {
      this.request(n);
      this.draw(n);
    }
    if (this.queue.length > 0) this.pump();
    if (this.pass % 30 === 0) this.evict();
  }

  private pump(): void {
    // Coarse levels first, then nearest.
    this.queue = this.queue.filter((n) => {
      n.pending = n.lastUsed >= this.pass - 2;
      return n.pending;
    });
    this.queue.sort((a, b) => a.level - b.level || this.distanceTo(a) - this.distanceTo(b));
    this.queue.splice(0, this.pool.start(this.queue));
  }

  /** `n` is no longer pending: here is its chunk, or null if the next selection must ask for it again. */
  private onChunk(n: Node, d: ChunkData | null): void {
    n.pending = false;
    this.changed = true;
    if (!d) return;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(d.positions, 3));
    g.setAttribute('normal', new BufferAttribute(d.normals, 3));
    g.setAttribute('aLand', new BufferAttribute(d.land, 4));
    g.setAttribute('aFront', new BufferAttribute(d.front, 2));
    g.setIndex(this.index);
    const half = n.size / 2;
    g.boundingBox = new Box3(new Vector3(-half, d.minY - 300, -half), new Vector3(half, d.maxY, half));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new Sphere());
    const m = new Mesh(g, this.material);
    m.position.set(n.cx, 0, n.cz);
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    m.receiveShadow = true;
    m.visible = false;
    m.name = `terrain:${n.level}:${n.ix}:${n.iz}`;
    n.mesh = m;
    this.loaded.push(n);
    n.minY = d.minY;
    n.maxY = d.maxY;
    this.group.add(m);
  }

  private dropMesh(n: Node): void {
    if (!n.mesh) return;
    this.group.remove(n.mesh);
    n.mesh.geometry.dispose();
    n.mesh = null;
  }

  /** Unload the longest unused chunks over the cache limit, but none in use. */
  private evict(): void {
    const candidates = this.loaded.filter((n) => n.level > 2);
    const excess = candidates.length - this.opts.maxCached;
    if (excess <= 0) return;
    candidates.sort((a, b) => a.lastUsed - b.lastUsed || a.order - b.order);
    for (const n of candidates.slice(0, excess)) {
      if (n.lastUsed >= this.pass - 1) break;
      this.dropMesh(n);
      // As if never seen: the next time it counts as new, with its heights unknown.
      n.order = 0;
      n.minY = 0;
      n.maxY = 200;
    }
    this.loaded = this.loaded.filter((n) => n.mesh);
  }

  get pendingCount(): number {
    return this.queue.length + this.pool.inFlight;
  }

  dispose(): void {
    this.pool.dispose();
    this.clear();
    this.resolveReady();
  }
}
