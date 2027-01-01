import { describe, expect, it } from 'vitest';
import { latLonToWorld } from '../core/geo';
import { AERODROMES } from '../data/aerodromes';
import {
  battleFreshnessAt,
  craterGridsForDate,
  craterIntensityAt,
  frontLineAt,
  hasCraterGrids,
  installCraterGrids,
  sideOfFrontAt,
  signedDistanceToFront,
} from './frontline';
import { landUseAt } from './landuse';
import { coastDistance, riverPolylines, terrainHeightAt } from './terrain';

const at = (lat: number, lon: number) => latLonToWorld(lat, lon);

/**
 * Per-call cost in ms: the fastest of several timed batches after a warm-up. A busy
 * machine can only slow a batch down, so the fastest says most about the code.
 */
function perCallMs(batch: (i: number) => number, calls: number, runs = 7): number {
  let sink = 0;
  for (let i = 0; i < calls / 4; i++) sink += batch(i); // JIT warm-up
  const times: number[] = [];
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now();
    for (let i = 0; i < calls; i++) sink += batch(i);
    times.push((performance.now() - t0) / calls);
  }
  if (Number.isNaN(sink)) throw new Error('timed function returned NaN');
  return Math.min(...times);
}
/**
 * Query points spread over the whole sector (sea, coast, far front, near-origin
 * relief), from the same seeded LCG and bounds as
 * tools/dev/scenarios/world-equivalence.mjs. Precomputed so the generator isn't
 * timed; the timed loops index it modulo its length.
 */
const SECTOR_POINTS = (() => {
  const n = 4096;
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  let state = 42;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    xs[i] = -65000 + (state / 4294967296) * 143000;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    zs[i] = -90000 + (state / 4294967296) * 168000;
  }
  return { n, xs, zs };
})();
/**
 * Budgets are ~2x the idle per-call cost on these whole-sector points (2.3 GHz Xeon,
 * Node 26, Vitest: terrain ~0.9 µs, side ~1.1 µs) and are the regression bar with
 * PERF_STRICT=1. By default they get 5x headroom (~10x idle), because the median batch
 * has taken ~8x idle on a loaded machine. That still fails a query that rebuilds something
 * on every call, but not a slower search: checking every segment costs only 2-9x idle.
 * segmentIndex.test.ts guards the search instead, against a check of every segment.
 * Re-baseline when a query's cost changes on purpose (docs/world.md has the figures).
 */
const PERF_HEADROOM = 5;
/** 7 × 20k calls take ~5 s on a 2-core CI runner: the budget, not the timeout, is the gate. */
const PERF_TIMEOUT_MS = 60_000;
const PERF_STRICT = typeof process !== 'undefined' && !!process.env.PERF_STRICT;
function expectPerCallUnder(label: string, ms: number, budgetMs: number): void {
  const limit = PERF_STRICT ? budgetMs : budgetMs * PERF_HEADROOM;
  console.info(
    `[perf] ${label}: ${(ms * 1000).toFixed(1)} µs/call (budget ${budgetMs * 1000} µs${PERF_STRICT ? ', strict' : `, ${PERF_HEADROOM}x headroom`})`,
  );
  expect(ms).toBeLessThan(limit);
}
const h = (lat: number, lon: number) => {
  const p = at(lat, lon);
  return terrainHeightAt(p.x, p.z);
};
const side = (lat: number, lon: number, date: string) => {
  const p = at(lat, lon);
  return sideOfFrontAt(p.x, p.z, date);
};

