import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { cirrusFor } from './cirrus';

const w = (cover: number): Weather => ({
  cloudCover: cover,
  cloudBaseM: 1500,
  cloudTopM: 2300,
  wind: [0, 0, 0],
  visibilityM: 30_000,
  turbulence: 0,
});

describe('high thin cloud', () => {
  it('is the same every time for a date and weather', () => {
    expect(cirrusFor('1917-07-01', w(0.4))).toEqual(cirrusFor('1917-07-01', w(0.4)));
  });

  it('comes on some days and not others, and is hidden by a solid overcast', () => {
    const days = Array.from(
      { length: 60 },
      (_, i) => `1917-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + Math.floor(i / 12) + (i % 7)).padStart(2, '0')}`,
    );
    const withCirrus = days.filter((d) => cirrusFor(d, w(0.3)).cirrus > 0).length;
    const withAlto = days.filter((d) => cirrusFor(d, w(0.3)).altocumulus > 0).length;
    expect(withCirrus).toBeGreaterThan(30);
    expect(withCirrus).toBeLessThan(60);
    expect(withAlto).toBeGreaterThan(5);
    expect(withAlto).toBeLessThan(40);
    for (const d of days) expect(cirrusFor(d, w(0.95)).cirrus).toBe(0);
  });
});
