import { describe, expect, it } from 'vitest';
import { GLOW_KNEE, glowWeightCpu } from './postFx';

// The glow's bright pass works on display values, as the WebGL game's did: a white sky may add only what is above
// the threshold, and sky or sunlit cloud below it none at all.
describe('glow bright pass', () => {
  const threshold = 0.86;

  it('passes no more of a white sky than the part above the threshold', () => {
    expect(glowWeightCpu([1, 1, 1], threshold)).toBeCloseTo(1 - threshold, 6);
  });

  it('passes nothing a knee below the threshold (a bright blue sky, a lit cloud)', () => {
    expect(glowWeightCpu([0.62, 0.74, 0.86 - GLOW_KNEE], threshold)).toBeCloseTo(0, 12);
    expect(glowWeightCpu([0.7, 0.7, 0.7], threshold)).toBe(0);
  });

  it('starts softly inside the knee and keeps growing with brightness', () => {
    const w = [0.8, 0.84, 0.86, 0.9, 0.95, 1].map((l) => glowWeightCpu([l, l * 0.9, l * 0.7], threshold));
    expect(w[0]).toBeGreaterThan(0);
    expect(w[0]).toBeLessThan(0.01);
    for (let i = 1; i < w.length; i++) expect(w[i]).toBeGreaterThan(w[i - 1]);
  });
});
