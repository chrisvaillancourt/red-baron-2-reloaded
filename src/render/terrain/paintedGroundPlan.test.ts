import { describe, expect, it } from 'vitest';
import { PaintPlan, coverageHalfWidth, levelsFor, moveStrips, splitWrapped, tiles, type TexelRect, type Tile } from './paintedGroundPlan';

const area = (r: TexelRect) => (r.x1 - r.x0) * (r.z1 - r.z0);
const sum = (rs: readonly TexelRect[]) => rs.reduce((s, r) => s + area(r), 0);
/** Every texel of `rs`, as "x,z" keys; throws on an overlap. */
function texels(rs: readonly TexelRect[]): Set<string> {
  const s = new Set<string>();
  for (const r of rs)
    for (let x = r.x0; x < r.x1; x++)
      for (let z = r.z0; z < r.z1; z++) {
        const k = `${x},${z}`;
        if (s.has(k)) throw new Error(`overlap at ${k}`);
        s.add(k);
      }
  return s;
}

describe('moveStrips', () => {
  const N = 16;
  it('a move of a few texels needs only the new strips, with no overlap', () => {
    const a = { x: 0, z: 0 };
    const b = { x: 3, z: -2 };
    const strips = moveStrips(a, b, N);
    const got = texels(strips);
    // Exactly the texels of the new window that were not in the old one.
    let want = 0;
    for (let x = b.x; x < b.x + N; x++)
      for (let z = b.z; z < b.z + N; z++) {
        const inOld = x >= a.x && x < a.x + N && z >= a.z && z < a.z + N;
        if (!inOld) {
          want++;
          expect(got.has(`${x},${z}`)).toBe(true);
        }
      }
    expect(got.size).toBe(want);
  });
  it('no move, no strips', () => {
    expect(moveStrips({ x: 5, z: 5 }, { x: 5, z: 5 }, N)).toEqual([]);
  });
  it('a jump of a whole window or more repaints the whole new window', () => {
    const strips = moveStrips({ x: 0, z: 0 }, { x: 40, z: 1 }, N);
    expect(strips).toEqual([{ x0: 40, z0: 1, x1: 56, z1: 17 }]);
  });
});

describe('splitWrapped', () => {
  it('a rect inside one period maps to one texture rect', () => {
    const parts = splitWrapped({ x0: 17, z0: 18, x1: 20, z1: 30 }, 16);
    expect(parts).toEqual([{ world: { x0: 17, z0: 18, x1: 20, z1: 30 }, tx: 1, tz: 2 }]);
  });
  it('a rect across the wrap splits into up to four, each inside the texture, covering the rect once', () => {
    const N = 16;
    const r = { x0: -3, z0: 10, x1: 9, z1: 20 };
    const parts = splitWrapped(r, N);
    expect(parts.length).toBe(4);
    expect(sum(parts.map((p) => p.world))).toBe(area(r));
    texels(parts.map((p) => p.world));
    for (const p of parts) {
      expect(p.tx).toBeGreaterThanOrEqual(0);
      expect(p.tz).toBeGreaterThanOrEqual(0);
      expect(p.tx + p.world.x1 - p.world.x0).toBeLessThanOrEqual(N);
      expect(p.tz + p.world.z1 - p.world.z0).toBeLessThanOrEqual(N);
      // The texture address of the world texel is its index modulo N.
      expect(p.tx).toBe(((p.world.x0 % N) + N) % N);
      expect(p.tz).toBe(((p.world.z0 % N) + N) % N);
    }
  });
});

describe('tiles', () => {
  it('splits a rect into tiles no larger than the limit, covering it exactly', () => {
    const r = { x0: -5, z0: 3, x1: 300, z1: 40 };
    const ts = tiles(r, 128);
    for (const t of ts) {
      expect(t.x1 - t.x0).toBeLessThanOrEqual(128);
      expect(t.z1 - t.z0).toBeLessThanOrEqual(128);
    }
    expect(texels(ts).size).toBe(area(r));
  });
});

describe('levels and coverage', () => {
  it('each level covers twice the ground of the one inside it', () => {
    expect(coverageHalfWidth(0, 0.25, 2048, 16)).toBeCloseTo((1024 - 16 - 2) * 0.25);
    expect(coverageHalfWidth(3, 0.25, 2048, 16)).toBeCloseTo(8 * coverageHalfWidth(0, 0.25, 2048, 16));
  });
  it('enough levels to reach a distance, and no more', () => {
    const L = levelsFor(20_000, 0.25, 1024, 8);
    expect(coverageHalfWidth(L - 1, 0.25, 1024, 8)).toBeGreaterThanOrEqual(20_000);
    expect(coverageHalfWidth(L - 2, 0.25, 1024, 8)).toBeLessThan(20_000);
  });
});

/** A plan whose painting is recorded instead of drawn. */
function recordPlan(N = 64, L = 4, step = 4) {
  const plan = new PaintPlan({ size: N, levels: L, texel: 1, step });
  const painted: Tile[] = [];
  const run = (x: number, z: number, budget = Infinity) => {
    const done = plan.update(x, z, budget);
    painted.push(...done);
    return done;
  };
  return { plan, painted, run };
}

