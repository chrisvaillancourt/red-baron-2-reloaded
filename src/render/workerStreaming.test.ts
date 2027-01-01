/**
 * The streamed layers with their builds in workers: what is asked for, in which order, how much at a
 * time, and what happens to answers that come too late. The builders are stubs, so only the traffic counts;
 * streaming.test.ts and terrainSystem.test.ts cover the main-thread builds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import { hasCraterGrids } from '../world/frontline';
import { QUALITY } from './quality';
import { CraterGridLoader } from './terrain/craterGridLoader';
import type { ChunkRequest } from './terrain/chunkBuilder';
import { TerrainSystem } from './terrain/terrainSystem';
import { installFakeWorkers } from './testing/fakeWorkers';
import type { TownTileRequest } from './townTiles';
import { TownLayer } from './towns';
import type { TreeCellRequest } from './treeCells';
import { TreeLayer } from './trees';

/** The builds of the chunk or tile centred here, or of this tree cell, throw. */
const broken = vi.hoisted(() => ({ chunk: '', cell: '', tile: '' }));

vi.mock('./terrain/chunkBuilder', async (original) => ({
  ...(await original<typeof import('./terrain/chunkBuilder')>()),
  buildChunk: (r: ChunkRequest) => {
    if (`${r.cx},${r.cz}` === broken.chunk) throw new Error('broken chunk');
    return {
      id: r.id,
      positions: new Float32Array(3),
      normals: new Float32Array(3),
      land: new Float32Array(4),
      front: new Float32Array(2),
      minY: 0,
      maxY: 100,
    };
  },
}));
vi.mock('./treeCells', async (original) => ({
  ...(await original<typeof import('./treeCells')>()),
  buildTreeCell: (ix: number, iz: number) => {
    if (`${ix},${iz}` === broken.cell) throw new Error('broken cell');
    return {
      key: `${ix},${iz}`,
      cx: (ix + 0.5) * 500,
      cz: (iz + 0.5) * 500,
      kinds: [1, 0, 0].map((n) => ({ n, m: new Float32Array(n * 16), c: new Float32Array(n * 3) })),
    };
  },
}));
vi.mock('./townTiles', async (original) => ({
  ...(await original<typeof import('./townTiles')>()),
  buildTownTile: (cx: number, cz: number) => {
    if (`${cx},${cz}` === broken.tile) throw new Error('broken tile');
    const none = () => ({ n: 0, m: new Float32Array(0), c: null });
    return {
      walls: { n: 1, m: new Float32Array(16), c: new Float32Array(3) },
      roofs: none(),
      ruins: none(),
      churches: none(),
      ruinedChurches: none(),
      barns: none(),
      hedges: none(),
      gardenTrees: none(),
      lanes: none(),
      plots: none(),
    };
  },
}));

