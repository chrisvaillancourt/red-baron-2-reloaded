/**
 * Tree-cell and town-tile streaming around the camera. Vitest runs in node,
 * where Worker is undefined, so both layers build on their main-thread
 * fallbacks (time- or count-budgeted per frame): loop until nothing is
 * pending and assert invariants, not counts.
 */
import { describe, expect, it } from 'vitest';
import { Vector3, type Object3D } from 'three';
import { TOWNS_WORLD } from '../world/landuse';
import { QUALITY } from './quality';
import { terrainHeightAt } from '../world/terrain';
import { HedgeLayer } from './hedgerows';
import { TownLayer } from './towns';
import { TILE } from './townTiles';
import { TreeLayer } from './trees';

const FRAME_CAP = 400;

function settle(layer: { update(cam: Vector3): void; pendingCount: number }, cam: Vector3): number {
  let f = 0;
  do {
    layer.update(cam);
    f++;
  } while (layer.pendingCount > 0 && f < FRAME_CAP);
  return f;
}

describe('TreeLayer streaming', () => {
  it('builds the cells around the camera and draws trees', () => {
    const tr = new TreeLayer('1917-06-01', { ...QUALITY.low });
    const cam = new Vector3(0, 300, 0);
    expect(settle(tr, cam)).toBeLessThan(FRAME_CAP);
    expect(tr.pendingCount).toBe(0);
    // Repack is throttled by distance moved; nudge past it so every built cell is packed.
    cam.x += 150;
    settle(tr, cam);
    expect(tr.instanceCount).toBeGreaterThan(0);
  });

  it('evicts far cells over a long flight', { timeout: 30_000 }, () => {
    // Sparse, wide trees: many cheap cells per position so the cache fills fast.
    const q = { ...QUALITY.low, treeDensity: 0.05, treeRadius: 4000 };
    const tr = new TreeLayer('1917-06-01', q);
    const cam = new Vector3();
    let peak = 0;
    // Every batch that leaves the group must have freed its GPU buffers.
    const disposed = new Set<Object3D>();
    const seen = new Set<Object3D>();
    const watch = () => {
      for (const m of tr.group.children)
        if (!seen.has(m)) {
          seen.add(m);
          m.addEventListener('dispose', () => disposed.add(m));
        }
    };
    for (let x = 0; x <= 120_000; x += 4000) {
      cam.set(x, 300, 0);
      settle(tr, cam);
      watch();
      expect(tr.pendingCount).toBe(0);
      peak = Math.max(peak, tr.takePerf().cells);
    }
    const kept = new Set(tr.group.children);
    const left = [...seen].filter((m) => !kept.has(m));
    expect(left.length).toBeGreaterThan(100);
    expect(left.filter((m) => !disposed.has(m))).toEqual([]);
    expect([...kept].filter((m) => disposed.has(m))).toEqual([]);
    // TreeLayer keeps at most 1200 cells once it starts evicting.
    expect(peak).toBeLessThanOrEqual(1200);
    expect(peak).toBeGreaterThan(600); // the path did fill the cache
  });
});

