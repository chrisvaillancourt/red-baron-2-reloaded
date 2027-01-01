import { describe, expect, it } from 'vitest';
import { AERODROMES } from '../data/aerodromes';
import { terrainHeightAt } from '../world/terrain';
import { createHeightCache } from './heightCache';

describe('height cache', () => {
  it('tracks the exact terrain closely across the sector and on aerodromes', () => {
    const cache = createHeightCache(terrainHeightAt);
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const errs: number[] = [];
    // Clustered samples (tiles are expensive to build; keep the test fast).
    for (let c = 0; c < 6; c++) {
      const cx = -50_000 + rnd() * 110_000;
      const cz = -80_000 + rnd() * 150_000;
      for (let i = 0; i < 150; i++) {
        const x = cx + rnd() * 900;
        const z = cz + rnd() * 900;
        errs.push(Math.abs(cache(x, z) - terrainHeightAt(x, z)));
      }
    }
    for (const a of AERODROMES.slice(0, 6)) {
      for (let i = 0; i < 20; i++) {
        const x = a.x + (rnd() - 0.5) * 400;
        const z = a.z + (rnd() - 0.5) * 400;
        errs.push(Math.abs(cache(x, z) - terrainHeightAt(x, z)));
      }
    }
    errs.sort((a, b) => a - b);
    const mean = errs.reduce((s, e) => s + e, 0) / errs.length;
    const p99 = errs[Math.floor(errs.length * 0.99)];
    expect(mean).toBeLessThan(0.3);
    expect(p99).toBeLessThan(1.5);
  });

  it('is exact at sample points and continuous across tile edges', () => {
    const cache = createHeightCache(terrainHeightAt);
    expect(cache(0, 0)).toBeCloseTo(terrainHeightAt(0, 0), 3);
    expect(cache(1024, 2048)).toBeCloseTo(terrainHeightAt(1024, 2048), 3);
    const a = cache(1023.999, 500);
    const b = cache(1024.001, 500);
    expect(Math.abs(a - b)).toBeLessThan(0.05);
  });

  it('samples only the corners of the cell asked about, and each one once', () => {
    const asked: string[] = [];
    const cache = createHeightCache((x, z) => {
      asked.push(`${x},${z}`);
      return x + z;
    });
    // No query may pay for a whole tile: that was a 4-5 ms hitch each time a flight reached new ground.
    expect(cache(16, 16)).toBe(32);
    expect(asked.sort()).toEqual(['0,0', '0,32', '32,0', '32,32']);
    expect(cache(20, 5)).toBe(25);
    expect(asked.length).toBe(4);
    expect(cache(40, 16)).toBe(56); // the next cell shares an edge
    expect(asked.length).toBe(6);
  });

  it('retains a frequently sampled tile while evicting cold tiles at the bound', () => {
    let calls = 0;
    const cache = createHeightCache((x, z) => {
      calls++;
      return x + z;
    });
    expect(cache(16, 16)).toBe(32);
    for (let tx = 1; tx <= 1200; tx++) {
      cache(tx * 1024 + 16, 16);
      const before = calls;
      expect(cache(16, 16)).toBe(32);
      expect(calls).toBe(before);
      expect(cache.tileCount).toBeLessThanOrEqual(600);
    }
    expect(cache.tileCount).toBe(600);
    const before = calls;
    expect(cache(1040, 16)).toBe(1056);
    expect(calls - before).toBe(4);
    expect(cache.tileCount).toBe(600);
  });

  it('prefetches inclusive square bounds and refreshes already cached tiles', () => {
    let calls = 0;
    const cache = createHeightCache((x, z) => {
      calls++;
      return x + z;
    });
    cache.prefetch(0, 0, 1024);
    expect(cache.tileCount).toBe(9);
    const prefetched = calls;
    for (const x of [-1000, 16, 1040])
      for (const z of [-1000, 16, 1040]) {
        expect(cache(x, z)).toBe(x + z);
      }
    expect(calls).toBe(prefetched);
    for (let tx = 2; tx <= 592; tx++) cache(tx * 1024, 0);
    expect(cache.tileCount).toBe(600);
    cache.prefetch(0, 0, 0);
    expect(calls).toBe(prefetched + 591 * 4);
    for (let tx = 593; tx <= 1191; tx++) cache(tx * 1024, 0);
    const before = calls;
    expect(cache(16, 16)).toBe(32);
    expect(calls).toBe(before);
    expect(cache(-1000, -1000)).toBe(-2000);
    expect(calls - before).toBe(4);
    expect(cache.tileCount).toBe(600);
  });

  it('preserves bilinear interpolation and Float32 samples after recycling', () => {
    const cache = createHeightCache((x, z) => x * x + 2 * z * z + 1 / 3);
    const positive = cache(16, 8);
    const negative = cache(-16, -8);
    expect(positive).toBeCloseTo(1024 + 1 / 3, 3);
    expect(negative).toBeCloseTo(1024 + 1 / 3, 3);
    expect(cache(0, 0)).toBe(Math.fround(1 / 3));
    for (let tx = 1; tx <= 601; tx++) cache(tx * 1024, 0);
    expect(cache(16, 8)).toBe(positive);
    expect(cache(-16, -8)).toBe(negative);
    expect(cache(0, 0)).toBe(Math.fround(1 / 3));
  });

  it('stays correct when exact sampling throws', () => {
    let fail = false;
    const cache = createHeightCache((x, z) => {
      if (fail) throw new Error('sampling failed');
      return x + z;
    });
    for (let tx = 0; tx < 600; tx++) cache(tx * 1024, 0);
    fail = true;
    expect(() => cache(600 * 1024, 0)).toThrow('sampling failed');
    expect(cache(599 * 1024, 0)).toBe(599 * 1024); // already sampled
    fail = false;
    expect(cache(600 * 1024, 0)).toBe(600 * 1024);
    expect(cache(0, 0)).toBe(0);
    expect(cache.tileCount).toBe(600);
  });

  it('does not store a sample in a tile recycled by a nested exact callback', () => {
    let nest = false;
    const cache = createHeightCache((x, z) => {
      if (nest) {
        nest = false;
        for (let tx = 1; tx <= 600; tx++) cache(tx * 1024 + 16, 16); // recycles every tile, the caller's too
      }
      return x + z;
    });
    nest = true;
    expect(cache(16, 16)).toBe(32);
    // The caller's entry now holds tile 600: ask for it first, before the loop below recycles it again.
    expect(cache(600 * 1024 + 16, 16)).toBe(600 * 1024 + 32);
    for (let tx = 0; tx <= 600; tx++) expect(cache(tx * 1024 + 16, 16)).toBe(tx * 1024 + 32);
  });
});
