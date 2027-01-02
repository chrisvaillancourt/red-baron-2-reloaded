/**
 * Hedgerows along the field edges the terrain paints with a hedge, streamed in 500 m cells around the
 * camera. Cells are built in a worker (hedgeCells.ts, nearest first) and handed to `SceneryBatches`:
 * overlapping bushy stretches near the camera, a simple mound farther out, and now and then a
 * pollard or a tall oak in the hedge, drawn with the tree layer's shapes and material (treeShapes.ts).
 * Seasons come through the instance colours, as for trees. The draw distance is the preset's
 * `hedgeRadius`; with 0 (Low) the layer builds nothing.
 */
import { Vector3, type BufferGeometry, type Material } from 'three';
import { terrainHeightAt } from '../world/terrain';
import { buildHedgeCell, HEDGE_CELL, HEDGE_KINDS, type HedgeCellData, type HedgeCellRequest } from './hedgeCells';
import { farHedgeGeometry, hedgeGeometry, hedgeShadowGeometry } from './hedgeShapes';
import {
  broadleafGeometry,
  farTreeGeometry,
  leafyShadowGeometry,
  leafyTreeGeometry,
  pollardGeometry,
  treeMaterial,
  treeShadowGeometry,
  type TreeMaterial,
} from './treeShapes';
import type { QualityPreset } from './quality';
import { settle } from './nodes/settled';
import { SceneryBatches } from './sceneryBatches';
import { SnowTopMaterial } from './snowTop';
import type { StillGroup } from './stillGroup';
import type { Season } from './treeCells';
import { WorkerPool } from './workerPool';

/** Cells nearer than this get the bushy shape, m (height above 50 m counts as distance). */
const NEAR_DIST = 450;
/** Cells in range are looked at again once the camera has moved this far, m. */
const RECHECK_M = 25;
/** Above this height the hedges are a line of pixels the terrain already paints. */
const MAX_AGL = 1800;

const NONE = { m: new Float32Array(0), c: new Float32Array(0), n: 0 };

interface MissingCell {
  key: string;
  ix: number;
  iz: number;
}