describe('PaintPlan', () => {
  it('at first nothing can be read; with no limit, one update paints every level, coarse first', () => {
    const { plan, run } = recordPlan();
    expect(plan.finestReady).toBe(4);
    const done = run(0, 0);
    expect(plan.finestReady).toBe(0);
    expect(plan.idle).toBe(true);
    const order = done.map((t) => t.level);
    expect(order).toEqual([...order].sort((a, b) => b - a));
    for (let k = 0; k < 4; k++) expect(sum(done.filter((t) => t.level === k).map((t) => t.rect))).toBe(64 * 64);
  });

  it('after a jump, coarse levels become readable first, within the budget', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    run(10_000, 0, 64 * 64 + 10); // one level's worth a frame
    expect(plan.finestReady).toBe(3);
    const d2 = run(10_000, 0, 64 * 64 + 10);
    expect(plan.finestReady).toBe(2);
    expect(sum(d2.map((t) => t.rect))).toBeLessThanOrEqual(64 * 64 + 10 + 64); // a row of slack
    run(10_000, 0, Infinity);
    expect(plan.finestReady).toBe(0);
  });

  it('small moves paint only the new strips, at once and whatever the budget, snapped to whole texels', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    // Under the step: nothing moves.
    expect(run(3.4, 0, 0)).toEqual([]);
    const d = run(4.2, 0, 0);
    const l0 = d.filter((t) => t.level === 0);
    expect(sum(l0.map((t) => t.rect))).toBe(4 * 64);
    for (const t of d) {
      expect(Number.isInteger(t.rect.x0)).toBe(true);
      expect(Number.isInteger(t.tx)).toBe(true);
    }
    expect(plan.finestReady).toBe(0);
    // Coarser levels step in their own texels: level 1's are 2 m, so 4.2 m is not yet a step of 4.
    expect(d.some((t) => t.level === 1)).toBe(false);
  });

  it('the window always contains the camera with the stated margin', () => {
    const { plan, run } = recordPlan(64, 3, 4);
    for (let i = 0; i < 200; i++) {
      const x = i * 1.7;
      const z = -i * 0.9;
      run(x, z);
      for (let k = 0; k < 3; k++) {
        const w = plan.window(k);
        const T = 2 ** k;
        const h = coverageHalfWidth(k, 1, 64, 4);
        expect(w.x * T).toBeLessThanOrEqual(x - h);
        expect((w.x + 64) * T).toBeGreaterThanOrEqual(x + h);
        expect(w.z * T).toBeLessThanOrEqual(z - h);
        expect((w.z + 64) * T).toBeGreaterThanOrEqual(z + h);
      }
    }
  });

  it('an invalidated rectangle is repainted in each level it overlaps, within the budget, and stays readable meanwhile', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.invalidate(-10, -10, 10, 6);
    expect(plan.finestReady).toBe(0);
    const d = run(0, 0, Infinity);
    for (let k = 0; k < 4; k++) {
      const T = 2 ** k;
      const want = (Math.ceil(10 / T) - Math.floor(-10 / T)) * (Math.ceil(6 / T) - Math.floor(-10 / T));
      expect(sum(d.filter((t) => t.level === k).map((t) => t.rect))).toBe(want);
    }
    // Outside every window: nothing to do.
    plan.invalidate(1e6, 1e6, 1e6 + 10, 1e6 + 10);
    expect(plan.idle).toBe(true);
  });

  it('an invalidated rectangle can be limited to the levels that are read there', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.invalidate(-10, -10, 10, 6, 2);
    const d = run(0, 0, Infinity);
    expect(new Set(d.map((t) => t.level))).toEqual(new Set([2, 3]));
  });

  it('repeated invalidation never queues more than a whole window per level', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    for (let i = 0; i < 50; i++) plan.invalidate(-1000, -1000, 1000, 1000);
    expect(plan.pendingTexels).toBeLessThanOrEqual(4 * 64 * 64);
  });

  it('a limited budget spreads the repaint over frames, never exceeding it by more than one tile', () => {
    const { plan, run } = recordPlan(256, 2, 8);
    run(0, 0);
    plan.invalidateAll();
    let frames = 0;
    while (!plan.idle && frames < 100) {
      const d = run(0, 0, 5000);
      expect(sum(d.map((t) => t.rect))).toBeLessThanOrEqual(5000 + plan.maxTile * plan.maxTile);
      frames++;
    }
    expect(frames).toBeGreaterThan(2);
    expect(plan.finestReady).toBe(0);
  });

  it('invalidateAll keeps the old picture readable until the repaint is done', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.invalidateAll();
    expect(plan.finestReady).toBe(0);
    expect(plan.idle).toBe(false);
  });

  it('reset makes nothing readable, as at first', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.reset();
    expect(plan.finestReady).toBe(4);
  });
});
