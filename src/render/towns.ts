/**
 * Towns, villages and scattered farms as instanced buildings, built lazily
 * in 8 km tiles around the camera. Placement (townTiles.ts) runs in a web
 * worker; buildings near the front are ruined according to the cratering
 * history (Ypres, Albert, Arras...).
 */
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FacadeMaterial, RoofTileMaterial } from './facades';
import { seasonOf } from './environment';
import { hedgeGeometry, hedgeShadowGeometry } from './hedgeShapes';
import { settle } from './nodes/settled';
import { lieOnGround } from './nodes/shared';
import type { QualityPreset } from './quality';
import { SnowTopMaterial } from './snowTop';
import { StillGroup } from './stillGroup';
import {
  leafyShadowGeometry,
  leafyTreeGeometry,
  orchardTreeGeometry,
  treeMaterial,
  treeShadowGeometry,
  type TreeMaterial,
} from './treeShapes';
import { SHADOW_ONLY_LAYER } from './sceneryBatches';
import { buildTownTile, TILE, type InstanceSet, type TownTileData, type TownTileRequest } from './townTiles';
import { instancedStandIns, warmsWithStandIns } from './prewarm';
import { WorkerPool } from './workerPool';
import { terrainHeightAt } from '../world/terrain';

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// --- geometries (unit sized, base at y = 0) ---------------------------------
export function gableRoof(): BufferGeometry {
  // Unit footprint 1x1 (x: -0.5..0.5, z: -0.5..0.5), ridge along z at height 1.
  const v = [
    // left slope (counter-clockwise seen from outside, so the normal faces up and out)
    -0.55, 0, -0.55, 0, 1, 0.55, 0, 1, -0.55, -0.55, 0, -0.55, -0.55, 0, 0.55, 0, 1, 0.55,
    // right slope
    0.55, 0, -0.55, 0, 1, 0.55, 0.55, 0, 0.55, 0.55, 0, -0.55, 0, 1, -0.55, 0, 1, 0.55,
    // gable ends
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, -0.5, -0.5, 0, -0.5, 0, 1, -0.5,
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function wallBox(): BufferGeometry {
  const g = new BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  g.deleteAttribute('uv');
  return g;
}

function colored(g: BufferGeometry, c: Color): BufferGeometry {
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = c.r;
    a[i * 3 + 1] = c.g;
    a[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  return g;
}

function ruinGeometry(): BufferGeometry {
  // Four broken walls with jagged tops, no roof, plus a rubble heap.
  const parts: BufferGeometry[] = [];
  const r = rng(99);
  const wall = (x: number, z: number, w: number, d: number) => {
    const segs = 4;
    for (let i = 0; i < segs; i++) {
      const h = 0.15 + r() * 0.75;
      const b = new BoxGeometry(w / segs, h, d);
      b.translate(x - w / 2 + (w / segs) * (i + 0.5), h / 2, z);
      parts.push(b);
    }
  };
  wall(0, -0.47, 1, 0.06);
  wall(0, 0.47, 1, 0.06);
  const side = (x: number) => {
    for (let i = 0; i < 3; i++) {
      const h = 0.1 + r() * 0.6;
      const b = new BoxGeometry(0.06, h, 1 / 3);
      b.translate(x, h / 2, -0.5 + (i + 0.5) / 3);
      parts.push(b);
    }
  };
  side(-0.47);
  side(0.47);
  const heap = new BoxGeometry(0.7, 0.18, 0.6);
  heap.translate(0.05, 0.09, 0);
  parts.push(heap);
  const g = mergeGeometries(
    parts.map((p) => {
      p.deleteAttribute('uv');
      return p;
    }),
  );
  return g;
}

/** Four-sided pyramid spire on the church tower, wound so its faces point up and out. */
export function spireGeometry(): BufferGeometry {
  const s = 3.4,
    h = 16,
    y0 = 22,
    t = y0 + h;
  const pv = [s, y0, -s, -s, y0, -s, 0, t, 0, s, y0, s, s, y0, -s, 0, t, 0, -s, y0, s, s, y0, s, 0, t, 0, -s, y0, -s, -s, y0, s, 0, t, 0];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pv, 3));
  g.computeVertexNormals();
  return g;
}

function churchGeometry(): BufferGeometry {
  const stone = new Color('#9a948a');
  const slate = new Color('#4d4f55');
  const nave = colored(wallBox().scale(10, 11, 28), stone);
  const naveRoof = colored(gableRoof().scale(10.5, 6, 28.5).translate(0, 11, 0), slate);
  const tower = colored(wallBox().scale(6, 22, 6).translate(0, 0, 16), stone);
  const spire = spireGeometry().translate(0, 0, 16);
  colored(spire, slate);
  [nave, tower].forEach((g) => g.deleteAttribute('uv'));
  return mergeGeometries([nave, naveRoof, tower, spire].map((g) => (g.index ? g.toNonIndexed() : g)));
}

// --- layer ---------------------------------------------------------------------

interface Tile {
  key: string;
  group: Group;
  /** Lanes, garden hedges and fruit trees: drawn only near the camera. */
  detail: Group;
  built: boolean;
  /** The pool is building it. */
  requested: boolean;
  cx: number;
  cz: number;
}

/** Tiles in range are looked at again once the camera has moved this far, m. */
const RECHECK_M = 40;

export class TownLayer {
  readonly group = new StillGroup();
  private readonly tiles = new Map<string, Tile>();
  private readonly wallGeo = wallBox();
  private readonly roofGeo = gableRoof();
  private readonly ruinGeo = ruinGeometry();
  private readonly churchGeo = churchGeometry();
  private readonly wallMat = new FacadeMaterial({ roughness: 0.92, metalness: 0 });
  private readonly roofMat = new RoofTileMaterial({ roughness: 0.8, metalness: 0 });
  /** Settled: besides the camera it reads only the day's snow, which is in renderGroup. The spire is too steep to hold more than a trace. */
  private readonly churchMat = settle(new SnowTopMaterial({ roughness: 0.9, vertexColors: true }, 0.9));
  /** Ruins share the wall look without windows (their walls are broken stubs). */
  private readonly ruinMat = new MeshStandardMaterial({ roughness: 0.92, metalness: 0 });
  private readonly hedgeGeo = hedgeGeometry();
  private readonly fruitGeo: BufferGeometry;
  /** What garden hedges and fruit trees cast in the sun's shadow maps in their place: a few triangles, not ~100–200. */
  private readonly hedgeShadowGeo = hedgeShadowGeometry();
  private readonly fruitShadowGeo: BufferGeometry;
  /** Fruit trees are the tree layer's trees, in its material, bare in winter. */
  private readonly fruitLook: TreeMaterial;
  private readonly laneGeo = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).deleteAttribute('uv');
  /** Hedges: shaded by their vertex colours, toned by the instance colour. */
  private readonly greenMat = settle(new SnowTopMaterial({ roughness: 0.95, metalness: 0, vertexColors: true }, 0.9));
  /** Settled: besides the camera it reads only the day's snow, which is in renderGroup. Trodden, so never white. */
  private readonly laneMat = settle(lieOnGround(new SnowTopMaterial({ roughness: 0.95, metalness: 0 }, 0.6)));

  /** Lit materials, for renderer-wide shading such as cloud shadows. */
  litMaterials(): Material[] {
    return [this.wallMat, this.roofMat, this.churchMat, this.ruinMat, this.greenMat, this.laneMat, this.fruitLook.material];
  }
  private date: string;
  /** Tile placement runs in a worker: a city tile takes longer than a frame has to spare. */
  private readonly pool: WorkerPool<Tile, TownTileRequest, TownTileData>;

  /** Tiles in range still waiting to be built. */
  pendingCount = 0;
  /**
   * Those of them with ground within the preset's `townDetailDistance` of the camera, which a loading screen waits
   * for. The rest stream in during the first seconds of flight, nearest first: a city tile takes up to 0.2 s.
   */
  nearPendingCount = 0;
  private readonly checkedAt = new Vector3(Infinity, 0, 0);
  /** Diagnostics: worst main-thread tile build/upload since last read. */
  buildMaxMs = 0;

  constructor(
    date: string,
    private readonly q: QualityPreset,
  ) {
    this.date = date;
    this.fruitGeo = q.leafyTrees ? leafyTreeGeometry('orchard') : orchardTreeGeometry();
    this.fruitShadowGeo = q.leafyTrees ? leafyShadowGeometry('orchard') : treeShadowGeometry('orchard');
    this.fruitLook = treeMaterial(q.leafyTrees);
    this.fruitLook.setSeason(seasonOf(date).name);
    this.group.name = 'towns';
    // Hidden, empty stand-ins for each way addTile draws (geometry, material, shadows, colours): warming up the
    // shaders (prewarm.ts) draws these instead of every tile, whose hidden gardens and lanes would be millions of
    // triangles, and finds every program before any tile has come.
    // Stand-ins cast as their kind does, and the shadow-only shapes sit on their layer, so that the shadow maps'
    // pipelines are warmed too.
    const standIns: InstancedMesh[] = [];
    for (const [geo, mat, shadows, colors, casts] of [
      [this.wallGeo, this.wallMat, true, true, true],
      [this.roofGeo, this.roofMat, true, true, true],
      [this.ruinGeo, this.ruinMat, true, true, true],
      [this.churchGeo, this.churchMat, false, false, true],
      [this.ruinGeo, this.ruinMat, false, true, true],
      [this.wallGeo, this.ruinMat, true, true, true],
      [this.hedgeGeo, this.greenMat, true, true, false],
      [this.fruitGeo, this.fruitLook.material, true, true, false],
      [this.laneGeo, this.laneMat, true, true, false],
      [this.hedgeShadowGeo, this.greenMat, false, true, 'proxy'],
      [this.fruitShadowGeo, this.fruitLook.material, false, true, 'proxy'],
    ] as const) {
      for (const m of instancedStandIns(geo, mat, { receiveShadow: shadows, colors })) {
        m.castShadow = casts !== false;
        if (casts === 'proxy') m.layers.set(SHADOW_ONLY_LAYER);
        standIns.push(m);
      }
    }
    this.group.add(...standIns);
    warmsWithStandIns(this.group, standIns);
    this.pool = new WorkerPool({
      name: 'towns',
      workers: 1,
      perWorker: 2,
      budgetMs: 0, // One tile a frame.
      spawn: () => new Worker(new URL('./townWorker.ts', import.meta.url), { type: 'module' }),
      begin: (t, id) => {
        t.requested = true;
        return { id, cx: t.cx, cz: t.cz, date: this.date, buildingDistance: this.q.buildingDistance };
      },
      build: (r) => buildTownTile(r.cx, r.cz, r.date, r.buildingDistance),
      settle: (t, data) => this.onTile(t, data),
      skip: (t) => (t.built = true), // Without houses.
    });
  }

  setDate(date: string): void {
    this.date = date;
    this.fruitLook.setSeason(seasonOf(date).name);
    this.pool.abandon();
    for (const t of this.tiles.values()) this.clearTile(t);
    this.tiles.clear();
    this.checkedAt.set(Infinity, 0, 0);
  }

  private clearTile(t: Tile): void {
    this.group.remove(t.group);
    t.group.traverse((o) => {
      if (o instanceof InstancedMesh) o.dispose();
    });
  }

  update(cam: Vector3): void {
    // Nothing to do until the camera has moved a little, unless tiles are on their way.
    if (this.pendingCount === 0 && cam.distanceToSquared(this.checkedAt) < RECHECK_M * RECHECK_M) return;
    this.checkedAt.copy(cam);
    const R = this.q.buildingDistance;
    const t0x = Math.floor((cam.x - R) / TILE);
    const t1x = Math.floor((cam.x + R) / TILE);
    const t0z = Math.floor((cam.z - R) / TILE);
    const t1z = Math.floor((cam.z + R) / TILE);
    const wanted: Tile[] = [];
    for (let ix = t0x; ix <= t1x; ix++)
      for (let iz = t0z; iz <= t1z; iz++) {
        const key = `${ix},${iz}`;
        let t = this.tiles.get(key);
        if (!t) {
          t = {
            key,
            group: new Group(),
            detail: Object.assign(new Group(), { name: 'detail' }),
            built: false,
            requested: false,
            cx: (ix + 0.5) * TILE,
            cz: (iz + 0.5) * TILE,
          };
          this.tiles.set(key, t);
        }
        wanted.push(t);
      }
    wanted.sort((a, b) => Math.hypot(a.cx - cam.x, a.cz - cam.z) - Math.hypot(b.cx - cam.x, b.cz - cam.z));
    const t0 = performance.now();
    this.pool.start(wanted.filter((t) => !t.built && !t.requested));
    this.buildMaxMs = Math.max(this.buildMaxMs, performance.now() - t0);
    this.pendingCount = wanted.reduce((n, t) => n + (t.built ? 0 : 1), 0);
    this.nearPendingCount = wanted.reduce(
      (n, t) => n + (!t.built && Math.hypot(t.cx - cam.x, t.cz - cam.z) - TILE * 0.71 < this.q.townDetailDistance ? 1 : 0),
      0,
    );
    // Release tiles left behind. Wanted tiles have centres within R + TILE/2 of
    // the camera on each axis; the extra margin stops edge tiles thrashing.
    const keep = R + TILE * 2;
    const agl = cam.y - terrainHeightAt(cam.x, cam.z);
    for (const [key, t] of this.tiles) {
      if (Math.max(Math.abs(t.cx - cam.x), Math.abs(t.cz - cam.z)) > keep) {
        // A late result finds no tile and is dropped (see onTile).
        this.clearTile(t);
        this.tiles.delete(key);
        continue;
      }
      const d = Math.max(0, Math.hypot(t.cx - cam.x, t.cz - cam.z) - TILE * 0.71);
      t.group.visible = t.built && d < R;
      // Lanes and gardens: near the tile (by preset) and below 2,500 m.
      const near = d < this.q.townDetailDistance && agl < 2500;
      if (near === t.detail.visible) continue;
      t.detail.visible = near;
      if (t.built) this.group.changed(); // garden trees and hedges cast into the far shadow map
    }
  }

  private onTile(asked: Tile, data: TownTileData | null): void {
    asked.requested = false;
    // Released meanwhile, or released and wanted again: then this fills the new tile.
    const t = this.tiles.get(asked.key);
    if (!data || !t || t.built) return;
    const tb = performance.now();
    this.addTile(t, data);
    this.buildMaxMs = Math.max(this.buildMaxMs, performance.now() - tb);
  }

  private addTile(t: Tile, d: TownTileData): void {
    t.built = true;
    // Houses, barns, churches and ruins cast in both sun shadow maps (sunShadows.ts, `'flagged'`); garden hedges
    // and fruit trees cast a simpler shape on the shadow-only layer, sharing their instances; lanes and plots
    // lie flat and cast nothing.
    const add = (
      geo: BufferGeometry,
      mat: Material,
      s: InstanceSet,
      shadows: boolean,
      into = t.group,
      caster: BufferGeometry | boolean = true,
    ) => {
      if (!s.n) return;
      const im = new InstancedMesh(geo, mat, s.n);
      im.instanceMatrix.array.set(s.m);
      if (s.c) im.instanceColor = new InstancedBufferAttribute(s.c, 3);
      im.computeBoundingSphere();
      im.receiveShadow = shadows;
      im.castShadow = caster === true;
      into.add(im);
      if (typeof caster === 'boolean') return;
      const sh = new InstancedMesh(caster, mat, s.n);
      sh.instanceMatrix = im.instanceMatrix;
      sh.instanceColor = im.instanceColor;
      sh.boundingSphere = im.boundingSphere;
      sh.layers.set(SHADOW_ONLY_LAYER);
      sh.castShadow = true;
      sh.name = 'shadow';
      into.add(sh);
    };
    add(this.wallGeo, this.wallMat, d.walls, true);
    add(this.roofGeo, this.roofMat, d.roofs, true);
    add(this.ruinGeo, this.ruinMat, d.ruins, true);
    add(this.churchGeo, this.churchMat, d.churches, false);
    add(this.ruinGeo, this.ruinMat, d.ruinedChurches, false);
    // Barns and sheds have plain walls, like the ruins.
    add(this.wallGeo, this.ruinMat, d.barns, true);
    add(this.hedgeGeo, this.greenMat, d.hedges, true, t.detail, this.hedgeShadowGeo);
    add(this.fruitGeo, this.fruitLook.material, d.gardenTrees, true, t.detail, this.fruitShadowGeo);
    add(this.laneGeo, this.laneMat, d.plots, true, t.detail, false);
    add(this.laneGeo, this.laneMat, d.lanes, true, t.detail, false);
    t.detail.visible = false;
    t.group.add(t.detail);
    this.group.add(t.group);
  }

  dispose(): void {
    this.pool.dispose();
    this.pendingCount = 0;
    this.nearPendingCount = 0;
  }
}
