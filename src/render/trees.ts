/**
 * Instanced trees streamed in 500 m cells around the camera: woodland,
 * scattered field trees, poplar rows along roads, and shattered stumps in
 * the battle zone. Cells are generated in a worker (nearest first) and handed
 * to `SceneryBatches`, which draws each kind in each cell as its own batch:
 * detailed trees near the camera, one simple crown far away.
 */
import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  OctahedronGeometry,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Fn, attribute, dot, float, floor, fract, mix, renderGroup, screenCoordinate, uniform, vec2 } from 'three/tsl';
import { MeshStandardNodeMaterial, type Node, type NodeBuilder, type UniformNode } from 'three/webgpu';
import { terrainHeightAt } from '../world/terrain';
import { buildTreeCell, CELL, KINDS, type CellData, type Season, type TreeCellRequest } from './treeCells';
import type { QualityPreset } from './quality';
import { SceneryBatches } from './sceneryBatches';
import type { StillGroup } from './stillGroup';
import { WorkerPool } from './workerPool';
import { settle } from './nodes/settled';

const NEAR_DIST = 1300;
/** Cells in range are looked at again once the camera has moved this far, m. */
const RECHECK_M = 25;

/** The share of a bare winter crown's texels that cast a shadow. */
export const BARE_SHADOW = 0.3;

/** Interleaved gradient noise (Jimenez 2014): an even, fine dither in [0, 1) from a pixel's coordinate. */
const dither = (p: Node<'vec2'>) => fract(float(52.9829189).mul(fract(dot(floor(p), vec2(0.06711056, 0.00583715)))));

/**
 * The tree material: vertex colors, and in winter (`bare` = 1) crowns become a sparse tangle of bare twigs.
 * Alpha 0.38 where the geometry's `crown` attribute is 1, drawn with alpha-to-coverage: the multisampled
 * target keeps about that share of each crown pixel's samples, so canopies are see-through with no
 * transparency sorting. Not blended: the material stays opaque (`transparent` false), and three blends only
 * transparent materials.
 *
 * Without multisampling (presets without anti-aliasing) alpha-to-coverage does nothing, and the alpha would
 * only reach the canvas; so the alpha is 1 there, chosen when the shader is built from the target's sample
 * count, as three's own `shapeCircle` does. Three builds a separate shader for each case (RenderObject's
 * cache key carries `alphaToCoverage && currentSamples > 0`).
 *
 * Settled (nodes/settled.ts): tree batches don't move, and `bare` must be in renderGroup.
 */
export function treeMaterial(bare: UniformNode<'float', number>): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  m.name = 'trees';
  m.alphaToCoverage = true;
  settle(m);
  m.opacityNode = Fn((builder: NodeBuilder) =>
    builder.renderer.currentSamples > 0 ? mix(float(1), float(0.38), bare.mul(attribute<'float'>('crown', 'float'))) : float(1),
  )();
  return m;
}

/**
 * For the tree material's `maskShadowNode` in winter: a bare crown keeps BARE_SHADOW of its texels in the shadow
 * maps, in a fixed dither, so it casts a thin, dappled shadow, not a solid one. The maps land on whole texels, so the
 * pattern holds still on the ground. Only in winter: a discard in every tree's shadow shader would cost the rest
 * of the year for nothing.
 */
export function bareShadowMask(bare: UniformNode<'float', number>): Node<'bool'> {
  const keep = mix(float(1), float(BARE_SHADOW), bare.mul(attribute<'float'>('crown', 'float')));
  return dither(screenCoordinate.xy).lessThan(keep);
}

function paint(g: BufferGeometry, c: Color): BufferGeometry {
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(n), 1));
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

