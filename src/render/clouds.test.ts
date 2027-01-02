import { Mesh, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { bodyDensity, type CloudBody } from '../world/clouds';
import { CloudLayer, inCloudWhiteOut } from './clouds';
import { QUALITY } from './quality';

const OVERCAST: Weather = { cloudCover: 1, cloudBaseM: 1900, cloudTopM: 2700, wind: [0, 0, 0], visibilityM: 30_000, turbulence: 0 };

/** The two overcast sheets in the order they are drawn: by renderOrder alone, or the order hangs on the view. */
function sheets(altitude: number, pitchDeg: number): { y: number; order: number }[] {
  // The sprite clouds: the volumetric presets draw no sheets.
  const clouds = new CloudLayer(QUALITY.low);
  clouds.setWeather(OVERCAST, new Vector3(0.9, 0.2, 0).normalize(), 1);
  const camera = new PerspectiveCamera(70, 2, 0.5, 60_000);
  camera.position.set(300, altitude, -200);
  camera.rotation.x = (pitchDeg * Math.PI) / 180;
  camera.updateMatrixWorld();
  clouds.update(0.016, camera, 0);
  return clouds.group.children
    .filter(
      (o): o is Mesh =>
        o instanceof Mesh && o.visible && o.material !== undefined && (o.material as { name?: string }).name === 'CloudDeck',
    )
    .map((m) => ({ y: m.position.y, order: m.renderOrder }))
    .sort((a, b) => a.order - b.order);
}

describe('the two overcast sheets', () => {
  it.each([-60, -2, 2, 60])('are drawn far one first from below and from above, nose at %i degrees', (pitch) => {
    for (const altitude of [500, 1800, 3000, 5000]) {
      const [first, last] = sheets(altitude, pitch);
      expect(first.order, `${altitude} m`).toBeLessThan(last.order);
      expect(Math.abs(first.y - altitude), `${altitude} m`).toBeGreaterThan(Math.abs(last.y - altitude));
    }
  });
});

describe('the billboard clouds', () => {
  // What hides a pilot (world/clouds.ts) is what the player sees on the presets without the volumetric clouds.
  it.each([0.35, 0.55])('stand where the AI sees cloud, a puff on every dome, cover %f', (cloudCover) => {
    const w: Weather = { cloudCover, cloudBaseM: 1400, cloudTopM: 2400, wind: [0, 0, 0], visibilityM: 30_000, turbulence: 0 };
    const clouds = new CloudLayer(QUALITY.low);
    clouds.setWeather(w, new Vector3(0.9, 0.2, 0).normalize(), 0);
    const inCell = (clouds as unknown as { cloudsInCell(ix: number, iz: number): Cloud[] }).cloudsInCell.bind(clouds);
    let bodies = 0;
    for (let ix = -2; ix <= 2; ix++)
      for (let iz = -2; iz <= 2; iz++)
        for (const b of inCell(ix, iz)) {
          bodies++;
          for (const p of b.puffs) {
            expect(bodyDensity(b, p.x, p.y, p.z), `puff of body ${ix},${iz},${b.c}`).toBeGreaterThan(0);
            expect(Math.hypot(p.x - b.cx, p.z - b.cz) + p.r * 0.5).toBeLessThanOrEqual(b.reach);
          }
          for (const d of b.domes) expect(b.puffs.some((p) => Math.hypot(p.x - d.x, p.z - d.z) < d.r)).toBe(true);
        }
    expect(bodies).toBeGreaterThan(10);
  });
});

interface Cloud extends CloudBody {
  puffs: { x: number; y: number; z: number; r: number }[];
}

describe('the white-out inside a cloud', () => {
  it('thickens the haze to the cloud colour with the billboard clouds', () => {
    expect(inCloudWhiteOut(0, false)).toEqual({ density: 0, colorShare: 0 });
    const w = inCloudWhiteOut(1, false);
    expect(w.density).toBeCloseTo(0.012);
    expect(w.colorShare).toBe(1);
    expect(inCloudWhiteOut(0.4, false).colorShare).toBeCloseTo(0.6);
  });

  it('is left to the march with the volumetric clouds: a fog would paint what the cloud hides a colour it does not have', () => {
    for (const inside of [0, 0.3, 1]) expect(inCloudWhiteOut(inside, true)).toEqual({ density: 0, colorShare: 0 });
  });
});
