/**
 * Instanced trees streamed in 500 m cells around the camera: woodland,
 * scattered field trees, poplar rows along roads, and shattered stumps in
 * the battle zone. Cells are generated in a worker (nearest first) and handed
 * to `SceneryBatches`, which draws each kind in each cell as its own batch:
 * detailed trees near the camera, one simple crown far away.
 */
import { Vector3, type BufferGeometry, type Material } from 'three';
import { terrainHeightAt } from '../world/terrain';
import { buildTreeCell, CELL, KINDS, type CellData, type Season, type TreeCellRequest } from './treeCells';
import type { QualityPreset } from './quality';
import { SceneryBatches } from './sceneryBatches';
import type { StillGroup } from './stillGroup';
import {
  broadleafGeometry,
  leafyShadowGeometry,
  leafyTreeGeometry,
  farPoplarGeometry,
  farTreeGeometry,
  poplarGeometry,
  stumpGeometry,
  treeMaterial,
  treeShadowGeometry,
  type TreeMaterial,
} from './treeShapes';
import { WorkerPool } from './workerPool';

const NEAR_DIST = 1300;
/** Cells in range are looked at again once the camera has moved this far, m. */
const RECHECK_M = 25;

const NO_TREES = { m: new Float32Array(0), c: new Float32Array(0), n: 0 };

/** A cell in range that isn't built yet. */
interface MissingCell {
  key: string;
  ix: number;
  iz: number;
  distance: number;
}

export class TreeLayer {
  readonly group: StillGroup;
  private readonly batches: SceneryBatches;
  /** The shared tree material; in winter crowns become a see-through tangle of twigs (treeShapes.ts). */
  private readonly look: TreeMaterial;
  private readonly material: Material;
  private date: string;
  private season: Season = 'summer';
  private readonly checkedAt = new Vector3(Infinity, 0, 0);
  private readonly pool: WorkerPool<MissingCell, TreeCellRequest, CellData>;
  /** Keys of the cells the pool is building. */
  private readonly inFlight = new Set<string>();

  constructor(
    date: string,
    private readonly q: QualityPreset,
  ) {
    this.date = date;
    this.look = treeMaterial(q.leafyTrees);
    this.material = this.look.material;
    this.pool = new WorkerPool({
      name: 'trees',
      workers: 1,
      perWorker: 6,
      budgetMs: 4,
      spawn: () => new Worker(new URL('./treeWorker.ts', import.meta.url), { type: 'module' }),
      begin: (c, id) => {
        this.inFlight.add(c.key);
        return { id, ix: c.ix, iz: c.iz, date: this.date, season: this.season, density: this.q.treeDensity };
      },
      build: (r) => buildTreeCell(r.ix, r.iz, r.date, r.season, r.density),
      settle: (c, cell) => this.onCell(c.key, cell),
      skip: (c) => this.onCell(c.key, { key: c.key, cx: (c.ix + 0.5) * CELL, cz: (c.iz + 0.5) * CELL, kinds: Array(KINDS).fill(NO_TREES) }),
    });
    // Near cells get detailed trees that receive shadows; far ones one simple crown (on High a tall, narrow one for poplars,
    // so a row along a road stays a row). Stumps are small and cheap: they keep their shape at every distance.
    const far = { geometry: farTreeGeometry(q.leafyTrees), receiveShadow: false };
    const near = (geometry: BufferGeometry) => ({ geometry, receiveShadow: true });
    // In the shadow maps near trees cast a simpler shape: the near map holds every tree within 220 m, and the
    // detailed ones were most of its triangles. The far shape has no trunk, so its shadow would come loose from it.
    const cast = (geometry: BufferGeometry) => (q.shadows ? { geometry, receiveShadow: false } : null);
    const leafy = q.leafyTrees;
    this.batches = new SceneryBatches(this.material, {
      nearDistance: NEAR_DIST,
      farBlock: 4 * CELL,
      kinds: [
        {
          near: near(leafy ? leafyTreeGeometry('broadleaf') : broadleafGeometry(true)),
          far,
          shadow: cast(leafy ? leafyShadowGeometry('broadleaf') : treeShadowGeometry('broadleaf')),
        },
        {
          near: near(leafy ? leafyTreeGeometry('poplar') : poplarGeometry(true)),
          // On High a row of poplars stays tall and narrow past the switch; Low keeps one far shape, one draw fewer a block.
          far: leafy ? { geometry: farPoplarGeometry(), receiveShadow: false } : far,
          shadow: cast(leafy ? leafyShadowGeometry('poplar') : treeShadowGeometry('poplar')),
        },
        { near: near(stumpGeometry()), far: null },
      ],
    });
    this.group = this.batches.group;
    this.group.name = 'trees';
  }

