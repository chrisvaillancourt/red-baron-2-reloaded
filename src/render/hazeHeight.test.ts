import { describe, expect, it } from 'vitest';
import { heightFactorCpu } from './haze';

/** The mean density along a ray by numerical integration, for comparison. */
function numeric(y0: number, y1: number, scale: number): number {
  const n = 20_000;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const y = y0 + ((i + 0.5) / n) * (y1 - y0);
    s += Math.exp(-Math.max(0, y) / scale);
  }
  return s / n;
}

describe('haze that thins with height', () => {
  it('is the weather’s haze along the ground', () => {
    expect(heightFactorCpu(0, 0, 1100)).toBeCloseTo(1, 6);
  });

  it('is the mean density along the ray', () => {
    for (const [a, b] of [
      [0, 2000],
      [2000, 0],
      [1500, 1500],
      [300, 5000],
      [3000, 100],
    ])
      expect(heightFactorCpu(a, b, 1100)).toBeCloseTo(numeric(a, b, 1100), 3);
  });

  it('clears at altitude: a level view at 2,000 m sees several times as far', () => {
    const f = heightFactorCpu(2000, 2000, 1100);
    expect(1 / f).toBeGreaterThan(5);
    expect(1 / f).toBeLessThan(8);
  });
});
