import { describe, expect, it } from 'vitest';
import { PAINTED_REACH_M, QUALITY, paintedGroundFor, requestedGround } from './quality';
import { coverageHalfWidth } from './terrain/paintedGroundPlan';

describe('the painted ground on each preset', () => {
  it('is painted unless the URL asks for the computed ground', () => {
    expect(requestedGround('')).toBe('painted');
    expect(requestedGround('?ground=painted')).toBe('painted');
    expect(requestedGround('?renderer=webgl&ground=computed')).toBe('computed');
    expect(paintedGroundFor(QUALITY.high, 'computed', false)).toBeNull();
  });

  it('is 2048 on Ultra, 1024 on Low and on phones, and reaches as far on every preset', () => {
    expect(paintedGroundFor(QUALITY.ultra, 'painted', false)?.size).toBe(2048);
    expect(paintedGroundFor(QUALITY.low, 'painted', false)?.size).toBe(1024);
    expect(paintedGroundFor(QUALITY.ultra, 'painted', true)?.size).toBe(1024);
    for (const q of Object.values(QUALITY))
      for (const phone of [false, true]) {
        const p = paintedGroundFor(q, 'painted', phone)!;
        const step = Math.max(2, Math.round(p.size / 128));
        expect(coverageHalfWidth(p.levels - 1, 0.25, p.size, step)).toBeGreaterThanOrEqual(PAINTED_REACH_M);
        expect(coverageHalfWidth(p.levels - 2, 0.25, p.size, step)).toBeLessThan(PAINTED_REACH_M);
        // Blocks of a sixteenth of a side (paintedGroundPlan.ts) must be whole texels.
        expect(p.size % 16).toBe(0);
      }
  });
});
