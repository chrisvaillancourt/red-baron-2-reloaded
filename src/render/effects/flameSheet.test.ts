import { PerspectiveCamera } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { WorldQuery } from '../../core/interfaces';
import { getAircraft } from '../../data/aircraft';
import { createAircraftEntity } from '../../sim/entity';
import { flatEnv } from '../../sim/testUtil';
import { EffectsSystem } from './effectsSystem';
import type { ParticleSpawn } from './particles';

/** The stretched flames a burning aircraft leaves over 60 m of straight flight at 40 m/s: where they start, along its path. */
function flameStarts(): number[] {
  // A fixed sequence, so the check doesn't depend on the draw.
  let seed = 7;
  vi.spyOn(Math, 'random').mockImplementation(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
  const ac = createAircraftEntity({
    id: 1,
    spec: getAircraft('sopwith_camel'),
    env: flatEnv(),
    start: { x: 0, z: 0, altitude: 1000, heading: 0, airspeed: 40 },
  });
  ac.damage.onFire = true;
  ac.state.velocity.set(0, 0, -40);
  const fx = new EffectsSystem(8000, () => 'allied');
  const seen: ParticleSpawn[] = [];
  const add = vi.spyOn(fx as unknown as { flash(s: ParticleSpawn): void }, 'flash');
  add.mockImplementation((s) => void seen.push(s));
  const cam = new PerspectiveCamera();
  cam.position.set(0, 1000, 30);
  cam.updateMatrixWorld();
  const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
  const dt = 1 / 60;
  for (let t = 0; t < 1.5; t += dt) {
    ac.state.position.z -= 40 * dt;
    fx.update(dt, cam, world, []);
  }
  vi.restoreAllMocks();
  return seen
    .filter((s) => (s.stretch ?? 0) > 0 && !s.shape)
    .map((s) => s.z)
    .sort((a, b) => a - b);
}

describe('a burning aircraft’s flames', () => {
  it('overlap into one sheet, at uneven gaps rather than a comb of evenly spaced strokes', () => {
    const z = flameStarts();
    expect(z.length).toBeGreaterThan(30);
    const gaps = z.slice(1).map((v, i) => v - z[i]);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
    // A stroke is a few meters long once stretched: no gap along the path leaves a hole. The old comb left 2.4 m.
    expect(Math.max(...gaps)).toBeLessThan(2);
    expect(sd / mean).toBeGreaterThan(0.35);
  });
});