const DATE = '1917-06-01';
const LATER = '1918-04-10';

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {})); // Failed workers are reported there.
afterEach(() => {
  Object.assign(broken, { chunk: '', cell: '', tile: '' });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function ascending(values: number[]): void {
  expect(values).toEqual([...values].sort((a, b) => a - b));
}

/** Update and answer in turn until nothing is pending. */
function settle(layer: { pendingCount: number }, update: () => void, answer: () => void): void {
  update();
  for (let f = 0; layer.pendingCount > 0; f++) {
    expect(f).toBeLessThan(400);
    answer();
    update();
  }
}

describe('terrain chunks from workers', () => {
  const camera = new PerspectiveCamera();
  camera.position.set(9000, 1500, -4000);
  camera.updateMatrixWorld();
  const make = (workers: number) =>
    new TerrainSystem(new MeshBasicMaterial(), DATE, { maxLevel: 6, splitFactor: 1.1, maxCached: 200, workers, farDistance: 40_000 });

  it('gives every worker two requests at a time, coarse chunks first and then the nearest', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = make(3);
    expect(workers.map((w) => w.script)).toEqual(['chunkWorker.ts', 'chunkWorker.ts', 'chunkWorker.ts']);
    terrain.update(camera);
    expect(workers.map((w) => w.inbox.length)).toEqual([2, 2, 2]);
    const first = workers.flatMap((w) => w.inbox);
    expect(first.every((r) => r.size === 65_536 && r.date === DATE)).toBe(true);
    const gap = (r: ChunkRequest) =>
      Math.hypot(...[camera.position.x - r.cx, camera.position.z - r.cz].map((d) => Math.max(0, Math.abs(d) - r.size / 2)));
    ascending(first.map(gap));

    // Nothing more until an answer makes room, and then only for the worker that gave it.
    terrain.update(camera);
    expect(workers.map((w) => w.inbox.length)).toEqual([2, 2, 2]);
    workers[1].answer(1);
    expect(workers[1].inbox.length).toBe(1);
    terrain.update(camera);
    expect(workers.map((w) => w.inbox.length)).toEqual([2, 2, 2]);
    terrain.dispose();
    expect(workers.every((w) => w.terminated)).toBe(true);
  });

  it('is ready once the last chunk has been answered', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = make(2);
    let ready = false;
    void terrain.whenReady().then(() => (ready = true));
    for (let f = 0; f < 20; f++) terrain.update(camera);
    await Promise.resolve();
    expect(ready).toBe(false);
    settle(
      terrain,
      () => terrain.update(camera),
      () => workers.forEach((w) => w.answer()),
    );
    await Promise.resolve();
    expect(ready).toBe(true);
    expect(terrain.drawnCount).toBeGreaterThan(16);
  });

  it('drops chunks built for another date', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = make(2);
    terrain.update(camera);
    terrain.setDate(LATER);
    expect(terrain.pendingCount).toBe(0);
    terrain.update(camera);
    // The workers are still busy with the old date.
    expect(workers.flatMap((w) => w.inbox.map((r) => r.date))).toEqual([DATE, DATE, DATE, DATE]);
    workers.forEach((w) => w.answer());
    expect(terrain.group.children).toHaveLength(0);
    terrain.update(camera);
    expect(workers.flatMap((w) => w.inbox.map((r) => r.date))).toEqual([LATER, LATER, LATER, LATER]);
    workers.forEach((w) => w.answer());
    expect(terrain.group.children).toHaveLength(4);
  });

  it('leaves a failed worker out and asks the others for its chunks', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = make(2);
    terrain.update(camera);
    const lost = workers[0].inbox.map((r) => `${r.cx},${r.cz}`);
    workers[0].fail();
    expect(workers[0].terminated).toBe(true);
    settle(
      terrain,
      () => terrain.update(camera),
      () => workers[1].answer(),
    );
    expect(workers[0].inbox).toHaveLength(2);
    const loaded = terrain.group.children.map((m) => `${m.position.x},${m.position.z}`);
    expect(loaded).toEqual(expect.arrayContaining(lost));
  });

  it('finishes loading on the main thread when no worker script loads', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = make(3);
    let ready = false;
    void terrain.whenReady().then(() => (ready = true));
    terrain.update(camera);
    for (const w of workers) w.fail();
    for (let f = 0; f < 400 && !ready; f++) {
      terrain.update(camera);
      await Promise.resolve();
    }
    expect(ready).toBe(true);
    terrain.update(camera); // Draws what the last update built.
    expect(terrain.drawnCount).toBeGreaterThan(16);
  });

  it('carries on without a chunk that cannot be built', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = make(2);
    broken.chunk = '32768,-32768'; // The coarse one under the camera.
    let ready = false;
    void terrain.whenReady().then(() => (ready = true));
    settle(
      terrain,
      () => terrain.update(camera),
      () => workers.forEach((w) => w.answer()),
    );
    await Promise.resolve();
    expect(ready).toBe(true);
    const loaded = terrain.group.children.map((m) => `${m.position.x},${m.position.z}`);
    expect(loaded).not.toContain(broken.chunk);
    // It was tried once, and isn't again. The worker is still there for the others.
    for (let f = 0; f < 5; f++) terrain.update(camera);
    expect(terrain.pendingCount).toBe(0);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(workers.some((w) => w.terminated)).toBe(false);
    expect(terrain.drawnCount).toBeGreaterThan(16);
  });

  it('stops waiting when it is disposed', async () => {
    await installFakeWorkers();
    const terrain = make(2);
    terrain.update(camera);
    const ready = terrain.whenReady();
    terrain.dispose();
    await ready;
  });
});

