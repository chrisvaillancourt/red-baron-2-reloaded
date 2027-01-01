import { describe, expect, it } from 'vitest';
import { SegmentIndex, type NearestHit, type Pt } from './segmentIndex';

const makeHit = (): NearestHit => ({ distance: 0, line: 0, segment: 0, t: 0, along: 0, side: 1 });

describe('SegmentIndex nearest queries', () => {
  it('answers repeated queries the same, whatever another index was asked in between', () => {
    const index = new SegmentIndex(
      [
        [
          { x: -40, z: 0 },
          { x: 40, z: 0 },
        ],
      ],
      10,
    );
    const other = new SegmentIndex(
      [
        [
          { x: 0, z: -40 },
          { x: 0, z: 40 },
        ],
      ],
      10,
    );
    const out = makeHit();
    for (let repeat = 0; repeat < 8; repeat++) {
      for (const coordinate of [-30, -10, 0, 10, 30]) {
        expect(index.nearest(coordinate, 0, Infinity, out)).toBe(out);
        expect(out).toEqual({ distance: 0, line: 0, segment: 0, t: (coordinate + 40) / 80, along: coordinate + 40, side: 1 });
        expect(other.nearest(0, coordinate).distance).toBe(0);
      }
    }
  });

  it('excludes the exact distance bound and finds a segment after bounded misses', () => {
    const index = new SegmentIndex(
      [
        [
          { x: -20, z: 0 },
          { x: 20, z: 0 },
        ],
      ],
      10,
    );
    const out = makeHit();
    index.nearest(0, 5, 6, out);
    for (const bound of [0, 4, 5]) {
      expect(index.nearest(0, 5, bound, out)).toBe(out);
      expect(out.distance).toBe(Infinity);
      expect(out.line).toBe(-1);
    }
    expect(index.nearest(0, 5, 5.01, out)).toEqual({ distance: 5, line: 0, segment: 0, t: 0.5, along: 20, side: 1 });
    expect(index.nearest(500, -500, 20).distance).toBe(Infinity);
    expect(index.nearest(0, 5).distance).toBe(5);
  });

  it('breaks equal-distance ties by ascending perimeter columns then rows', () => {
    const columns = new SegmentIndex(
      [
        [
          { x: 10, z: -1 },
          { x: 10, z: 1 },
        ],
        [
          { x: -10, z: -1 },
          { x: -10, z: 1 },
        ],
      ],
      10,
    );
    expect(columns.nearest(0, 0).line).toBe(1);
    const rows = new SegmentIndex(
      [
        [
          { x: 1, z: 10 },
          { x: 2, z: 10 },
        ],
        [
          { x: 1, z: -10 },
          { x: 2, z: -10 },
        ],
      ],
      10,
    );
    expect(rows.nearest(0, 0).line).toBe(1);
    const sameBucket = new SegmentIndex(
      [
        [
          { x: 1, z: 0 },
          { x: 1, z: 9 },
        ],
        [
          { x: 9, z: 0 },
          { x: 9, z: 9 },
        ],
      ],
      10,
    );
    expect(sameBucket.nearest(5, 5).line).toBe(0);
  });

  it('projects correctly at negative cell coordinates and exact bucket boundaries', () => {
    const index = new SegmentIndex(
      [
        [
          { x: -20, z: -20 },
          { x: -20, z: 20 },
        ],
      ],
      10,
    );
    for (const x of [-30, -20, -10, 0]) {
      const hit = index.nearest(x, -10);
      expect(hit).toEqual({ distance: Math.abs(x + 20), line: 0, segment: 0, t: 0.25, along: 10, side: x <= -20 ? 1 : -1 });
    }
  });

  it('uses the shared corner pseudo-normal rather than the winning segment normal', () => {
    const index = new SegmentIndex(
      [
        [
          { x: 0, z: 10 },
          { x: 0, z: 0 },
          { x: 10, z: 10 },
        ],
      ],
      2,
    );
    const hit = index.nearest(1, -2);
    expect(hit.segment).toBe(0);
    expect(hit.t).toBe(1);
    expect(hit.along).toBe(10);
    expect(hit.side).toBe(-1);
    expect(index.signedDistance(1, -2)).toBe(-Math.sqrt(5));
    expect(index.signedDistance(2, 4)).toBeGreaterThan(0);
    expect(index.signedDistance(-2, 4)).toBeLessThan(0);
  });
});

