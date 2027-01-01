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
    expect(coverageHalfWidth(0, 0.25, 2048, 16)).toBeCloseTo((1024 - 32 - 2) * 0.25);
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

  it("spreads the levels' moves over frames, so a frame paints about two levels' strips at most", () => {
    const N = 2048;
    const step = 16;
    const plan = new PaintPlan({ size: N, levels: 6, texel: 0.25, step, maxTile: N });
    plan.update(0, 0, Infinity);
    let worst = 0;
    for (let i = 1; i < 6000; i++) {
      const x = i * 2.2;
      const z = i * -1.1;
      const d = plan.update(x, z, 0);
      worst = Math.max(worst, sum(d.map((t) => t.rect)));
      // The camera stays within the stated margin of every window.
      for (let k = 0; k < 6; k++) {
        const w = plan.window(k);
        const T = 0.25 * 2 ** k;
        const h = coverageHalfWidth(k, 0.25, N, step);
        expect(w.x * T).toBeLessThanOrEqual(x - h);
        expect((w.x + N) * T).toBeGreaterThanOrEqual(x + h);
        expect(w.z * T).toBeLessThanOrEqual(z - h);
        expect((w.z + N) * T).toBeGreaterThanOrEqual(z + h);
      }
    }
    // One level's diagonal move paints about 2·step·N texels: allow two levels' worth.
    expect(worst).toBeLessThanOrEqual(4 * step * N);
    expect(plan.finestReady).toBe(0);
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

  it('an invalidated rectangle is repainted, in whole blocks, in each level it overlaps, and stays readable meanwhile', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.invalidate(-10, -10, 10, 6);
    expect(plan.finestReady).toBe(0);
    const d = run(0, 0, Infinity);
    const B = plan.block;
    for (let k = 0; k < 4; k++) {
      const T = 2 ** k;
      const mine = d.filter((t) => t.level === k).map((t) => t.rect);
      // Every texel of the rect is covered, by whole blocks, and nothing else.
      const need = { x0: Math.floor(-10 / T), z0: Math.floor(-10 / T), x1: Math.ceil(10 / T), z1: Math.ceil(6 / T) };
      const w = plan.window(k);
      const blocks = { x0: Math.max(w.x, Math.floor(need.x0 / B) * B), z0: Math.max(w.z, Math.floor(need.z0 / B) * B) };
      const bx1 = Math.min(w.x + 64, Math.ceil(need.x1 / B) * B);
      const bz1 = Math.min(w.z + 64, Math.ceil(need.z1 / B) * B);
      expect(sum(mine)).toBe((bx1 - blocks.x0) * (bz1 - blocks.z0));
      for (const r of mine) {
        expect(r.x0).toBeGreaterThanOrEqual(blocks.x0);
        expect(r.x1).toBeLessThanOrEqual(bx1);
      }
    }
    expect(plan.idle).toBe(true);
    // Outside every window: nothing to do.
    plan.invalidate(1e6, 1e6, 1e6 + 10, 1e6 + 10);
    expect(plan.idle).toBe(true);
  });

  it('an invalidated rectangle can be limited to the levels where it shows', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.invalidate(-10, -10, 10, 6, 2);
    expect(new Set(run(0, 0, Infinity).map((t) => t.level))).toEqual(new Set([2, 3]));
    plan.invalidate(-10, -10, 10, 6, 1, 2);
    expect(new Set(run(0, 0, Infinity).map((t) => t.level))).toEqual(new Set([1, 2]));
    // An empty range paints nothing.
    plan.invalidate(-10, -10, 10, 6, 3, 2);
    expect(plan.idle).toBe(true);
  });

  it('repeated invalidation never queues more than a whole window per level', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    for (let i = 0; i < 50; i++) plan.invalidate(-1000, -1000, 1000, 1000);
    // A window not aligned to blocks touches one more block a side.
    expect(plan.pendingTexels).toBeLessThanOrEqual(4 * (64 + plan.block) ** 2);
  });

  it('a limited budget spreads the repaint over frames, never exceeding it by more than one block row', () => {
    const { plan, run } = recordPlan(256, 2, 8);
    run(0, 0);
    plan.invalidateAll();
    let frames = 0;
    while (!plan.idle && frames < 100) {
      const d = run(0, 0, 5000);
      expect(sum(d.map((t) => t.rect))).toBeLessThanOrEqual(5000 + plan.block * plan.block);
      frames++;
    }
    expect(frames).toBeGreaterThan(2);
    expect(plan.finestReady).toBe(0);
  });

  it('stale blocks are repainted finest level first and nearest the camera first, in few draws', () => {
    const plan = new PaintPlan({ size: 256, levels: 3, texel: 1, step: 8, maxDraws: 3 });
    plan.update(0, 0, Infinity);
    // Scattered chunks swapped all over level 0 and 1.
    for (let i = 0; i < 40; i++) {
      const x = ((i * 37) % 200) - 100;
      const z = ((i * 53) % 200) - 100;
      plan.invalidate(x, z, x + 12, z + 12, 0, 1);
    }
    const seen: { level: number; d: number }[] = [];
    let frames = 0;
    while (!plan.idle && frames < 500) {
      const d = plan.update(0, 0, 4000);
      expect(d.length).toBeLessThanOrEqual(3 * 2); // a merged run can be cut in two by the wrap
      for (const t of d) {
        const T = 2 ** t.level;
        const cx = ((t.rect.x0 + t.rect.x1) / 2) * T;
        const cz = ((t.rect.z0 + t.rect.z1) / 2) * T;
        seen.push({ level: t.level, d: Math.max(Math.abs(cx), Math.abs(cz)) });
      }
      frames++;
    }
    expect(plan.idle).toBe(true);
    const levels = seen.map((s) => s.level);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
    // Within level 0, near before far (by block rows: allow one block of disorder).
    const d0 = seen.filter((s) => s.level === 0).map((s) => s.d);
    for (let i = 1; i < d0.length; i++) expect(d0[i]).toBeGreaterThanOrEqual(d0[i - 1] - 2 * plan.block);
  });

  it('a rectangle invalidated while its level is repainted after a jump is repainted where that was already done', () => {
    const { plan, run } = recordPlan(64, 1, 4);
    run(0, 0);
    run(10_000, 0, 64 * 20); // a jump: the first 20 rows repainted
    expect(plan.finestReady).toBe(1);
    const w = plan.window(0);
    // A chunk swapped over rows 0-9 (done) and 30-39 (not yet).
    plan.invalidate(w.x, w.z, w.x + 8, w.z + 10);
    plan.invalidate(w.x, w.z + 30, w.x + 8, w.z + 40);
    const rest = run(10_000, 0, Infinity);
    expect(plan.finestReady).toBe(0);
    // The done rows are painted again; the rows still pending are painted once.
    const over = (z0: number, z1: number) => rest.filter((t) => t.rect.z0 < w.z + z1 && t.rect.z1 > w.z + z0);
    expect(over(0, 10).length).toBeGreaterThan(0);
    const rows30 = over(30, 40).reduce(
      (s, t) =>
        s +
        Math.max(0, Math.min(t.rect.z1, w.z + 40) - Math.max(t.rect.z0, w.z + 30)) *
          Math.max(0, Math.min(t.rect.x1, w.x + 8) - Math.max(t.rect.x0, w.x)),
      0,
    );
    expect(rows30).toBe(8 * 10);
  });

  it('a jump after stale blocks forgets them and repaints the level whole', () => {
    const { plan, run } = recordPlan();
    run(0, 0);
    plan.invalidate(-10, -10, 10, 6);
    run(10_000, 0, Infinity);
    expect(plan.idle).toBe(true);
    expect(plan.finestReady).toBe(0);
  });

  it('a partial jump still repaints stale land in the part of the window it keeps', () => {
    const { plan, painted, run } = recordPlan(64, 1, 4);
    run(0, 0);
    // Stale land near the camera, then a move of 20 texels: more than a quarter of the window is new, the rest is kept.
    plan.invalidate(-4, -4, 4, 4);
    painted.length = 0;
    run(20, 0, 64 * 8);
    for (let i = 0; i < 50 && !plan.idle; i++) run(20, 0, 64 * 8);
    expect(plan.idle).toBe(true);
    const w = plan.window(0);
    expect(w.x).toBeLessThanOrEqual(-4); // the stale land is still in the window
    const covered = (x: number, z: number) => painted.some((t) => t.rect.x0 <= x && t.rect.x1 > x && t.rect.z0 <= z && t.rect.z1 > z);
    for (const [x, z] of [
      [-4, -4],
      [3, 3],
      [0, 0],
    ])
      expect(covered(x, z), `texel ${x}, ${z}`).toBe(true);
  });

  it('a camera cut paints no more than its strip cap at once, and the rest within the recovery budget', () => {
    // The game's High plan: a fly-by camera placed 260 m ahead and 25 m aside, in one frame.
    const size = 1536;
    const step = size / 128;
    const levels = levelsFor(30_000, 0.25, size, step);
    const plan = new PaintPlan({ size, levels, texel: 0.25, step, maxTile: size, stripCap: 180_000 });
    plan.update(0, 0, Infinity);
    const first = plan.update(260, 25, 96_000, 360_000);
    expect(sum(first.map((t) => t.rect))).toBeLessThanOrEqual(180_000 + 360_000 + 96_000 + size);
    for (let i = 0; i < 200 && !plan.idle; i++) plan.update(260, 25, 96_000, 360_000);
    expect(plan.idle).toBe(true);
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