describe('tree cells from a worker', () => {
  const cam = new Vector3(120, 300, -80);
  const distance = (r: TreeCellRequest) => Math.hypot((r.ix + 0.5) * 500 - cam.x, (r.iz + 0.5) * 500 - cam.z);

  it('asks for six at a time, nearest first, until all are built', async () => {
    const workers = await installFakeWorkers<TreeCellRequest>();
    const trees = new TreeLayer(DATE, { ...QUALITY.low });
    trees.update(cam);
    const [worker] = workers;
    expect(workers).toHaveLength(1);
    expect(worker.inbox).toHaveLength(6);
    ascending(worker.inbox.map(distance));
    const pending = trees.pendingCount;
    worker.answer(2);
    trees.update(cam);
    expect(worker.inbox).toHaveLength(6);
    ascending(worker.inbox.map(distance));
    expect(trees.pendingCount).toBe(pending - 2);
    settle(
      trees,
      () => trees.update(cam),
      () => worker.answer(),
    );
    expect(trees.takePerf()).toMatchObject({ built: pending, cells: pending });
    trees.dispose();
    expect(worker.terminated).toBe(true);
  });

  it('is not pending once disposed', async () => {
    await installFakeWorkers();
    const trees = new TreeLayer(DATE, { ...QUALITY.low });
    trees.update(cam);
    expect(trees.pendingCount).toBeGreaterThan(0);
    trees.dispose();
    expect(trees.pendingCount).toBe(0);
  });

  it('drops cells built for another date or season', async () => {
    const workers = await installFakeWorkers<TreeCellRequest>();
    const trees = new TreeLayer(DATE, { ...QUALITY.low });
    trees.update(cam);
    trees.setDate(LATER);
    trees.setSeason('winter');
    workers[0].answer();
    expect(trees.takePerf().cells).toBe(0);
    trees.update(cam);
    expect(workers[0].inbox).toHaveLength(6);
    expect(workers[0].inbox.every((r) => r.date === LATER && r.season === 'winter')).toBe(true);
    workers[0].answer();
    expect(trees.takePerf().cells).toBe(6);
  });

  it('builds on the main thread once the worker has failed', async () => {
    const workers = await installFakeWorkers<TreeCellRequest>();
    const trees = new TreeLayer(DATE, { ...QUALITY.low });
    trees.update(cam);
    const pending = trees.pendingCount;
    workers[0].answer(1);
    workers[0].fail();
    expect(workers[0].terminated).toBe(true);
    settle(
      trees,
      () => trees.update(cam),
      () => {},
    );
    expect(trees.takePerf().cells).toBe(pending);
  });
});