/** Vertex colours darkening toward the bottom of the crown (cheap self-shadowing). */
function paintCrown(g: BufferGeometry): BufferGeometry {
  const p = g.getAttribute('position');
  let y0 = Infinity,
    y1 = -Infinity;
  for (let i = 0; i < p.count; i++) {
    y0 = Math.min(y0, p.getY(i));
    y1 = Math.max(y1, p.getY(i));
  }
  const a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = (p.getY(i) - y0) / Math.max(1e-3, y1 - y0);
    const k = 0.55 + 0.5 * t;
    a[i * 3] = k;
    a[i * 3 + 1] = k;
    a[i * 3 + 2] = k * 0.95;
  }
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(p.count).fill(1), 1));
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

function jitterSphere(g: BufferGeometry, amount: number, seed: number): BufferGeometry {
  const p = g.getAttribute('position');
  let s = seed;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  // Jitter shared positions consistently (non-indexed geometry duplicates vertices).
  const map = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let f = map.get(k);
    if (f === undefined) map.set(k, (f = 1 + (r() - 0.5) * amount));
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f, p.getZ(i) * f);
  }
  // Keep the crown's original normals: smooth radial lighting for detailed
  // foliage, faceted for distant low-poly crowns. Recomputing on these
  // non-indexed triangles makes every near-canopy face a separate flat plane.
  return g;
}

function ni(g: BufferGeometry): BufferGeometry {
  return g.index ? g.toNonIndexed() : g;
}

const BARK = new Color('#4a3b2c');

function broadleaf(detail: boolean): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.18, 0.28, 3.2, detail ? 6 : 4).translate(0, 1.6, 0), BARK);
  const crown = paintCrown(
    jitterSphere(new IcosahedronGeometry(1, detail ? 1 : 0), 0.35, 11)
      .scale(3.2, 3.6, 3.2)
      .translate(0, 5.6, 0),
  );
  if (detail) {
    const c2 = paintCrown(jitterSphere(new IcosahedronGeometry(1, 1), 0.4, 23).scale(2.2, 2.4, 2.2).translate(1.4, 4.4, 0.6));
    return mergeGeometries([ni(trunk), ni(crown), ni(c2)]);
  }
  return mergeGeometries([ni(trunk), ni(crown)]);
}

/**
 * Four overlapping growth masses, with branches visible through crown gaps. `shadow`: the shape it casts in the
 * shadow maps instead, 96 triangles for 384 (twenty-sided lobes, a four-sided trunk, no branches), each lobe a
 * little smaller, so that it stays inside the drawn crown and no sunlit surface lies in its own shadow.
 */
function clusteredBroadleaf(shadow = false): BufferGeometry {
  const parts = shadow
    ? [paint(new CylinderGeometry(0.16, 0.26, 3.6, 4).translate(0, 1.8, 0), BARK)]
    : [
        paint(new CylinderGeometry(0.18, 0.28, 3.2, 6).translate(0, 1.6, 0), BARK),
        paint(new CylinderGeometry(0.07, 0.15, 3.2, 5).rotateZ(0.55).translate(-0.7, 3.8, 0), BARK),
        paint(new CylinderGeometry(0.06, 0.14, 3.0, 5).rotateZ(-0.6).translate(0.7, 3.7, 0), BARK),
      ];
  const lobes = [
    // radius xyz, centre xyz, jitter seed; keep the existing overall tree scale.
    [2.3, 2.7, 2.2, 0.0, 6.0, 0.0, 11],
    [2.0, 2.2, 1.9, -1.7, 4.7, 0.4, 23],
    [2.0, 2.4, 1.8, 1.6, 5.1, 0.5, 37],
    [2.1, 2.2, 1.9, 0.2, 4.8, -1.5, 53],
  ];
  for (const [sx, sy, sz, x, y, z, seed] of lobes) {
    const k = shadow ? 0.86 : 1;
    const g = shadow ? new IcosahedronGeometry(1, 0) : jitterSphere(new IcosahedronGeometry(1, 1), 0.45, seed);
    parts.push(paintCrown(g.scale(sx * k, sy * k, sz * k).translate(x, y, z)));
  }
  return mergeGeometries(parts.map(ni));
}

