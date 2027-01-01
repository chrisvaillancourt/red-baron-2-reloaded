import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { WorldQuery } from '../../core/interfaces';
import { getAircraft } from '../../data/aircraft';
import { createAircraftEntity } from '../../sim/entity';
import { flatEnv } from '../../sim/testUtil';
import { EffectsSystem } from './effectsSystem';
import { FLAME_HOT, FLAME_SHAPE, type ParticleSpawn } from './particles';

const SPEED = 45;

/** What a burning aircraft flying straight at SPEED for 1.5 s hands to each pool, and where it was at each spawn. */
function burn(): { glow: ParticleSpawn[]; smoke: (ParticleSpawn & { at: number })[] } {
  // A fixed sequence, so the check doesn't depend on the draw.
  let seed = 7;
  vi.spyOn(Math, 'random').mockImplementation(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
  const ac = createAircraftEntity({
    id: 1,
    spec: getAircraft('sopwith_camel'),
    env: flatEnv(),
    start: { x: 0, z: 0, altitude: 1000, heading: 0, airspeed: SPEED },
  });
  ac.damage.onFire = true;
  ac.state.velocity.set(0, 0, -SPEED);
  const fx = new EffectsSystem(8000, () => 'allied');
  const glow: ParticleSpawn[] = [];
  const smoke: (ParticleSpawn & { at: number })[] = [];
  vi.spyOn(fx as unknown as { flash(s: ParticleSpawn): void }, 'flash').mockImplementation((s) => void glow.push(s));
  vi.spyOn(fx as unknown as { puff(s: ParticleSpawn): void }, 'puff').mockImplementation(
    (s) => void smoke.push({ ...s, at: ac.state.position.z }),
  );
  const cam = new PerspectiveCamera();
  cam.position.set(0, 1000, 30);
  cam.updateMatrixWorld();
  const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
  const dt = 1 / 60;
  for (let t = 0; t < 1.5; t += dt) {
    ac.state.position.z -= SPEED * dt;
    fx.update(dt, cam, world, []);
  }
  vi.restoreAllMocks();
  return { glow, smoke };
}

/** Where a spawn is at the end of its life, by the pool's own motion (drag, lift; no wind). */
function endOf(s: ParticleSpawn): Vector3 {
  const p = new Vector3(s.x, s.y, s.z);
  const v = new Vector3(s.vx ?? 0, s.vy ?? 0, s.vz ?? 0);
  const dt = 1 / 240;
  for (let t = 0; t < s.life; t += dt) {
    v.multiplyScalar(Math.exp(-(s.drag ?? 0) * dt));
    v.y += (s.lift ?? 0) * dt;
    p.addScaledVector(v, dt);
  }
  return p;
}

describe('a burning aircraft’s flames', () => {
  it('are flames drawn over the scene from a temperature ramp, none of them added (which summed to white)', () => {
    const { glow, smoke } = burn();
    const flames = smoke.filter((s) => s.shape === FLAME_SHAPE);
    expect(flames.length).toBeGreaterThan(20);
    // A few large puffs, not a crowd of faint strokes.
    expect(flames.length).toBeLessThan(120);
    expect(flames.every((s) => (s.alpha0 ?? 1) >= 0.6)).toBe(true);
    // A yellow-white heart, cooling through orange to dark red.
    expect(Math.max(...flames.map((s) => s.heat ?? 0))).toBeGreaterThanOrEqual(FLAME_HOT);
    // Sparks (hard flakes) may still be added; no soft flame stroke is.
    expect(glow.filter((s) => (s.stretch ?? 0) > 0 && !s.shape)).toHaveLength(0);
  });

  it('trail some 8 to 15 m behind the aircraft, a few tongues licking out of the sheet', () => {
    const { smoke } = burn();
    const flames = smoke.filter((s) => s.shape === FLAME_SHAPE);
    // How far behind the aircraft each puff is when it dies, the aircraft flying on at SPEED.
    const behind = flames.map((s) => endOf(s).z - (s.at - SPEED * s.life)).sort((a, b) => a - b);
    // The flame fades out as it cools, before the puff dies: the typical one ends within the flame.
    const typical = behind[Math.floor(behind.length * 0.5)];
    expect(typical).toBeGreaterThan(8);
    expect(typical).toBeLessThan(15);
    const sideways = flames.filter((s) => Math.hypot(s.vx ?? 0, (s.vy ?? 0) * 0.5) > 2);
    expect(sideways.length).toBeGreaterThan(2);
    expect(sideways.length).toBeLessThan(flames.length / 2);
  });
});

describe('a burning aircraft’s fire light', () => {
  it('warms the upper wing without bleaching it: far less light there than the 5 m, power 100 light gave', () => {
    const ac = createAircraftEntity({
      id: 1,
      spec: getAircraft('sopwith_camel'),
      env: flatEnv(),
      start: { x: 0, z: 0, altitude: 1000, heading: 0, airspeed: SPEED },
    });
    ac.damage.onFire = true;
    ac.state.velocity.set(0, 0, -SPEED);
    const fx = new EffectsSystem(8000, () => 'allied', { fireLights: 4 });
    const cam = new PerspectiveCamera();
    cam.position.set(15, 1002, 0);
    cam.updateMatrixWorld();
    const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
    for (let t = 0; t < 0.5; t += 1 / 60) {
      ac.state.position.z -= SPEED / 60;
      fx.update(1 / 60, cam, world, []);
    }
    const p = ac.state.position;
    const light = fx.fireLights.lights.find((l) => l.intensity > 0);
    expect(light).toBeDefined();
    // The brightest point of a Camel's wings (the upper about 1.6 m up, the lower 0.4 m down, chord ±0.7 m, span ±4 m), as power / d².
    const onWing = (l: { intensity: number; position: Vector3 }) => {
      let most = 0;
      for (const y of [1.6, -0.4])
        for (const x of [-4, -2, 0, 2, 4])
          for (const z of [-0.7, 0, 0.7])
            most = Math.max(most, l.intensity / l.position.distanceToSquared(new Vector3(p.x + x, p.y + y, p.z + z)));
      return most;
    };
    // What the old light (5 m back, 0.8 m up, power 100 at full flicker) put there.
    const old = onWing({ intensity: 100, position: new Vector3(p.x, p.y + 0.8, p.z + 5) });
    expect(onWing(light!)).toBeLessThan(old * 0.5);
  });
});
