import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { WorldQuery } from '../../core/interfaces';
import { AIRCRAFT_LIST, getAircraft } from '../../data/aircraft';
import { getCoefficients } from '../../sim/coefficients';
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
    expect(flames.length).toBeGreaterThan(12);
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

describe('a burning aircraft that jumps', () => {
  it('lays no flame or smoke over the distance of a jump: a step longer than it can fly in the frame is not flight', () => {
    // A paused replay scrubbed 3 s forward: the aircraft is 135 m on, with no time passed. Taken for flight, the
    // jump's distance came out as flames at the new place, up to 24 a frame until it was paid off.
    let seed = 11;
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
    let spawned = 0;
    vi.spyOn(fx as unknown as { puff(s: ParticleSpawn): void }, 'puff').mockImplementation(() => {
      spawned++;
    });
    const cam = new PerspectiveCamera();
    const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
    const dt = 1 / 60;
    for (let t = 0; t < 1; t += dt) {
      ac.state.position.z -= SPEED * dt;
      fx.update(dt, cam, world, []);
    }
    const perFrame = spawned / 60;
    spawned = 0;
    ac.state.position.z -= SPEED * 3;
    for (let i = 0; i < 10; i++) fx.update(0, cam, world, [], [], true);
    expect(spawned).toBe(0);
    // And a jump while the film runs is a jump too.
    ac.state.position.z -= SPEED * 3;
    fx.update(dt, cam, world, []);
    expect(spawned).toBe(0);
    // Flying on from there, it burns as before.
    for (let i = 0; i < 30; i++) {
      ac.state.position.z -= SPEED * dt;
      fx.update(dt, cam, world, []);
    }
    expect(spawned / 30).toBeGreaterThan(perFrame * 0.6);
    expect(spawned / 30).toBeLessThan(perFrame * 1.6);
    // Under 8x time compression the aircraft covers eight frames' flight in each of the effects' frames: still flight,
    // once the flight says so.
    fx.setTimeScale(8);
    spawned = 0;
    for (let i = 0; i < 30; i++) {
      ac.state.position.z -= 8 * SPEED * dt;
      fx.update(dt, cam, world, []);
    }
    expect(spawned).toBeGreaterThan(30 * perFrame);
    vi.restoreAllMocks();
  });

  it('takes an 8x dive for flight up to the never-exceed speed of the fastest aircraft, at 30 and 60 fps', () => {
    // A SPAD XIII's never-exceed speed is 112 m/s; a guard of 800 m/s of the effects' time (some 90 m/s at 8x) took
    // its dive for a jump in 8 frames of 60, and no smoke came for 117 m.
    const vne = Math.max(...AIRCRAFT_LIST.map((s) => getCoefficients(s).vne));
    for (const fps of [30, 60]) {
      const ac = createAircraftEntity({
        id: 1,
        spec: getAircraft('spad_xiii'),
        env: flatEnv(),
        start: { x: 0, z: 0, altitude: 3000, heading: 0, airspeed: vne },
      });
      ac.damage.smoking = true;
      ac.state.velocity.set(0, -vne * 0.6, -vne * 0.8);
      const fx = new EffectsSystem(8000, () => 'allied');
      fx.setTimeScale(8);
      let spawned = 0;
      vi.spyOn(fx as unknown as { puff(s: ParticleSpawn): void }, 'puff').mockImplementation(() => {
        spawned++;
      });
      const cam = new PerspectiveCamera();
      const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
      const dt = 1 / fps;
      let silent = 0;
      for (let i = 0; i < fps; i++) {
        const before = spawned;
        ac.state.position.addScaledVector(ac.state.velocity, 8 * dt);
        fx.update(dt, cam, world, []);
        if (i > 0 && spawned === before) silent++;
      }
      expect(silent, `${fps} fps`).toBe(0);
      // And without compression, a step of the same length is a jump.
      fx.setTimeScale(1);
      spawned = 0;
      ac.state.position.addScaledVector(ac.state.velocity, 8 * dt);
      fx.update(dt, cam, world, []);
      expect(spawned, `${fps} fps at 1x`).toBe(0);
      vi.restoreAllMocks();
    }
  });
});