function poplar(detail: boolean): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.15, 0.25, 2.5, detail ? 6 : 4).translate(0, 1.25, 0), BARK);
  const crown = paintCrown(
    jitterSphere(new IcosahedronGeometry(1, detail ? 1 : 0), 0.25, 5)
      .scale(1.5, 7, 1.5)
      .translate(0, 8.5, 0),
  );
  return mergeGeometries([ni(trunk), ni(crown)]);
}

/**
 * What a detailed broadleaf or poplar casts in the shadow maps: its crowns as twenty-sided balls, 0.86 of their
 * size so they stay inside the drawn ones (no sunlit surface lies in its own shadow), on a four-sided trunk.
 */
function shadowShape(kind: 'broadleaf' | 'poplar'): BufferGeometry {
  const k = 0.86;
  const ball = (sx: number, sy: number, sz: number, x: number, y: number, z: number) =>
    ni(paintCrown(new IcosahedronGeometry(1, 0).scale(sx * k, sy * k, sz * k).translate(x, y, z)));
  if (kind === 'poplar')
    return mergeGeometries([ni(paint(new CylinderGeometry(0.15, 0.25, 3, 4).translate(0, 1.5, 0), BARK)), ball(1.5, 7, 1.5, 0, 8.5, 0)]);
  return mergeGeometries([
    ni(paint(new CylinderGeometry(0.18, 0.28, 3.6, 4).translate(0, 1.8, 0), BARK)),
    ball(3.2, 3.6, 3.2, 0, 5.6, 0),
    ball(2.2, 2.4, 2.2, 1.4, 4.4, 0.6),
  ]);
}

function stump(): BufferGeometry {
  const t = paint(new CylinderGeometry(0.07, 0.2, 1, 5).translate(0, 0.5, 0), new Color('#6e655a'));
  const b = paint(new CylinderGeometry(0.02, 0.07, 0.8, 3).rotateZ(0.7).translate(0.25, 0.75, 0), new Color('#5b5248'));
  return mergeGeometries([ni(t), ni(b)]);
}

function farTree(): BufferGeometry {
  const crown = paintCrown(new OctahedronGeometry(1, 0).scale(3.2, 4.2, 3.2).translate(0, 5, 0));
  return ni(crown);
}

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
  /** 1 in winter: crowns become a see-through tangle of twigs (alpha-to-coverage, no sorting). */
  private readonly bareUniform = uniform(0).setGroup(renderGroup); // read by a settled material
  private readonly material = treeMaterial(this.bareUniform);
  private readonly bareMask = bareShadowMask(this.bareUniform);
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
    // Near cells get detailed trees that receive shadows; far ones one simple crown for broadleaf
    // and poplar alike. Stumps are small and cheap: they keep their shape at every distance.
    const far = { geometry: farTree(), receiveShadow: false };
    const near = (geometry: BufferGeometry) => ({ geometry, receiveShadow: true });
    // In the shadow maps near trees cast a simpler shape: the near map holds every tree within 220 m, and the
    // detailed ones were most of its triangles. The far shape has no trunk, so its shadow would come loose from it.
    const cast = (geometry: BufferGeometry) => (q.shadows ? { geometry, receiveShadow: false } : null);
    this.batches = new SceneryBatches(this.material, {
      nearDistance: NEAR_DIST,
      farBlock: 4 * CELL,
      kinds: [
        {
          near: near(q.clusteredTreeCrowns ? clusteredBroadleaf() : broadleaf(true)),
          far,
          shadow: cast(q.clusteredTreeCrowns ? clusteredBroadleaf(true) : shadowShape('broadleaf')),
        },
        { near: near(poplar(true)), far, shadow: cast(shadowShape('poplar')) },
        { near: near(stump()), far: null },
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
    this.bareUniform.value = s === 'winter' ? 1 : 0;
    this.material.maskShadowNode = s === 'winter' ? this.bareMask : null;
    this.material.needsUpdate = true;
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
