import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { atmosphereFor } from './atmosphere';

const overcast: Weather = { cloudCover: 1, cloudBaseM: 900, cloudTopM: 1800, wind: [0, 0, 0], visibilityM: 12_000, turbulence: 0 };

describe('the haze under an overcast', () => {
  it('is in the deck’s shade with the volumetric clouds, and as the live game had it under the billboards', () => {
    const shaded = atmosphereFor('1917-10-10', 'afternoon', overcast, 1, true).fogDisplay;
    const live = atmosphereFor('1917-10-10', 'afternoon', overcast, 1, false).fogDisplay;
    for (let c = 0; c < 3; c++) expect(shaded[c]).toBeCloseTo(live[c] * 0.72, 6);
    // A clear day is the same either way.
    const clear = { ...overcast, cloudCover: 0.3 };
    expect(atmosphereFor('1917-10-10', 'afternoon', clear, 1, true).fogDisplay).toEqual(
      atmosphereFor('1917-10-10', 'afternoon', clear, 1, false).fogDisplay,
    );
  });
});
