import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { CLOUD_CELL, CloudField, bodyDensity, cloudBodiesInCell } from './clouds';
import { sunDirectionFor } from './sun';

const CUMULUS: Weather = { cloudCover: 0.5, cloudBaseM: 1500, cloudTopM: 2300, wind: [4, 0, -2], visibilityM: 25_000, turbulence: 0.2 };

/** The first cloud body found near the origin, and its world centre at time t. */
function someCloud(f: CloudField, t: number) {
  for (let ix = -3; ix <= 3; ix++)
    for (let iz = -3; iz <= 3; iz++) {
      const b = f.bodiesInCell(ix, iz)[0];
      if (b && b.top - b.base > 300) return { b, x: b.cx + CUMULUS.wind[0] * t, y: (b.base + b.top) / 2, z: b.cz + CUMULUS.wind[2] * t };
    }
  throw new Error('no cloud');
}

describe('cloud field', () => {
  it('is deterministic per cell and empty in clear skies', () => {
    expect(cloudBodiesInCell(CUMULUS, 3, -2)).toEqual(cloudBodiesInCell(CUMULUS, 3, -2));
    expect(cloudBodiesInCell({ ...CUMULUS, cloudCover: 0 }, 3, -2)).toEqual([]);
    const f = new CloudField({ ...CUMULUS, cloudCover: 0 });
    expect(f.densityAt(0, 1800, 0, 0)).toBe(0);
    expect(f.transmittance(0, 1000, 0, 5000, 2500, 0, 0)).toBe(1);
  });

  it('puts a cloud where the wind has drifted it', () => {
    const f = new CloudField(CUMULUS);
    const t0 = someCloud(f, 0);
    expect(f.densityAt(t0.x, t0.y, t0.z, 0)).toBeGreaterThan(0.5);
    const t = 600; // 10 min: 2.4 km east, 1.2 km north
    const c = someCloud(f, t);
    expect(f.densityAt(c.x, c.y, c.z, t)).toBeGreaterThan(0.5);
    expect(c.x - t0.x).toBeCloseTo(2400);
    // Nothing is left at the old spot unless another cloud drifted in.
    expect(f.densityAt(t0.x, t0.y, t0.z, t)).toBeLessThan(f.densityAt(c.x, c.y, c.z, t));
  });

  it('blocks a line of sight through a cloud core, not one below the base', () => {
    const f = new CloudField(CUMULUS);
    const c = someCloud(f, 0);
    const through = f.transmittance(c.x - 2 * c.b.rx, c.y, c.z, c.x + 2 * c.b.rx, c.y, c.z, 0);
    expect(through).toBeLessThan(0.05);
    const below = f.transmittance(c.x - 2000, 800, c.z, c.x + 2000, 900, c.z, 0);
    expect(below).toBe(1);
    // Looking up into the cloud from beneath it passes through part of it.
    const up = f.transmittance(c.x, 800, c.z, c.x, c.y, c.z, 0);
    expect(up).toBeLessThan(1);
    expect(up).toBeGreaterThan(through);
  });

  it('finds the nearest cloud to hide in, where the wind has taken it', () => {
    const f = new CloudField(CUMULUS);
    const t = 300;
    const c = f.nearestCloud(0, 1200, 0, t, 8000);
    expect(c).not.toBeNull();
    expect(Math.hypot(c!.x, c!.z)).toBeLessThanOrEqual(8000);
    expect(f.densityAt(c!.x, c!.y, c!.z, t)).toBeGreaterThan(0.5);
    expect(new CloudField({ ...CUMULUS, cloudCover: 0 }).nearestCloud(0, 1200, 0, t, 8000)).toBeNull();
  });

  it('treats an overcast deck as solid inside its core band', () => {
    const f = new CloudField({ ...CUMULUS, cloudCover: 0.95 });
    expect(f.densityAt(12_345, 1700, -777, 0)).toBe(1);
    expect(f.transmittance(0, 1000, 0, 0, 2600, 0, 0)).toBeLessThan(0.05);
  });

  it('builds a cumulus from domes on one flat base, the tallest near the middle', () => {
    const f = new CloudField(CUMULUS);
    let heaps = 0;
    let puffs = 0;
    for (let ix = -4; ix <= 4; ix++)
      for (let iz = -4; iz <= 4; iz++)
        for (const b of f.bodiesInCell(ix, iz)) {
          if (b.domes.length === 1) puffs++;
          else heaps++;
          const tallest = b.domes.reduce((a, d) => (d.h > a.h ? d : a));
          expect(Math.hypot(tallest.x - b.cx, tallest.z - b.cz)).toBeLessThan(0.6 * Math.max(b.rx, b.rz) * 0.75);
          // One condensation level for the sky.
          expect(Math.abs(b.floor - CUMULUS.cloudBaseM)).toBeLessThan(40);
          for (const d of b.domes) {
            // A level base: nothing below the condensation level, cloud just above the base.
            expect(f.densityAt(d.x, CUMULUS.cloudBaseM - 55, d.z, 0)).toBe(0);
            expect(f.densityAt(d.x, b.floor + 30, d.z, 0)).toBeGreaterThan(0.5);
          }
          // The domes of a heap are about as tall as they are wide, not pancakes.
          if (b.domes.length > 3) expect(b.domes.filter((d) => d.r > 1.6 * d.h).length).toBeLessThan(b.domes.length * 0.5);
        }
    expect(heaps).toBeGreaterThan(10);
    expect(puffs).toBeGreaterThan(0);
  });

  it('keeps a lower cloud whole where a higher base overlaps it', () => {
    // Each body's base fades over BASE_RAMP_M. Where a second body's fade begins inside the first, a climb of 20 cm
    // once swapped the first body's density for the second's faded one: 0.84 to 0.003.
    const w: Weather = { cloudCover: 0.55, cloudBaseM: 1710, cloudTopM: 3014, wind: [4, 0, -1], visibilityM: 30_000, turbulence: 0.15 };
    const f = new CloudField(w);
    const bodies = [];
    for (let ix = -8; ix < 8; ix++) for (let iz = -8; iz < 8; iz++) bodies.push(...f.bodiesInCell(ix, iz));
    let pairs = 0;
    let worst = { jump: 0, sight: 0 };
    for (const low of bodies)
      for (const high of bodies) {
        if (high.floor - low.floor < 13 || Math.hypot(high.cx - low.cx, high.cz - low.cz) > low.reach + high.reach) continue;
        // Just under where the higher body's fade starts to count.
        const y = high.floor - 15;
        for (let x = Math.max(low.cx - low.reach, high.cx - high.reach); x < Math.min(low.cx + low.reach, high.cx + high.reach); x += 50)
          for (
            let z = Math.max(low.cz - low.reach, high.cz - high.reach);
            z < Math.min(low.cz + low.reach, high.cz + high.reach);
            z += 50
          ) {
            const below = f.densityAt(x, y - 0.1, z, 0);
            if (below < 0.4 || bodyDensity(high, x, y + 0.1, z) <= 0) continue;
            pairs++;
            const jump = below - f.densityAt(x, y + 0.1, z, 0);
            const sight =
              f.transmittance(x - 100, y + 0.1, z, x + 100, y + 0.1, z, 0) - f.transmittance(x - 100, y - 0.1, z, x + 100, y - 0.1, z, 0);
            worst = { jump: Math.max(worst.jump, jump), sight: Math.max(worst.sight, sight) };
          }
      }
    expect(pairs).toBeGreaterThan(20);
    expect(worst.jump).toBeLessThan(0.02);
    expect(worst.sight).toBeLessThan(0.02);
  });

  it('reads every crown it builds, in the thinnest layers the weather makes', () => {
    // The seasonal weather (campaign/weather.ts) makes layers from 90 m thick. A dome is drawn to its crown on every preset, so
    // the AI must see cloud up there too: once the heaps of a 90 m layer reached 70 m above where its density stopped.
    for (const cloudCover of [0.1, 0.2, 0.3])
      for (const thick of [90, 150, 250]) {
        const w: Weather = { cloudCover, cloudBaseM: 1500, cloudTopM: 1500 + thick, wind: [0, 0, 0], visibilityM: 30_000, turbulence: 0 };
        const f = new CloudField(w);
        let domes = 0;
        for (let ix = -6; ix < 6; ix++)
          for (let iz = -6; iz < 6; iz++)
            for (const b of f.bodiesInCell(ix, iz)) {
              expect(b.crown).toBeLessThanOrEqual(f.band().hi);
              for (const d of b.domes) {
                domes++;
                expect(f.densityAt(d.x, b.floor + 0.9 * d.h, d.z, 0), ` m layer`).toBeGreaterThan(0);
              }
            }
        expect(domes).toBeGreaterThan(20);
      }
  });

  it('cell size matches the renderer grid', () => {
    expect(CLOUD_CELL).toBe(3000);
  });
});

