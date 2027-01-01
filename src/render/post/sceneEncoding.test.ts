import { describe, expect, it } from 'vitest';
import { displayToLinearCpu } from '../nodes/shared';
import { SCENE_MAX, sceneDecodeCpu, sceneEncodeCpu } from './sceneEncoding';

describe('sceneEncoding', () => {
  it('gives the light back, up to its limit', () => {
    for (const c of [0, 0.001, 0.05, 0.4, 1, 5, 30]) expect(sceneDecodeCpu(sceneEncodeCpu(c))).toBeCloseTo(c, 6);
    expect(sceneDecodeCpu(3)).toBe(SCENE_MAX); // added-up fire
    expect(SCENE_MAX).toBeGreaterThan(30);
  });

  it('averages like display values: half a pixel of dark wing over a bright sky', () => {
    const grey = (display: number) => displayToLinearCpu([display, display, display])[1];
    const stored = (sceneEncodeCpu(grey(0.08)) + sceneEncodeCpu(grey(0.88))) / 2;
    expect(Math.abs(sceneDecodeCpu(stored) - grey(0.48))).toBeLessThan(0.02);
    // Averaged as light it would be far brighter.
    expect((grey(0.08) + grey(0.88)) / 2).toBeGreaterThan(2 * grey(0.48));
  });
});