describe('TownLayer streaming', () => {
  it('builds tiles in range and hides them once the camera leaves', () => {
    const q = { ...QUALITY.low };
    const tw = new TownLayer('1917-06-01', q);
    const cam = new Vector3(0, 300, 0);
    expect(settle(tw, cam)).toBeLessThan(FRAME_CAP);
    expect(tw.pendingCount).toBe(0);
    const near = tw.group.children.filter((g) => g.visible);
    expect(near.length).toBeGreaterThan(0);
    cam.set(q.buildingDistance * 5, 300, 0);
    tw.update(cam);
    // Hidden, or released from the scene altogether.
    for (const g of near) expect(g.visible && g.parent === tw.group).toBe(false);
  });

  it('tells a loading screen when the tiles near the camera are in, before the far ones', () => {
    const q = { ...QUALITY.low };
    const tw = new TownLayer('1917-06-01', q);
    const arras = TOWNS_WORLD.find((t) => t.name === 'Arras')!;
    // Where four tiles meet, so that several are near.
    const cam = new Vector3(Math.round(arras.x / TILE) * TILE, 300, Math.round(arras.z / TILE) * TILE);
    let nearAt = -1,
      f = 0;
    do {
      tw.update(cam);
      f++;
      if (nearAt < 0 && tw.nearPendingCount === 0) nearAt = f;
    } while (tw.pendingCount > 0 && f < FRAME_CAP);
    expect(tw.pendingCount).toBe(0);
    // One tile a frame here, nearest first: the four around the camera, and few more.
    expect(nearAt).toBeGreaterThanOrEqual(4);
    expect(nearAt).toBeLessThan(f / 2);
  });

  it('releases tiles left behind on a long flight', () => {
    const tw = new TownLayer('1917-06-01', { ...QUALITY.low });
    const cam = new Vector3();
    let early = 0;
    for (let x = 0; x <= 160_000; x += 4000) {
      cam.set(x, 300, 0);
      for (let k = 0; k < 6; k++) tw.update(cam);
      if (x === 40_000) early = tw.group.children.length;
    }
    // Retained tiles depend on the view radius, not on distance flown.
    expect(early).toBeGreaterThan(0);
    expect(tw.group.children.length).toBeLessThanOrEqual(early + 6);
    // Released tiles rebuild when the camera returns.
    cam.set(0, 300, 0);
    expect(settle(tw, cam)).toBeLessThan(FRAME_CAP);
    expect(tw.group.children.some((g) => g.visible)).toBe(true);
  });
});

describe('HedgeLayer streaming', () => {
  // 60 m over the hedged fields west of Poperinghe.
  const over = () => new Vector3(-3800, terrainHeightAt(-3800, -61000) + 60, -61000);
  const cells = (h: HedgeLayer) => h.takePerf().hedgeCells;

  it('tells a loading screen when the near cells are in, before the far ones', () => {
    const h = new HedgeLayer('1917-06-01', { ...QUALITY.high });
    const cam = over();
    let nearAt = -1,
      f = 0;
    do {
      h.update(cam);
      f++;
      if (nearAt < 0 && h.nearPendingCount === 0) nearAt = f;
    } while (h.pendingCount > 0 && f < FRAME_CAP);
    expect(h.pendingCount).toBe(0);
    expect(nearAt).toBeGreaterThan(1); // it did wait for some
    expect(nearAt).toBeLessThan(f / 2);
    h.dispose();
  });

  it('builds again for a new date, and drops cells far behind on a long flight', { timeout: 60_000 }, () => {
    const h = new HedgeLayer('1917-06-01', { ...QUALITY.medium });
    const cam = over();
    settle(h, cam);
    const n = cells(h);
    expect(n).toBeGreaterThan(5);
    h.setDate('1918-04-10');
    h.update(cam);
    expect(h.pendingCount).toBeGreaterThan(0);
    settle(h, cam);
    expect(cells(h)).toBe(n);
    let peak = 0;
    for (let k = 0; k < 160; k++) {
      cam.x += 500;
      cam.y = terrainHeightAt(cam.x, cam.z) + 60;
      h.update(cam);
      peak = Math.max(peak, cells(h));
    }
    expect(peak).toBeLessThan(260);
    h.dispose();
  });

  it('starts no worker on Low, where there are no hedges, and carries on when its worker fails', async () => {
    const made: FailingWorker[] = [];
    class FailingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: Event) => void) | null = null;
      constructor() {
        made.push(this);
      }
      postMessage(): void {
        // The script never loads.
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }
      terminate(): void {}
    }
    const real = globalThis.Worker;
    const quiet = console.error;
    globalThis.Worker = FailingWorker as unknown as typeof Worker;
    console.error = () => {};
    try {
      new HedgeLayer('1917-06-01', { ...QUALITY.low }).update(over());
      expect(made).toHaveLength(0);
      const h = new HedgeLayer('1917-06-01', { ...QUALITY.medium });
      expect(made).toHaveLength(1);
      const cam = over();
      h.update(cam);
      await new Promise((r) => setTimeout(r, 10));
      // Its cells come back unbuilt and are built here instead.
      expect(settle(h, cam)).toBeLessThan(FRAME_CAP);
      expect(cells(h)).toBeGreaterThan(5);
      h.dispose();
    } finally {
      globalThis.Worker = real;
      console.error = quiet;
    }
  });
});
