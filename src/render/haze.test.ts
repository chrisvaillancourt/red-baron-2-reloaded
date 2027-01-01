import { describe, expect, it } from 'vitest';
import { displayToLinear, HAZE_KNEE, hazeMixCpu } from './haze';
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

// Today's WebGL game mixed haze after tone mapping: mix(display(c), fogDisplay, k). The new renderer mixes on
// display values too, before the tone map, so the part-hazed distance is as light as it was.
type Rgb = [number, number, number];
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

describe('hazeMix', () => {
  it('mixes exactly as the haze mixed after tone mapping, below the knee', () => {
    let worst = 0;
    for (const c of [...GROUND, ...CLOUD, ...SKY])
      for (const fd of FOG_DISPLAY) {
        const fl = displayToLinear(fd);
        for (const k of [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1]) {
          const cd = linearToDisplay(c, 1);
          const now = linearToDisplay(hazeMixCpu(c, fl, k), 1);
          for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(now[i] - (cd[i] + (fd[i] - cd[i]) * k)));
        }
      }
    // Under a fifth of one 8-bit level.
    expect(worst).toBeLessThan(0.0008);
  });

  it('keeps fully hazed pixels at the fog color and unhazed ones unchanged, bright ones included', () => {
    const fl = displayToLinear([0.75, 0.8, 0.86]);
    expect(hazeMixCpu([2, 1, 0.5], fl, 1)[0]).toBeCloseTo(fl[0], 4);
    expect(hazeMixCpu([2, 1, 0.5], fl, 0)[0]).toBeCloseTo(2, 4);
    expect(hazeMixCpu([12, 11, 10], fl, 0)[0]).toBeCloseTo(12, 3);
  });

  it('fades something brighter than white smoothly, never darker than the haze over a dimmer one', () => {
    const fl = displayToLinear([0.75, 0.8, 0.86]);
    for (const k of [0.1, 0.4, 0.7]) {
      let last = 0;
      for (const v of [1, 2, HAZE_KNEE - 0.01, HAZE_KNEE + 0.01, 4, 8]) {
        const h = hazeMixCpu([v, v, v], fl, k)[1];
        expect(h).toBeGreaterThan(last);
        last = h;
      }
      // No step at the knee.
      const a = hazeMixCpu([HAZE_KNEE - 0.001, HAZE_KNEE - 0.001, HAZE_KNEE - 0.001], fl, k)[1];
      const b = hazeMixCpu([HAZE_KNEE + 0.001, HAZE_KNEE + 0.001, HAZE_KNEE + 0.001], fl, k)[1];
      expect(Math.abs(b - a)).toBeLessThan(0.01);
    }
  });
});
