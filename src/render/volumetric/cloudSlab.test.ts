/**
 * The overcast deck's base, as the render draws it (slabCpu): soft rolls and lumpy cells, no steep folds, and all of it
 * inside the march's band (docs/world.md, "Clouds, haze and high cloud").
 */
import { describe, expect, it } from 'vitest';
import type { Weather } from '../../core/types';
import { buildCloudNoise } from './cloudNoise';
import { CloudMap, NOISE_STATS, overcastSlab, SLAB_ROLL, slabCpu, slabExtent, TEAR_TOP_M } from './cloudShape';

const noise = buildCloudNoise();
const weather: Weather = { cloudCover: 0.9, cloudBaseM: 900, cloudTopM: 2480, wind: [5, 0, 1.5], visibilityM: 12_000, turbulence: 0.2 };
const s = { map: new CloudMap(8000), noise, weather };
const slab = overcastSlab(weather)!;

/** The lowest height (m) with cloud in column (x, z), searching 5 m at a time, or null. */
function baseAt(x: number, z: number): number | null {
  for (let y = slab.lo - 600; y < slab.hi; y += 5) if (slabCpu(s, slab, x, y, z) > 0.05) return y;
  return null;
}

describe('the overcast deck', () => {
  // Four lines of columns 100 m apart, 24 km long (gaps between cells left out).
  const lines: number[][] = [1234, 9876, 20_500, 31_000].map((z) => {
    const b: number[] = [];
    for (let i = 0; i < 240; i++) b.push(baseAt(i * 100 + 37, z) ?? NaN);
    return b;
  });
  const bases = lines.flat().filter((b) => Number.isFinite(b) && b < slab.lo + 300);

  it('has a base inside the band, everywhere', () => {
    const e = slabExtent(slab);
    expect(bases.length).toBeGreaterThan(150);
    for (const b of bases) expect(b).toBeGreaterThan(e.lo);
    for (let i = 0; i < 400; i++) {
      for (let y = e.hi; y < e.hi + 400; y += 20) expect(slabCpu(s, slab, i * 61, y, i * 37)).toBe(0);
    }
  });

  it('rolls gently: no folds, but lumpy cells', () => {
    // The 5th to 95th percentile (a gap between cells has its first cloud high up).
    const sorted = [...bases].sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.05)];
    const hi = sorted[Math.floor(sorted.length * 0.95)];
    // It rolled ±450 m on 55° slopes, smooth folds of cloth seen at a grazing angle.
    expect(hi - lo).toBeLessThan(300);
    expect(hi - lo).toBeGreaterThan(60);
    let steps = 0;
    for (let i = 1; i < bases.length; i++) steps += Math.abs(bases[i] - bases[i - 1]);
    // Lumpy within a few hundred metres (cells and tears), not one smooth sheet.
    expect(steps / (bases.length - 1)).toBeGreaterThan(6);
  });
});

describe('the tears in the deck', () => {
  it('lift the base no higher than TEAR_TOP_M, where the march stops reading them', () => {
    const rag = (1 - NOISE_STATS.shape.mean) / NOISE_STATS.shape.sd;
    expect(2 * SLAB_ROLL.hang + rag * SLAB_ROLL.tear + 80).toBeLessThanOrEqual(TEAR_TOP_M);
  });
});
