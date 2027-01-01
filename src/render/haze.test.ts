import { describe, expect, it } from 'vitest';
import { displayToLinear, HAZE_GAMMA, hazeMixCpu } from './haze';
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

// Today's WebGL game mixed haze after tone mapping: mix(display(c), fogDisplay, k). The new renderer mixes before
// it, in the perceptual space hazeMix uses. The exponent is the one that comes closest over typical colors.
const GROUND: Rgb[] = [
  [0.06, 0.08, 0.035], // pasture in sun
  [0.025, 0.035, 0.02], // woods
  [0.12, 0.1, 0.07], // chalk and mud
];
const CLOUD: Rgb[] = [
  [1.1, 1.05, 1.0], // lit side
  [0.35, 0.37, 0.42], // shadow side
];
const SKY: Rgb[] = [[0.25, 0.4, 0.75]];
const FOG_DISPLAY: Rgb[] = [
  [0.75, 0.8, 0.86], // clear morning
  [0.66, 0.68, 0.7], // overcast
  [0.86, 0.78, 0.66], // low sun
];
type Rgb = [number, number, number];

/** Mean absolute display error (0..1 per channel) of hazing with exponent g, against today's mix. */
function hazeError(g: number): number {
  let sum = 0;
  let n = 0;
  for (const c of [...GROUND, ...CLOUD, ...SKY])
    for (const fd of FOG_DISPLAY) {
      const fl = displayToLinear(fd);
      for (const k of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]) {
        const cd = linearToDisplay(c, 1);
        const today = cd.map((v, i) => v + (fd[i] - v) * k);
        const now = linearToDisplay(hazeMixCpu(c, fl, k, g), 1);
        for (let i = 0; i < 3; i++) sum += Math.abs(now[i] - today[i]);
        n += 3;
      }
    }
  return sum / n;
}

describe('hazeMix', () => {
  it('uses the exponent that comes closest to the haze mixed after tone mapping', () => {
    const grid = Array.from({ length: 77 }, (_, i) => 0.04 + i * 0.01);
    const best = grid.reduce((a, b) => (hazeError(b) < hazeError(a) ? b : a));
    // The error is flat from about 0.1 to 0.2 (0.0116 to 0.0121); 1/2.2 gives 0.0225 and a linear mix 0.053.
    expect(Math.abs(HAZE_GAMMA - best)).toBeLessThanOrEqual(0.03);
    // Far closer than a plain linear mix, which makes distant things too hazy.
    expect(hazeError(HAZE_GAMMA)).toBeLessThan(hazeError(1) / 2);
    expect(hazeError(HAZE_GAMMA)).toBeLessThan(0.013);
  });

  it('keeps fully hazed pixels at the fog color and unhazed ones unchanged', () => {
    const fl = displayToLinear([0.75, 0.8, 0.86]);
    expect(hazeMixCpu([2, 1, 0.5], fl, 1)[0]).toBeCloseTo(fl[0], 6);
    expect(hazeMixCpu([2, 1, 0.5], fl, 0)[0]).toBeCloseTo(2, 6);
  });
});
