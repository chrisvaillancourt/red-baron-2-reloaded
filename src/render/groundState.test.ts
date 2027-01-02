import { describe, expect, it } from 'vitest';
import type { TimeOfDay, Weather } from '../core/types';
import { groundStateFor } from './groundState';

const fair: Weather = { cloudCover: 0.3, cloudBaseM: 1500, cloudTopM: 2500, wind: [4, 0, 0], visibilityM: 25_000, turbulence: 0.1 };
const rain: Weather = { cloudCover: 1, cloudBaseM: 450, cloudTopM: 2500, wind: [8, 0, 0], visibilityM: 6000, turbulence: 0.3 };

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

describe('groundStateFor: snow', () => {
  it('lies through the great frost of January and February 1917', () => {
    for (const d of ['1917-01-25', '1917-02-03', '1917-02-10']) expect(groundStateFor(d, 'midday', fair).snow, d).toBeGreaterThan(0.8);
  });

  it('never lies from May to October', () => {
    for (const d of days('1915-05-01', '1918-10-31').filter((d) => Number(d.slice(5, 7)) >= 5 && Number(d.slice(5, 7)) <= 10))
      expect(groundStateFor(d, 'midday', fair).snow, d).toBe(0);
  });

  it('is rare enough to be special: a few weeks a winter, never most of it', () => {
    for (const [from, to] of [
      ['1915-11-01', '1916-03-31'],
      ['1916-11-01', '1917-03-31'],
      ['1917-11-01', '1918-03-31'],
    ]) {
      const all = days(from, to);
      const snowy = all.filter((d) => groundStateFor(d, 'midday', fair).snow > 0.2).length;
      expect(snowy, from).toBeGreaterThanOrEqual(10);
      expect(snowy / all.length, from).toBeLessThan(0.35);
    }
  });

  it('thins as it thaws, then goes', () => {
    const lying = groundStateFor('1917-02-10', 'midday', fair);
    const thaw = groundStateFor('1917-02-18', 'midday', fair);
    expect(thaw.thaw).toBeGreaterThan(0.3);
    expect(thaw.snow).toBeGreaterThan(0);
    expect(thaw.snow).toBeLessThan(lying.snow);
    expect(lying.thaw).toBeLessThan(thaw.thaw);
    expect(groundStateFor('1917-03-05', 'midday', fair).snow).toBe(0);
  });

  it('gives the same answer for the same day, whatever else was asked before', () => {
    const a = groundStateFor('1916-01-12', 'morning', fair);
    groundStateFor('1917-01-30', 'dusk', rain);
    expect(groundStateFor('1916-01-12', 'morning', fair)).toEqual(a);
  });

  it('handles days outside the war with the same kind of winter', () => {
    for (const w of [1900, 1913, 1914, 1918, 1930]) {
      const all = days(`${w}-11-01`, `${w + 1}-03-31`);
      const snowy = all.filter((d) => groundStateFor(d, 'midday', fair).snow > 0.2).length;
      expect(snowy, String(w)).toBeGreaterThanOrEqual(10);
      expect(snowy / all.length, String(w)).toBeLessThan(0.35);
    }
    expect(groundStateFor('1913-07-01', 'midday', fair).snow).toBe(0);
  });
});

describe('groundStateFor: frost', () => {
  it('whitens a clear winter morning without snow, not a summer one or an overcast noon', () => {
    const d = '1916-12-20';
    expect(groundStateFor(d, 'midday', fair).snow).toBe(0);
    expect(groundStateFor(d, 'dawn', { ...fair, cloudCover: 0.1 }).frost).toBeGreaterThan(0.5);
    expect(groundStateFor(d, 'midday', rain).frost).toBeLessThan(0.2);
    expect(groundStateFor('1917-07-01', 'dawn', { ...fair, cloudCover: 0 }).frost).toBe(0);
  });
});

describe('groundStateFor: wetness', () => {
  it('is wet in rain and dry on a fair summer day', () => {
    expect(groundStateFor('1917-07-15', 'midday', rain).wet).toBeGreaterThan(0.75);
    expect(groundStateFor('1917-07-15', 'midday', fair).wet).toBeLessThan(0.2);
  });

  it('is damper in autumn and winter than in summer, in the same weather', () => {
    const w = (d: string) => groundStateFor(d, 'midday', fair).wet;
    expect(w('1917-11-10')).toBeGreaterThan(w('1917-07-10') + 0.25);
    expect(w('1917-10-20')).toBeGreaterThan(w('1917-06-20'));
  });

  it('grows with the overcast: heavy low cloud is damper than broken cloud', () => {
    const w = (c: Partial<Weather>) => groundStateFor('1917-05-10', 'midday', { ...fair, ...c }).wet;
    expect(w({ cloudCover: 0.9, cloudBaseM: 700, visibilityM: 10_000 })).toBeGreaterThan(w({ cloudCover: 0.5 }));
  });

  it('is wet in a thaw', () => {
    expect(groundStateFor('1917-02-18', 'midday', fair).wet).toBeGreaterThan(0.7);
  });

  it('stays within 0..1', () => {
    for (const d of days('1917-01-01', '1917-12-31'))
      for (const w of [fair, rain]) {
        const s = groundStateFor(d, 'dawn', w);
        for (const v of [s.snow, s.thaw, s.frost, s.wet]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
      }
  });
});

describe('groundStateFor: malformed input', () => {
  const inRange = (s: ReturnType<typeof groundStateFor>, what: string) => {
    for (const [k, v] of Object.entries(s)) {
      expect(Number.isFinite(v), `${what} ${k}`).toBe(true);
      expect(v, `${what} ${k}`).toBeGreaterThanOrEqual(0);
      expect(v, `${what} ${k}`).toBeLessThanOrEqual(1);
    }
  };

  it('stays finite and within 0..1 for NaN or infinite weather', () => {
    for (const k of ['cloudCover', 'cloudBaseM', 'visibilityM'] as const)
      for (const x of [Number.NaN, Infinity, -Infinity])
        for (const d of ['1917-02-18', '1917-07-15', '1916-12-20'])
          inRange(groundStateFor(d, 'dawn', { ...fair, [k]: x }), `${d} ${k}=${x}`);
  });

  it('stays finite and within 0..1 for a date or time of day it cannot read', () => {
    for (const d of ['', 'soon', '1917-13-45', 'NaN-NaN-NaN']) inRange(groundStateFor(d, 'midday', rain), `date '${d}'`);
    inRange(groundStateFor('1916-12-20', 'noon' as TimeOfDay, fair), 'time of day noon');
  });
});

describe('groundStateFor: standing water', () => {
  it('fills shell holes and trenches in a wet autumn or a thaw, not after a summer shower', () => {
    expect(groundStateFor('1917-10-25', 'midday', rain).sodden).toBeGreaterThan(0.8);
    expect(groundStateFor('1917-02-18', 'midday', fair).sodden).toBeGreaterThan(0.7);
    expect(groundStateFor('1917-07-15', 'midday', rain).sodden).toBeLessThan(0.3);
    expect(groundStateFor('1917-07-15', 'midday', fair).sodden).toBeLessThan(0.15);
  });
});