  /** Lit materials, for renderer-wide shading such as cloud shadows. */
  litMaterials(): Material[] {
    return [this.material];
  }

  setDate(date: string): void {
    this.date = date;
    this.batches.clear();
    this.invalidate();
  }

  setSeason(s: Season): void {
    if (s === this.season) return;
    this.season = s;
    this.look.setSeason(s);
    this.batches.clear();
    this.invalidate();
  }

  /** Cells in range still waiting to be built (for loading screens). */
  pendingCount = 0;
  /** Diagnostics: worst build ms and counts since last read (see WorldRenderer.stats). */
  readonly perf = { buildMax: 0, built: 0 };

  takePerf(): Record<string, number> {
    const p = { ...this.perf, instances: this.batches.shownCount, cells: this.batches.size };
    this.perf.buildMax = this.perf.built = 0;
    return p;
  }

  private invalidate(): void {
    this.checkedAt.set(Infinity, 0, 0);
    this.pool.abandon();
  }

  private onCell(key: string, cell: CellData | null): void {
    this.inFlight.delete(key);
    if (!cell) return;
    // Drawn at once, in the shape the last look around called for.
    this.batches.add(cell);
    this.perf.built++;
  }

  dispose(): void {
    this.pool.dispose();
    this.batches.dispose();
    this.pendingCount = 0;
  }

  update(cam: Vector3): void {
    if (this.pendingCount > 0 || cam.distanceToSquared(this.checkedAt) >= RECHECK_M * RECHECK_M) this.stream(cam);
  }

  /** Ask for the cells in range that are missing, nearest first, choose each cell's shapes, and drop those far behind. */
  private stream(cam: Vector3): void {
    this.checkedAt.copy(cam);
    const R = this.q.treeRadius;
    let missing = 0;
    const wanted: MissingCell[] = [];
    const cx = Math.floor(cam.x / CELL),
      cz = Math.floor(cam.z / CELL);
    const rc = Math.ceil(R / CELL);
    const agl = cam.y - terrainHeightAt(cam.x, cam.z);
    // At high altitude individual trees are sub-pixel: shrink the radius.
    const effR = agl > 2500 ? R * 0.5 : R;
    // Which cells are drawn and which get the near shapes: height above 50 m counts as distance.
    this.batches.view({ x: cam.x, z: cam.z, lift: Math.max(0, agl - 50), drawRadius: effR + CELL });
    for (let i = -rc; i <= rc; i++)
      for (let j = -rc; j <= rc; j++) {
        const x = (cx + i + 0.5) * CELL,
          z = (cz + j + 0.5) * CELL;
        const d = Math.hypot(x - cam.x, z - cam.z);
        if (d > effR + CELL) continue;
        const key = `${cx + i},${cz + j}`;
        if (this.batches.has(key)) continue;
        missing++;
        if (!this.inFlight.has(key)) wanted.push({ key, ix: cx + i, iz: cz + j, distance: d });
      }
    wanted.sort((a, b) => a.distance - b.distance);
    const t0 = performance.now();
    const built = this.batches.size;
    this.pool.start(wanted);
    this.pendingCount = missing - (this.batches.size - built); // Without a worker, some are there already.
    this.perf.buildMax = Math.max(this.perf.buildMax, performance.now() - t0);
    // Evict far cells.
    if (this.batches.size > 1200) {
      const gone: string[] = [];
      for (const [k, c] of this.batches.entries()) if (Math.hypot(c.cx - cam.x, c.cz - cam.z) > R * 2) gone.push(k);
      for (const k of gone) this.batches.remove(k);
    }
  }

  /** The trees drawn in range, before frustum culling. */
  get instanceCount(): number {
    return this.batches.shownCount;
  }
}