describe.each(['in the worker', 'on the main thread'])('a build that throws %s', (where) => {
  /** Everything a layer builds around the camera. */
  async function build<L extends { pendingCount: number }>(make: () => L, update: (layer: L) => void): Promise<L> {
    const workers = await installFakeWorkers();
    const layer = make();
    if (where === 'on the main thread') workers[0].fail();
    vi.mocked(console.error).mockClear();
    settle(
      layer,
      () => update(layer),
      () => workers[0].answer(),
    );
    return layer;
  }

  it('leaves that tree cell bare and builds the rest', async () => {
    const trees = async () => {
      const cam = new Vector3(120, 300, -80);
      const layer = await build(
        () => new TreeLayer(DATE, { ...QUALITY.low }),
        (l) => l.update(cam),
      );
      cam.x += 150; // Far enough to draw them all again.
      layer.update(cam);
      return layer.instanceCount;
    };
    const all = await trees();
    broken.cell = '0,-1';
    expect(await trees()).toBe(all - 1);
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it('leaves that town tile empty and builds the rest', async () => {
    const towns = async () =>
      (
        await build(
          () => new TownLayer(DATE, { ...QUALITY.low }),
          (l) => l.update(new Vector3(1200, 300, -800)),
        )
      ).group.children.length;
    const all = await towns();
    broken.tile = '4000,-4000';
    expect(await towns()).toBe(all - 1);
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});

/** The town layer's tiles: its children but the hidden stand-ins that warm the shaders. */
const tileGroups = (t: TownLayer) => t.group.children.filter((o) => o.name !== 'stand-in');

describe('town tiles from a worker', () => {
  const cam = new Vector3(1200, 300, -800);
  const distance = (r: TownTileRequest) => Math.hypot(r.cx - cam.x, r.cz - cam.z);

  it('asks for two at a time, nearest first, until all are built', async () => {
    const workers = await installFakeWorkers<TownTileRequest>();
    const towns = new TownLayer(DATE, { ...QUALITY.low });
    towns.update(cam);
    const [worker] = workers;
    expect(workers).toHaveLength(1);
    expect(worker.inbox).toHaveLength(2);
    const asked = [...worker.inbox];
    const pending = towns.pendingCount;
    worker.answer(1);
    towns.update(cam);
    expect(worker.inbox).toHaveLength(2);
    expect(towns.pendingCount).toBe(pending - 1);
    asked.push(worker.inbox[1]);
    ascending(asked.map(distance));
    settle(
      towns,
      () => towns.update(cam),
      () => worker.answer(),
    );
    expect(tileGroups(towns)).toHaveLength(pending);
    towns.dispose();
    expect(worker.terminated).toBe(true);
  });

  it('tells the far shadow map when gardens appear and disappear with height', async () => {
    const workers = await installFakeWorkers<TownTileRequest>();
    const towns = new TownLayer(DATE, { ...QUALITY.low });
    settle(
      towns,
      () => towns.update(cam),
      () => workers[0].answer(),
    );
    const changesAt = (y: number) => {
      const before = towns.group.version;
      towns.update(new Vector3(cam.x, y, cam.z));
      return towns.group.version - before;
    };
    expect(changesAt(301)).toBe(0);
    expect(changesAt(4000)).toBeGreaterThan(0);
    expect(changesAt(4001)).toBe(0);
    expect(changesAt(300)).toBeGreaterThan(0);
    towns.dispose();
  });

  it('is not pending once disposed', async () => {
    await installFakeWorkers();
    const towns = new TownLayer(DATE, { ...QUALITY.low });
    towns.update(cam);
    expect(towns.pendingCount).toBeGreaterThan(0);
    towns.dispose();
    expect(towns.pendingCount).toBe(0);
  });

  it('drops tiles built for another date', async () => {
    const workers = await installFakeWorkers<TownTileRequest>();
    const towns = new TownLayer(DATE, { ...QUALITY.low });
    towns.update(cam);
    towns.setDate(LATER);
    towns.update(cam);
    // The worker is still busy with the old date.
    expect(workers[0].inbox.map((r) => r.date)).toEqual([DATE, DATE]);
    workers[0].answer();
    expect(tileGroups(towns)).toHaveLength(0);
    towns.update(cam);
    expect(workers[0].inbox.map((r) => r.date)).toEqual([LATER, LATER]);
    workers[0].answer();
    expect(tileGroups(towns)).toHaveLength(2);
  });

  it('builds on the main thread, one tile a frame, once the worker has failed', async () => {
    const workers = await installFakeWorkers<TownTileRequest>();
    const towns = new TownLayer(DATE, { ...QUALITY.low });
    towns.update(cam);
    const pending = towns.pendingCount;
    workers[0].fail();
    expect(workers[0].terminated).toBe(true);
    for (let built = 1; built <= pending; built++) {
      towns.update(cam);
      expect(tileGroups(towns)).toHaveLength(built);
    }
    expect(towns.pendingCount).toBe(0);
  });
});

describe('crater grids from a worker', () => {
  // Early in the war, so the history to draw is short. A date per test: the page keeps the grids it is given.
  const [DAY_1, DAY_2, DAY_3, DAY_4] = ['1915-08-01', '1915-08-11', '1915-08-21', '1915-08-31'];

  it('starts the worker for the first date, asks for each date once and installs the grids', async () => {
    const workers = await installFakeWorkers<{ date: string }>();
    const loader = new CraterGridLoader();
    expect(workers).toHaveLength(0);
    let resolved = 0;
    void loader.ensure(DAY_1).then(() => resolved++);
    void loader.ensure(DAY_1).then(() => resolved++);
    expect(workers.map((w) => w.script)).toEqual(['craterWorker.ts']);
    expect(workers[0].inbox.map((r) => r.date)).toEqual([DAY_1]);
    expect(hasCraterGrids(DAY_1)).toBe(false);
    workers[0].answer();
    await loader.whenReady();
    expect(resolved).toBe(2);
    expect(hasCraterGrids(DAY_1)).toBe(true);
    await loader.ensure(DAY_1); // Known now: nothing to ask.
    expect(workers[0].inbox).toHaveLength(0);
    loader.dispose();
    expect(workers[0].terminated).toBe(true);
  });

  it('stops waiting when the worker fails or the loader is disposed', async () => {
    const workers = await installFakeWorkers();
    const failing = new CraterGridLoader();
    const failed = failing.ensure(DAY_2);
    workers[0].fail();
    await failed;
    const leaving = new CraterGridLoader();
    const left = leaving.ensure(DAY_3);
    leaving.dispose();
    await left;
    expect([DAY_2, DAY_3].some(hasCraterGrids)).toBe(false); // Built on the first query instead.
  });

  it('does not wait on a worker that has already failed', async () => {
    const workers = await installFakeWorkers();
    const loader = new CraterGridLoader();
    void loader.ensure(DAY_2);
    workers[0].fail();
    const later = loader.ensure(DAY_4);
    workers.at(-1)!.fail(); // A second attempt may start a worker, which can't load either.
    await later;
  });
});

it('keeps the errors of workers it can do without from the fatal-error card', async () => {
  const workers = await installFakeWorkers();
  const loader = new CraterGridLoader();
  void loader.ensure('1915-09-10');
  new TerrainSystem(new MeshBasicMaterial(), DATE, { maxLevel: 6, splitFactor: 1.1, maxCached: 200, workers: 1, farDistance: 40_000 });
  new TreeLayer(DATE, { ...QUALITY.low });
  new TownLayer(DATE, { ...QUALITY.low });
  expect(workers.map((w) => [w.script, w.fail()])).toEqual([
    ['craterWorker.ts', true],
    ['chunkWorker.ts', true],
    ['treeWorker.ts', true],
    ['townWorker.ts', true],
  ]);
});