export class HedgeLayer {
  readonly group: StillGroup;
  private readonly batches: SceneryBatches;
  /** Settled: besides the camera it reads only the day's snow, which is in renderGroup. */
  private readonly material = settle(new SnowTopMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }, 0.9));
  /** Trees in the hedge are the tree layer's trees, in its material, bare in winter. */
  private readonly trees: TreeMaterial;
  private date: string;
  private season: Season = 'summer';
  private readonly checkedAt = new Vector3(Infinity, 0, 0);
  private readonly pool: WorkerPool<MissingCell, HedgeCellRequest, HedgeCellData>;
  private readonly inFlight = new Set<string>();
  /** Cells in range still waiting to be built. */
  pendingCount = 0;
  /** Those of them that get the bushy shape (within `NEAR_DIST`), which a loading screen waits for. */
  nearPendingCount = 0;
  /** Diagnostics: cells built since last read. */
  readonly perf = { built: 0 };

  constructor(
    date: string,
    private readonly q: QualityPreset,
  ) {
    this.date = date;
    this.trees = treeMaterial(q.leafyTrees);
    this.pool = new WorkerPool({
      name: 'hedges',
      // None on Low, which has no hedges.
      workers: q.hedgeRadius > 0 ? 1 : 0,
      perWorker: 3,
      budgetMs: 4,
      spawn: () => new Worker(new URL('./hedgeWorker.ts', import.meta.url), { type: 'module' }),
      begin: (c, id) => {
        this.inFlight.add(c.key);
        return { id, ix: c.ix, iz: c.iz, date: this.date, season: this.season };
      },
      build: (r) => buildHedgeCell(r.ix, r.iz, r.date, r.season),
      settle: (c, cell) => this.onCell(c.key, cell),
      skip: (c) =>
        this.onCell(c.key, {
          key: c.key,
          cx: (c.ix + 0.5) * HEDGE_CELL,
          cz: (c.iz + 0.5) * HEDGE_CELL,
          kinds: Array(HEDGE_KINDS).fill(NONE),
        }),
    });
    const tree = this.trees.material;
    // Near hedges and their trees cast a simpler shape in the sun's shadow maps (sunShadows.ts), as woods do.
    const cast = (geometry: BufferGeometry, material?: Material) => (q.shadows ? { geometry, receiveShadow: false, material } : null);
    this.batches = new SceneryBatches(this.material, {
      nearDistance: NEAR_DIST,
      farBlock: 4 * HEDGE_CELL,
      kinds: [
        {
          near: { geometry: hedgeGeometry(), receiveShadow: true },
          far: { geometry: farHedgeGeometry(), receiveShadow: false },
          shadow: cast(hedgeShadowGeometry()),
        },
        {
          near: { geometry: q.leafyTrees ? leafyTreeGeometry('pollard') : pollardGeometry(), receiveShadow: true, material: tree },
          far: null,
          shadow: cast(q.leafyTrees ? leafyShadowGeometry('pollard') : treeShadowGeometry('pollard'), tree),
        },
        {
          near: { geometry: q.leafyTrees ? leafyTreeGeometry('broadleaf') : broadleafGeometry(true), receiveShadow: true, material: tree },
          far: { geometry: farTreeGeometry(q.leafyTrees), receiveShadow: false, material: tree },
          shadow: cast(q.leafyTrees ? leafyShadowGeometry('broadleaf') : treeShadowGeometry('broadleaf'), tree),
        },
      ],
    });
    this.group = this.batches.group;
    this.group.name = 'hedges';
  }

  /** Lit materials, for renderer-wide shading such as cloud shadows. */
  litMaterials(): Material[] {
    return [this.material, this.trees.material];
  }

  setDate(date: string): void {
    if (date === this.date) return;
    this.date = date;
    this.batches.clear();
    this.invalidate();
  }

  setSeason(s: Season): void {
    if (s === this.season) return;
    this.season = s;
    this.trees.setSeason(s);
    this.batches.clear();
    this.invalidate();
  }

  private invalidate(): void {
    this.checkedAt.set(Infinity, 0, 0);
    this.pool.abandon();
  }

  private onCell(key: string, cell: HedgeCellData | null): void {
    this.inFlight.delete(key);
    if (!cell) return;
    this.batches.add(cell);
    this.perf.built++;
  }

  takePerf(): Record<string, number> {
    const p = { hedgeCellsBuilt: this.perf.built, hedges: this.batches.shownCount, hedgeCells: this.batches.size };
    this.perf.built = 0;
    return p;
  }

  update(cam: Vector3): void {
    if (this.q.hedgeRadius <= 0) return;
    if (this.pendingCount > 0 || cam.distanceToSquared(this.checkedAt) >= RECHECK_M * RECHECK_M) this.stream(cam);
  }

  private stream(cam: Vector3): void {
    this.checkedAt.copy(cam);
    const R = this.q.hedgeRadius;
    const agl = cam.y - terrainHeightAt(cam.x, cam.z);
    // Above MAX_AGL nothing is drawn or built; the painted lines carry the pattern.
    const effR = agl > MAX_AGL ? 0 : R;
    this.batches.view({ x: cam.x, z: cam.z, lift: Math.max(0, agl - 50), drawRadius: effR });
    const wanted: (MissingCell & { d: number })[] = [];
    let missing = 0,
      near = 0;
    if (effR > 0) {
      const cx = Math.floor(cam.x / HEDGE_CELL),
        cz = Math.floor(cam.z / HEDGE_CELL);
      const rc = Math.ceil(R / HEDGE_CELL);
      for (let i = -rc; i <= rc; i++)
        for (let j = -rc; j <= rc; j++) {
          const x = (cx + i + 0.5) * HEDGE_CELL,
            z = (cz + j + 0.5) * HEDGE_CELL;
          const d = Math.hypot(x - cam.x, z - cam.z, Math.max(0, agl - 50));
          if (d > effR) continue;
          const key = `${cx + i},${cz + j}`;
          if (this.batches.has(key)) continue;
          missing++;
          if (d < NEAR_DIST) near++;
          if (!this.inFlight.has(key)) wanted.push({ key, ix: cx + i, iz: cz + j, d });
        }
    }
    wanted.sort((a, b) => a.d - b.d);
    const built = this.batches.size;
    this.pool.start(wanted);
    this.pendingCount = missing - (this.batches.size - built);
    // Built on the main thread in start (no worker): near cells come first.
    this.nearPendingCount = Math.max(0, near - (this.batches.size - built));
    // Drop cells far behind.
    if (this.batches.size > 200) {
      const gone: string[] = [];
      for (const [k, c] of this.batches.entries()) if (Math.hypot(c.cx - cam.x, c.cz - cam.z) > R * 2 + HEDGE_CELL) gone.push(k);
      for (const k of gone) this.batches.remove(k);
    }
  }

  dispose(): void {
    this.pool.dispose();
    this.batches.dispose();
    this.pendingCount = 0;
    this.nearPendingCount = 0;
  }
}
