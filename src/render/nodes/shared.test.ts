import { describe, expect, it } from 'vitest';
import { linearToDisplay } from '../sky';
import { DISPLAY_MAX, displayToLinearCpu, seeThroughCpu } from './shared';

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

describe('seeThrough', () => {
  // Display-space blend of the WebGL game vs linear blend then gamma, for a luminance pair.
  const g = 1 / 2.2;
  const display = (a: number, f: number, b: number) => a * Math.pow(f, g) + (1 - a) * Math.pow(b, g);
  const linear = (a: number, f: number, b: number) => Math.pow(a * f + (1 - a) * b, g);

  it('makes a linear blend match the display blend over the reference background', () => {
    for (const [f, b] of [
      [1.2, 0.3],
      [0.01, 0.5],
    ])
      for (const a of [0.1, 0.5, 0.9]) expect(linear(seeThroughCpu(a, f, b), f, b)).toBeCloseTo(display(a, f, b), 5);
  });

  it('thins a bright edge on a dark background and thickens a dark one on a bright background', () => {
    expect(seeThroughCpu(0.5, 1.2, 0.3)).toBeLessThan(0.5);
    expect(seeThroughCpu(0.5, 0.01, 0.5)).toBeGreaterThan(0.5);
  });

  it('keeps alpha where foreground and background match, and keeps 0 and 1', () => {
    expect(seeThroughCpu(0.4, 0.5, 0.5)).toBe(0.4);
    expect(seeThroughCpu(0, 1, 0.2)).toBeCloseTo(0, 6);
    expect(seeThroughCpu(1, 1, 0.2)).toBeCloseTo(1, 6);
  });
});
