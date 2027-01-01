import { Mesh, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { CloudLayer } from './clouds';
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