describe('terrain', () => {
  it('is deterministic', () => {
    expect(terrainHeightAt(1234.5, -9876.5)).toBe(terrainHeightAt(1234.5, -9876.5));
  });
  it('matches regional relief', () => {
    expect(h(51.035, 2.6)).toBeLessThan(15); // coastal polders near Dunkirk
    expect(h(50.851, 2.885)).toBeLessThan(45); // Ypres on the Flanders plain
    expect(h(50.782, 2.812)).toBeGreaterThan(120); // Mont Kemmel
    expect(h(50.8, 2.487)).toBeGreaterThan(140); // Mont Cassel
    expect(h(50.372, 2.78)).toBeGreaterThan(100); // Vimy ridge crest
    expect(h(50.43, 2.95)).toBeLessThan(60); // Douai plain
    expect(h(50.07, 2.75)).toBeGreaterThan(70); // Somme uplands (Pozières)
    expect(h(50.07, 2.75)).toBeLessThan(170);
  });
  it('carves river valleys below the plateau', () => {
    const amiens = h(49.894, 2.3);
    expect(amiens).toBeLessThan(40);
    const plateau = h(49.97, 2.45);
    expect(plateau - h(49.905, 2.52)).toBeGreaterThan(20);
  });
  it('has sea west of the coast', () => {
    const channel = at(50.9, 1.4);
    expect(coastDistance(channel.x, channel.z)).toBeLessThan(0);
    expect(terrainHeightAt(channel.x, channel.z)).toBeLessThan(0);
    const inland = at(50.5, 2.5);
    expect(coastDistance(inland.x, inland.z)).toBeGreaterThan(0);
  });
  it('flattens aerodromes', () => {
    for (const a of AERODROMES) {
      const c = terrainHeightAt(a.x, a.z);
      for (const [dx, dz] of [
        [300, 0],
        [-300, 0],
        [0, 300],
        [0, -300],
        [200, 200],
      ]) {
        expect(Math.abs(terrainHeightAt(a.x + dx, a.z + dz) - c)).toBeLessThan(0.05);
      }
    }
  });
  it('has no cliffs: the ground is continuous away from the shoreline', () => {
    // Walk lines 1 km apart both ways across the sector in 100 m steps. Where the ground moves
    // more than 4 m in a step, halve the step to under a metre: a slope flattens out, a cliff stays.
    const step = 100;
    const cliffs: string[] = [];
    let steepSteps = 0;
    const walk = (point: (t: number) => [number, number], length: number) => {
      const height = (t: number) => terrainHeightAt(...point(t));
      let last = height(0);
      for (let t = step; t <= length; t += step) {
        const next = height(t);
        if (Math.abs(next - last) > 4) {
          steepSteps++;
          let [a, b, ha, hb] = [t - step, t, last, next];
          for (let i = 0; i < 8; i++) {
            const m = (a + b) / 2;
            const hm = height(m);
            if (Math.abs(hm - ha) > Math.abs(hb - hm)) [b, hb] = [m, hm];
            else [a, ha] = [m, hm];
          }
          const [x, z] = point(a);
          if (Math.abs(hb - ha) > 0.8 && Math.abs(coastDistance(x, z)) > 20)
            cliffs.push(`${Math.abs(hb - ha).toFixed(1)} m at ${x.toFixed(0)}, ${z.toFixed(0)}`);
        }
        last = next;
      }
    };
    for (let x = -65_000; x <= 78_000; x += 1000) walk((t) => [x, -90_000 + t], 168_000);
    for (let z = -90_000; z <= 78_000; z += 1000) walk((t) => [-65_000 + t, z], 143_000);
    expect(steepSteps).toBeGreaterThan(50); // the sector's real slopes were looked at
    expect(cliffs).toEqual([]);
  }, 60_000);
  it('brings tributaries down to the level of the river they join', () => {
    const rivers = riverPolylines();
    const level = (name: string, at: { x: number; z: number }) => {
      const r = rivers.find((q) => q.name === name)!;
      let best = 0;
      r.points.forEach((p, i) => {
        if (Math.hypot(p.x - at.x, p.z - at.z) < Math.hypot(r.points[best].x - at.x, r.points[best].z - at.z)) best = i;
      });
      return r.floor[best];
    };
    for (const [tributary, main] of [
      ['Ancre', 'Somme'],
      ['Avre', 'Somme'],
      ['Deûle', 'Lys'],
      ['Sensée', 'Escaut (Scheldt)'],
    ]) {
      const mouth = rivers.find((r) => r.name === tributary)!.points.at(-1)!;
      expect(Math.abs(level(tributary, mouth) - level(main, mouth)), `${tributary} into ${main}`).toBeLessThan(3);
    }
    // The water ribbon lies on the ground it was levelled for.
    for (const r of rivers) r.points.forEach((p, i) => expect(r.floor[i] + 0.15 - terrainHeightAt(p.x, p.z), r.name).toBeLessThan(2.5));
  });
  it(
    'is fast enough for mesh generation',
    () => {
      const { n, xs, zs } = SECTOR_POINTS;
      const ms = perCallMs((i) => terrainHeightAt(xs[i % n], zs[i % n]), 20000);
      expectPerCallUnder('terrainHeightAt', ms, 0.002);
    },
    PERF_TIMEOUT_MS,
  );
});

