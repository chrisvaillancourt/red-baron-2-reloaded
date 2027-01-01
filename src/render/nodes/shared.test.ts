import { describe, expect, it } from 'vitest';
import { linearToDisplay } from '../sky';
import { DISPLAY_MAX, displayToLinearCpu } from './shared';

describe('displayToLinear', () => {
  it('inverts the tone map and sRGB encoding', () => {
    for (const d of [[0.5, 0.5, 0.5], [1, 0.45, 0.12].map((v) => v * 0.8), [0.05, 0.1, 0.3]] as [number, number, number][]) {
      const back = linearToDisplay(displayToLinearCpu(d), 1);
      for (let c = 0; c < 3; c++) expect(back[c]).toBeCloseTo(d[c], 2);
    }
  });

  it('comes within 0.04 of saturated colours ACES cannot reach (the tracer orange)', () => {
    const d: [number, number, number] = [0.9, 0.77, 0.2];
    const back = linearToDisplay(displayToLinearCpu(d), 1);
    for (let c = 0; c < 3; c++) expect(Math.abs(back[c] - d[c])).toBeLessThan(0.04);
  });

  it('gives bright but finite radiance for a clipped display value', () => {
    const l = displayToLinearCpu([1, 1, 1]);
    expect(linearToDisplay(l, 1)[0]).toBeCloseTo(DISPLAY_MAX, 2);
    expect(l[0]).toBeGreaterThan(2);
    expect(Number.isFinite(l[0])).toBe(true);
  });
});
