import { describe, expect, it } from 'vitest';
import { displayToLinear } from './hazeColor';
import { linearToDisplay } from './sky';

describe('displayToLinear', () => {
  it('finds the linear colour that tone-maps back to a haze colour, well inside one 8-bit step', () => {
    for (const d of [
      [0.78, 0.82, 0.86],
      [0.55, 0.5, 0.45],
      [0.2, 0.25, 0.3],
      [0.92, 0.9, 0.88],
    ] as [number, number, number][]) {
      const back = linearToDisplay(displayToLinear(d), 1);
      for (let c = 0; c < 3; c++) expect(back[c]).toBeCloseTo(d[c], 3);
    }
  });

  it('gives brighter linear values for brighter display values', () => {
    const a = displayToLinear([0.5, 0.5, 0.5]);
    const b = displayToLinear([0.7, 0.7, 0.7]);
    expect(b[1]).toBeGreaterThan(a[1]);
  });
});