describe('front lines', () => {
  it('Amiens is always allied, Cambrai central through 1917', () => {
    for (const d of ['1915-07-01', '1916-09-01', '1917-06-01', '1918-04-10', '1918-08-01', '1918-10-10']) {
      expect(side(49.894, 2.296, d)).toBe('allied');
    }
    for (const d of ['1915-08-01', '1916-08-01', '1917-01-01', '1917-11-25', '1917-12-31']) {
      expect(side(50.176, 3.235, d)).toBe('central');
    }
  });
  it('Lille is central until October 1918', () => {
    for (const d of ['1915-07-01', '1916-07-01', '1917-07-01', '1918-06-01', '1918-10-01']) expect(side(50.629, 3.057, d)).toBe('central');
    expect(side(50.629, 3.057, '1918-10-25')).toBe('allied');
  });
  it('Vimy falls in April 1917', () => {
    expect(side(50.372, 2.811, '1916-06-01')).toBe('central');
    expect(side(50.372, 2.811, '1917-04-08')).toBe('central');
    expect(side(50.372, 2.811, '1917-04-20')).toBe('allied');
  });
  it('tracks the Somme, Hindenburg Line, Michael and the Lys', () => {
    expect(side(50.054, 2.686, '1916-06-01')).toBe('central'); // Thiepval before the Somme
    expect(side(50.054, 2.686, '1916-12-01')).toBe('allied');
    expect(side(50.103, 2.85, '1916-12-01')).toBe('central'); // Bapaume
    expect(side(50.103, 2.85, '1917-05-01')).toBe('allied'); // after the withdrawal
    expect(side(50.001, 2.652, '1918-04-20')).toBe('central'); // Albert taken in Michael
    expect(side(49.868, 2.519, '1918-04-20')).toBe('allied'); // Villers-Bretonneux held
    expect(side(50.739, 2.735, '1918-05-10')).toBe('central'); // Bailleul after the Lys
    expect(side(50.851, 2.885, '1918-05-10')).toBe('allied'); // Ypres never fell
    expect(side(50.9, 3.02, '1917-12-01')).toBe('allied'); // Passchendaele
    expect(side(50.9, 3.02, '1917-06-01')).toBe('central');
  });
  it('holds quiet sectors still while another moves', () => {
    const p = at(50.85, 2.95);
    const a = signedDistanceToFront(p.x, p.z, '1916-07-01');
    const b = signedDistanceToFront(p.x, p.z, '1916-09-15');
    expect(Math.abs(a - b)).toBeLessThan(30);
  });
  it('has a polyline spanning the sector north to south', () => {
    const pts = frontLineAt('1917-06-01').points;
    expect(pts[0].z).toBeLessThan(-90_000);
    expect(pts[pts.length - 1].z).toBeGreaterThan(78_000);
  });
  it('rejects a malformed date', () => {
    for (const date of ['', '1917-6-1']) {
      expect(() => frontLineAt(date)).toThrow(`Not a YYYY-MM-DD date: '${date}'`);
      expect(() => craterGridsForDate(date)).toThrow(`Not a YYYY-MM-DD date: '${date}'`);
    }
  });
  it(
    'is fast per call',
    () => {
      const { n, xs, zs } = SECTOR_POINTS;
      const ms = perCallMs((i) => (sideOfFrontAt(xs[i % n], zs[i % n], '1917-06-01') === 'allied' ? 1 : 0), 20000);
      expectPerCallUnder('sideOfFrontAt', ms, 0.0025);
    },
    PERF_TIMEOUT_MS,
  );
});

describe('land use', () => {
  it('classifies known places', () => {
    const channel = at(50.9, 1.4);
    expect(landUseAt(channel.x, channel.z, '1917-01-01')).toBe('sea');
    const lille = at(50.629, 3.057);
    expect(landUseAt(lille.x, lille.z, '1917-01-01')).toBe('town');
    const somme = at(50.03, 2.72);
    expect(['trench-zone', 'shell-cratered']).toContain(landUseAt(somme.x, somme.z, '1916-10-01'));
    const rear = at(50.2, 2.1);
    expect(craterIntensityAt(rear.x, rear.z, '1918-01-01')).toBe(0);
  });
});

describe('battle freshness', () => {
  it('is that of the latest fighting where the line holds still', () => {
    // French Flanders has not moved since 1915, and no day has seen heavier fire than this one.
    const p = frontLineAt('1916-11-18').points.find((q) => q.z > at(50.62, 2.9).z)!;
    expect(craterIntensityAt(p.x, p.z, '1916-11-18')).toBeGreaterThan(0.95);
    expect(battleFreshnessAt(p.x, p.z, '1916-11-18')).toBeCloseTo(craterIntensityAt(p.x, p.z, '1916-11-18'), 5);
  });
  it('fades to 1/e in 200 days once the front has moved on, while the craters stay', () => {
    const p = at(50.054, 2.686); // Thiepval, left behind in March 1917
    const [june, december] = ['1917-06-08', '1917-12-25'];
    expect(craterIntensityAt(p.x, p.z, june)).toBeGreaterThan(0.5);
    expect(craterIntensityAt(p.x, p.z, december)).toBe(craterIntensityAt(p.x, p.z, june));
    expect(battleFreshnessAt(p.x, p.z, june)).toBeLessThan(craterIntensityAt(p.x, p.z, june));
    expect(battleFreshnessAt(p.x, p.z, december) / battleFreshnessAt(p.x, p.z, june)).toBeCloseTo(Math.exp(-1), 5);
  });
});

describe('crater grid handoff (worker -> main thread)', () => {
  it('installed grids are used without rebuilding', () => {
    const date = '1916-02-03';
    expect(hasCraterGrids(date)).toBe(false);
    const g = craterGridsForDate('1916-02-04')!;
    // A marked copy proves queries read the installed arrays.
    installCraterGrids(
      date,
      g[0].map(() => 0.42),
      g[1].slice(),
    );
    expect(hasCraterGrids(date)).toBe(true);
    const p = at(50.29, 2.8);
    expect(craterIntensityAt(p.x, p.z, date)).toBeCloseTo(0.42, 5);
    expect(hasCraterGrids('1914-01-01')).toBe(true); // pre-war: nothing to build
  });
});