describe('sun direction', () => {
  it('is up at midday and low in the east at dawn in summer', () => {
    const noon = sunDirectionFor('1917-06-21', 'midday');
    expect(noon.length()).toBeCloseTo(1);
    expect(noon.y).toBeGreaterThan(0.85);
    const dawn = sunDirectionFor('1917-06-21', 'dawn');
    expect(dawn.y).toBeGreaterThan(0);
    expect(dawn.y).toBeLessThan(0.15);
    expect(dawn.x).toBeGreaterThan(0.5); // +X is east
  });
});

describe('the overcast layer', () => {
  it('leaves the heaps standing in it as dense as they are under less cloud', () => {
    // From cover 0.6 up the layer's own density, next to nothing at first, once replaced the heaps': at 0.65 a pilot
    // deep in a cumulus was seen through 15 % of full cloud.
    const w = {
      cloudCover: 0.65,
      cloudBaseM: 1500,
      cloudTopM: 2300,
      wind: [0, 0, 0] as [number, number, number],
      visibilityM: 30_000,
      turbulence: 0,
    };
    const field = new CloudField(w);
    let cores = 0;
    for (let i = -3; i <= 3; i++)
      for (let j = -3; j <= 3; j++)
        for (const b of field.bodiesInCell(i, j)) {
          const y = b.floor + b.domes[0].h * 0.3;
          if (y < w.cloudBaseM + 50 || y > w.cloudBaseM + 470) continue; // in the layer
          expect(field.densityAt(b.domes[0].x, y, b.domes[0].z, 0)).toBeGreaterThan(0.9);
          cores++;
        }
    expect(cores).toBeGreaterThan(20);
    // And between the heaps the layer is still there.
    let least = 1;
    for (let k = 0; k < 400; k++) least = Math.min(least, field.densityAt(k * 731, 1800, k * 397, 0));
    expect(least).toBeCloseTo(0.15, 6);
  });
});
