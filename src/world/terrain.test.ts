import { describe, expect, it } from 'vitest';
import { latLonToWorld } from '../core/geo';
import { MAX_TERRAIN_HEIGHT, terrainHeightAt } from './terrain';

describe('MAX_TERRAIN_HEIGHT', () => {
  it('stands above all ground, and low enough to be of use', () => {
    let highest = -Infinity;
    const look = (x: number, z: number) => {
      highest = Math.max(highest, terrainHeightAt(x, z));
    };
    for (let x = -80_000; x <= 90_000; x += 1500) for (let z = -110_000; z <= 95_000; z += 1500) look(x, z);
    // Closely round the hills of Flanders and the Vimy scarp, where the parts add up.
    for (const c of [latLonToWorld(50.782, 2.79), latLonToWorld(50.8, 2.487), latLonToWorld(50.38, 2.77)]) {
      for (let x = -4000; x <= 4000; x += 100) for (let z = -4000; z <= 4000; z += 100) look(c.x + x, c.z + z);
    }
    expect(highest).toBeGreaterThan(150); // it did look at the hills
    expect(highest).toBeLessThan(MAX_TERRAIN_HEIGHT);
    expect(MAX_TERRAIN_HEIGHT).toBeLessThan(600);
  });
});