describe('a damaged aircraft whose effects start from nothing (a replay’s jump)', () => {
  /** What a damaged aircraft hands to each pool in the first frames after a clear, with no time passing. */
  function afterClear(o: { onFire?: boolean; smoking?: boolean; ground?: boolean }) {
    let seed = 5;
    vi.spyOn(Math, 'random').mockImplementation(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
    const ac = createAircraftEntity({
      id: 1,
      spec: getAircraft('sopwith_camel'),
      env: flatEnv(),
      start: { x: 0, z: 0, altitude: o.ground ? 0 : 1000, heading: 0, airspeed: o.ground ? 0 : SPEED },
    });
    ac.damage.onFire = o.onFire ?? false;
    ac.damage.smoking = o.smoking ?? false;
    if (o.ground) {
      ac.outcome = 'crashed';
      ac.state.onGround = true;
      ac.state.velocity.set(0, 0, 0);
    } else ac.state.velocity.set(0, 0, -SPEED);
    const fx = new EffectsSystem(8000, () => 'allied', { fireLights: 4 });
    const cam = new PerspectiveCamera();
    const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
    const dt = 1 / 60;
    for (let t = 0; t < 1; t += dt) {
      ac.state.position.addScaledVector(ac.state.velocity, dt);
      fx.update(dt, cam, world, []);
    }
    const smoke: ParticleSpawn[] = [];
    const glow: ParticleSpawn[] = [];
    vi.spyOn(Reflect.get(fx, 'smoke') as { spawn(s: ParticleSpawn): void }, 'spawn').mockImplementation((s) => void smoke.push(s));
    vi.spyOn(Reflect.get(fx, 'glow') as { spawn(s: ParticleSpawn): void }, 'spawn').mockImplementation((s) => void glow.push(s));
    // A paused jump 3 s on: cleared, then drawn again and again with no time passing (photo mode).
    fx.clear(true);
    ac.state.position.addScaledVector(ac.state.velocity, 3);
    fx.update(0, cam, world, [], [], true);
    const first = { smoke: smoke.length, glow: glow.length, lights: fx.fireLights.active };
    for (let i = 0; i < 30; i++) fx.update(0, cam, world, [], [], true);
    vi.restoreAllMocks();
    return { ac, smoke, glow, first, fx };
  }

  it('lays a burning aircraft’s flame and the start of its smoke behind it at once, aged as if it had flown there', () => {
    // Cleared by a paused jump, a burning aircraft showed no flame at all until the film ran again (none in 60 frames
    // of photo mode), though it still burned and its fire light still shone.
    const { ac, smoke, first } = afterClear({ onFire: true });
    // The pool drops a puff born older than its life.
    const flames = smoke.filter((s) => s.shape === FLAME_SHAPE && (s.age ?? 0) < s.life);
    expect(flames.length).toBeGreaterThan(12);
    expect(smoke.length - flames.length).toBeGreaterThan(5);
    // In the one frame, and nothing more while time stands still.
    expect(first.smoke).toBe(smoke.length);
    // Behind it along its path, the oldest farthest back.
    const p = ac.state.position;
    for (const s of smoke) expect(s.z - p.z).toBeGreaterThan(-1);
    const back = [...flames].sort((a, b) => (a.age ?? 0) - (b.age ?? 0));
    expect(back[back.length - 1].z).toBeGreaterThan(back[0].z + 5);
    expect(Math.max(...flames.map((s) => s.age ?? 0))).toBeGreaterThan(0.2);
    expect(first.lights).toBeLessThanOrEqual(1);
  });

  it('does the same for a smoking aircraft and a burning wreck, with a bounded number of puffs', () => {
    const smoking = afterClear({ smoking: true });
    expect(smoking.smoke.length).toBeGreaterThan(5);
    expect(smoking.smoke.every((s) => s.shape !== FLAME_SHAPE)).toBe(true);
    const wreck = afterClear({ onFire: true, ground: true });
    expect(wreck.smoke.filter((s) => s.shape === FLAME_SHAPE).length).toBeGreaterThan(5);
    for (const r of [smoking, wreck, afterClear({ onFire: true })]) expect(r.smoke.length + r.glow.length).toBeLessThan(260);
  });
});
