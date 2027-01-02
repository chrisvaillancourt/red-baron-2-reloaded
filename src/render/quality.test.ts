import { describe, expect, it } from 'vitest';
import { PAINTED_REACH_M, QUALITY, paintedGroundFor, presetFor, requestedClouds, requestedGround, requestedTrees } from './quality';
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

describe('the leafy trees on each device', () => {
  it('are off on a phone, as the preset says elsewhere', () => {
    expect(presetFor(QUALITY.high, false, '').leafyTrees).toBe(true);
    expect(presetFor(QUALITY.ultra, true, '').leafyTrees).toBe(false);
    expect(presetFor(QUALITY.high, true, '').leafyTrees).toBe(false);
    expect(presetFor(QUALITY.medium, false, '').leafyTrees).toBe(false);
    // Only the trees and the clouds change.
    expect({ ...presetFor(QUALITY.high, true, ''), leafyTrees: true, volumetricClouds: QUALITY.high.volumetricClouds }).toEqual(
      QUALITY.high,
    );
  });

  it('are on or off wherever the URL asks (?trees=leafy or ?trees=round)', () => {
    expect(requestedTrees('')).toBeNull();
    expect(requestedTrees('?renderer=webgl&trees=leafy')).toBe('leafy');
    expect(requestedTrees('?trees=round')).toBe('round');
    expect(requestedTrees('?trees=bushy')).toBeNull();
    expect(presetFor(QUALITY.high, true, '?trees=leafy').leafyTrees).toBe(true);
    expect(presetFor(QUALITY.medium, true, '?trees=leafy').leafyTrees).toBe(true);
    expect(presetFor(QUALITY.high, false, '?trees=round').leafyTrees).toBe(false);
  });
});

describe('the volumetric clouds on each device', () => {
  it('are on High and Ultra on a computer, and nowhere else', () => {
    expect(presetFor(QUALITY.high, false, '').volumetricClouds).not.toBeNull();
    expect(presetFor(QUALITY.ultra, false, '').volumetricClouds).not.toBeNull();
    expect(presetFor(QUALITY.medium, false, '').volumetricClouds).toBeNull();
    expect(presetFor(QUALITY.low, false, '').volumetricClouds).toBeNull();
    // A phone pays for every line of a shader, run or not (D-145): the billboards on every preset.
    for (const q of ['low', 'medium', 'high', 'ultra'] as const) expect(presetFor(QUALITY[q], true, '').volumetricClouds).toBeNull();
    // Only the clouds and the trees change.
    expect({ ...presetFor(QUALITY.ultra, true, ''), leafyTrees: true, volumetricClouds: QUALITY.ultra.volumetricClouds }).toEqual(
      QUALITY.ultra,
    );
  });

  it('are on or off wherever the URL asks (?clouds=volumetric or ?clouds=billboard)', () => {
    expect(requestedClouds('')).toBeNull();
    expect(requestedClouds('?renderer=webgl&clouds=volumetric')).toBe('volumetric');
    expect(requestedClouds('?clouds=billboard')).toBe('billboard');
    expect(requestedClouds('?clouds=fluffy')).toBeNull();
    expect(presetFor(QUALITY.high, true, '?clouds=volumetric').volumetricClouds).toEqual(QUALITY.high.volumetricClouds);
    expect(presetFor(QUALITY.low, true, '?clouds=volumetric').volumetricClouds).not.toBeNull();
    expect(presetFor(QUALITY.medium, false, '?clouds=volumetric').volumetricClouds).not.toBeNull();
    expect(presetFor(QUALITY.ultra, false, '?clouds=billboard').volumetricClouds).toBeNull();
  });
});