describe('SegmentIndex against a check of every segment', () => {
  const CELL = 10;
  /** Meandering lines on a half-metre grid: corners, exact ties and segments along cell borders are common. */
  let state = 1917;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  const lines: Pt[][] = Array.from({ length: 7 }, (_, k) => {
    let p = { x: -60 + 15 * k, z: -80 };
    return Array.from(
      { length: 5 + 12 * k },
      () => (p = { x: p.x + Math.round(random() * 40 - 20) / 2, z: p.z + Math.round(random() * 24 - 6) / 2 }),
    );
  });
  const index = new SegmentIndex(lines, CELL);

  interface Candidate extends Pick<NearestHit, 'distance' | 'line' | 'segment' | 't'> {
    /** Columns then rows of cells the segment's bounding box covers. */
    cells: [number, number, number, number];
  }
  /** Every segment's own nearest point, in line order. */
  function candidates(x: number, z: number): Candidate[] {
    return lines.flatMap((pts, line) =>
      pts.slice(1).flatMap((b, segment) => {
        const a = pts[segment];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (len === 0) return [];
        const t = Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / (len * len)));
        const dx = a.x + (b.x - a.x) * t - x;
        const dz = a.z + (b.z - a.z) * t - z;
        const cell = (v: number) => Math.floor(v / CELL);
        return [
          {
            distance: Math.sqrt(dx * dx + dz * dz),
            line,
            segment,
            t,
            cells: [cell(Math.min(a.x, b.x)), cell(Math.max(a.x, b.x)), cell(Math.min(a.z, b.z)), cell(Math.max(a.z, b.z))],
          },
        ];
      }),
    );
  }
  /** Closest first; ties by `order`, compared element by element. */
  function closest(all: Candidate[], order: (c: Candidate) => number[]): Candidate {
    return all.reduce((a, b) => {
      if (a.distance !== b.distance) return a.distance < b.distance ? a : b;
      const [ka, kb] = [order(a), order(b)];
      const i = ka.findIndex((v, k) => v !== kb[k]);
      return i < 0 || ka[i] < kb[i] ? a : b;
    });
  }
  const points = Array.from({ length: 4000 }, (_, i): Pt =>
    i % 4
      ? { x: Math.round(random() * 360 - 180) / 2, z: Math.round(random() * 400 - 200) / 2 }
      : { x: (random() - 0.5) * 900, z: (random() - 0.5) * 900 },
  );

  it('finds the nearest segment, ties going to the cell met first outward from the query', () => {
    let ties = 0;
    for (const { x, z } of points) {
      const all = candidates(x, z);
      const [cx, cz] = [Math.floor(x / CELL), Math.floor(z / CELL)];
      const want = closest(all, ({ cells: [x0, x1, z0, z1] }) => {
        const ring = Math.max(0, x0 - cx, cx - x1, z0 - cz, cz - z1);
        return [ring, Math.max(cx - ring, x0), Math.max(cz - ring, z0)];
      });
      ties += +(all.filter((c) => c.distance === want.distance).length > 1);
      for (const cap of [Infinity, want.distance + 1e-6]) {
        const { distance, line, segment, t } = index.nearest(x, z, cap);
        expect({ distance, line, segment, t }).toEqual({ distance: want.distance, line: want.line, segment: want.segment, t: want.t });
      }
      expect(index.nearest(x, z, want.distance).line).toBe(-1);
    }
    expect(ties).toBeGreaterThan(500);
  });

  it('finds the nearest point of every line in reach, ties going to the lowest cell column, then row', () => {
    let ties = 0;
    for (const { x, z } of points) {
      const reach = 5 + random() * 40;
      const [cx0, cz0] = [Math.floor((x - reach) / CELL), Math.floor((z - reach) / CELL)];
      const near = candidates(x, z).filter((c) => c.distance < reach);
      const want = [...new Set(near.map((c) => c.line))].map((line) => {
        const own = near.filter((c) => c.line === line);
        const best = closest(own, ({ cells: [x0, , z0] }) => [Math.max(cx0, x0), Math.max(cz0, z0)]);
        ties += +(own.filter((c) => c.distance === best.distance).length > 1);
        return { distance: best.distance, line, segment: best.segment, t: best.t };
      });
      const got = index.nearestPerLine(x, z, reach);
      expect(got.hits.slice(0, got.count).sort((a, b) => a.line - b.line)).toEqual(want);
    }
    expect(ties).toBeGreaterThan(500);
  });

  it('costs far less for neighbouring points', () => {
    const line = Array.from({ length: 16_385 }, (_, i): Pt => ({ x: 3000 * Math.sin(i / 900), z: 10 * i }));
    const long = new SegmentIndex([line], 500);
    const checkAll = (x: number, z: number) => {
      let best = Infinity;
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        const [dx, dz] = [b.x - a.x, b.z - a.z];
        const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
        best = Math.min(best, Math.hypot(a.x + dx * t - x, a.z + dz * t - z));
      }
      return best;
    };
    /** Milliseconds a query, going over a 64-point-wide grid as the scenery builders do. */
    const fastest = (query: (x: number, z: number) => number, count: number) => {
      let best = Infinity;
      for (let run = 0; run < 10; run++) {
        const t0 = performance.now();
        for (let i = 0; i < count; i++) query(30 * (i % 64), 80_000 + 30 * Math.floor(i / 64));
        best = Math.min(best, (performance.now() - t0) / count);
      }
      return best;
    };
    // Compared in one run, so a slow or busy machine slows both.
    const ratio = fastest(checkAll, 32) / fastest((x, z) => long.nearest(x, z).distance, 4096);
    expect(ratio).toBeGreaterThan(10);
  });
});
