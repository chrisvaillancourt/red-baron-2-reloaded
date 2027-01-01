// Flight model equivalence: every aircraft at every flight model level (relaxed, standard, authentic),
// flown by made-up controls through stalls, spins, dives, damage and the ground. The other scenarios fly
// the standard level only. Run it before and after a change to src/sim/flightModel.ts that should change
// nothing; it takes about ten seconds.
//   pnpm exec node tools/dev/differential-probe.mjs --baseline <dir> --candidate . \
//     --scenario tools/dev/scenarios/flightmodel-equivalence.mjs
//
// Each flight records its state every 10 s, so a difference names the flight, sample and field, and a
// digest of every step. Input: { rounds?: number (default 4), seconds?: number (default 60), seed?: number (default 1) }.
// Coverage (F-115), per level: what the flights ran into.
import { createHash } from 'node:crypto';
import { requireCoverage } from './coverage.mjs';

// Floors sit near half of the counts on 2026-12-31, or below. Relaxed has no spins, by design.
const COMMON = {
  stalled: 40,
  'strained-wing': 25,
  'strained-tail': 6,
  'broken-up': 30,
  'pilot-killed': 10,
  'engine-dead': 10,
  crashed: 80,
  ditched: 5,
  impact: 70,
  'rolling-steps': 100000,
  'dry-steps': 50000,
  'blip-steps': 80000,
};
const SPINS = { spun: 50, 'spin-recovered': 30 };
const MINIMUMS = { relaxed: COMMON, standard: { ...COMMON, ...SPINS }, authentic: { ...COMMON, ...SPINS } };

const TROUBLES = ['fit', 'hurt', 'lost', 'parked'];
const SAMPLE_S = 10;

/** mulberry32: this scenario's own, so a change to src/sim/rng.ts can't change its flights. */
function stream(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hills, a stretch of sea, and wind that changes with height. */
const env = {
  groundHeightAt: (x, z) => Math.max(0, 30 + 90 * Math.sin(x / 900) * Math.cos(z / 700)),
  maxGroundHeight: 120,
  airDensityAt: (altitude) => 1.225 * Math.exp(-altitude / 9000),
  windAt: (p, out) => out.set(4 + p.y / 500, 0, -3),
  turbulence: 0,
};

/** What the pilot does for the next few seconds. */
function choose(rnd) {
  const r = (a, b) => a + (b - a) * rnd();
  const side = rnd() < 0.5 ? -1 : 1;
  const plans = [
    () => ({ pitch: r(-0.1, 0.3), roll: r(-0.3, 0.3), yaw: r(-0.1, 0.1), throttle: r(0.6, 1) }),
    () => ({ pitch: 0, roll: 0, yaw: 0, throttle: 0.8 }),
    () => ({ pitch: 1, roll: r(-0.2, 0.2), yaw: side, throttle: r(0, 1) }), // into a spin
    () => ({ pitch: -0.2, roll: 0, yaw: -side, throttle: 0.2 }), // and out of it
    () => ({ pitch: 1, roll: side, yaw: 0, throttle: 1 }),
    () => ({ pitch: -1, roll: 0, yaw: 0, throttle: 1 }), // dive
    () => ({ pitch: r(-1.2, 1.2), roll: r(-1.2, 1.2), yaw: r(-1.2, 1.2), throttle: r(-0.1, 1.1) }),
  ];
  return { ...plans[Math.floor(rnd() * plans.length)](), blip: rnd() < 0.1 };
}

/** An aircraft in one of the TROUBLES, and the settings it flies under. */
function prepare(createAircraftEntity, defaults, { id, spec, level, trouble, rnd }) {
  const onGround = trouble === 'parked';
  const ac = createAircraftEntity({
    id,
    spec,
    env,
    onGround,
    start: { x: 300 * rnd(), z: 300 * rnd(), altitude: 600 + 1400 * rnd(), heading: 6 * rnd(), airspeed: 45 },
    bombs: rnd() < 0.5 ? spec.bombs?.map((b) => b.count) : undefined,
  });
  const realism = { ...defaults, flightModel: level, engineTorque: rnd() < 0.7, autoRudder: rnd() < 0.5, limitedFuel: rnd() < 0.7 };
  if (rnd() < 0.15) ac.state.fuelL = 0.2;
  if (onGround) Object.assign(ac.controls, { pitch: 0.15, throttle: 1 });
  if (trouble === 'hurt') {
    const { damage } = ac;
    for (const zone of Object.keys(damage.zones)) damage.zones[zone] = rnd() < 0.5 ? 0 : 0.95 * rnd();
    damage.pilotWounded = damage.zones.pilot > 0;
    damage.fuelLeak = rnd() < 0.5;
    if (spec.performance.engineCount > 1) damage.engines = [1, 0.7 * rnd()];
  }
  return { ac, realism };
}

/** Lose the pilot, the engine, a wing or the tail. Returns which. */
function loseSomething({ damage }, it, rnd) {
  const how = Math.floor(rnd() * 5);
  if (how === 0) damage.pilotKilled = true;
  else if (how === 1) damage.engineDead = true;
  else {
    it.failedPart = ['leftWing', 'rightWing', 'tail'][how - 2];
    damage.zones[it.failedPart] = 1;
    damage.structuralFailure = true;
  }
  return how === 0 ? 'pilot-killed' : how === 1 ? 'engine-dead' : 'broken-up';
}

/** Count what this step ran into. `was`: the step before. */
function tallyStep(count, ac, it, was, realism) {
  const { state } = ac;
  if (state.stalled && !was.stalled) count('stalled');
  if (it.spinning && !was.spinning) count('spun');
  if (!it.spinning && was.spinning && !state.onGround) count('spin-recovered');
  if (it.failedPart && !was.failedPart) count(it.failedPart === 'tail' ? 'strained-tail' : 'strained-wing');
  if (it.impacted && !was.impacted) count(it.impactKind);
  if (state.onGround && !it.impacted) count('rolling-steps');
  if (realism.limitedFuel && state.fuelL === 0) count('dry-steps');
  if (ac.controls.blip) count('blip-steps');
}

/** Everything a step can change, as numbers. -0 counts as 0: the flight is the same. */
function numbersOf({ state }, it) {
  const { position: p, velocity: v, orientation: q, angularVelocity: w } = state;
  const { gLoad, aoa, sideslip, engineRpm, fuelL } = state;
  const all = [p.x, p.y, p.z, v.x, v.y, v.z, q.x, q.y, q.z, q.w, w.x, w.y, w.z];
  all.push(gLoad, aoa, sideslip, engineRpm, fuelL, it.powerFrac, it.overstress);
  return all.map((n) => n + 0);
}

export default async function flightModelEquivalence({ load, input }) {
  const { rounds = 4, seconds = 60, seed = 1 } = input ?? {};
  const { stepFlight, getSimInternal, tailPressureRatio, SIM_DT } = await load('src/sim/flightModel.ts');
  const { createAircraftEntity } = await load('src/sim/entity.ts');
  const { AIRCRAFT } = await load('src/data/aircraft.ts');
  const { DEFAULT_SETTINGS } = await load('src/core/settings.ts');

  function fly(flight, count) {
    const { rnd, trouble } = flight;
    const { ac, realism } = prepare(createAircraftEntity, DEFAULT_SETTINGS.realism, flight);
    const it = getSimInternal(ac);
    const samples = [];
    const digest = createHash('sha256');
    let lostAt = trouble === 'lost' ? 5 + 15 * rnd() : Infinity;
    let until = trouble === 'parked' ? 12 : 0;
    let afterCrash = 0;
    for (let step = 0; step * SIM_DT < seconds && afterCrash < 60; step++) {
      const t = step * SIM_DT;
      if (t >= until) {
        Object.assign(ac.controls, choose(rnd));
        until = t + 0.5 + 3.5 * rnd();
        if (ac.bombs && rnd() < 0.2) ac.bombs = ac.bombs.map((n) => Math.max(0, n - 1));
      }
      if (t >= lostAt) {
        lostAt = Infinity;
        count(loseSomething(ac, it, rnd));
      }
      const was = { ...it, stalled: ac.state.stalled };
      stepFlight(ac, env, realism, SIM_DT);
      tallyStep(count, ac, it, was, realism);
      if (it.impacted) afterCrash++;
      const numbers = numbersOf(ac, it);
      digest.update(new Uint8Array(Float64Array.from(numbers).buffer));
      if (step % Math.round(SAMPLE_S / SIM_DT) === 0) {
        const { spinning, spinDir, failedPart, impactKind } = it;
        const { leftWing, rightWing } = ac.damage.zones;
        const tail = tailPressureRatio(ac, env) + 0;
        samples.push({ t, numbers, tail, leftWing, rightWing, spinning, spinDir, failedPart, impactKind, outcome: ac.outcome });
      }
    }
    return { samples, steps: digest.digest('hex').slice(0, 16) };
  }

  const scopes = {};
  const flights = [];
  for (const [level, minimums] of Object.entries(MINIMUMS)) {
    const counts = {};
    const count = (key) => (counts[key] = (counts[key] ?? 0) + 1);
    for (const spec of Object.values(AIRCRAFT)) {
      for (let round = 0; round < rounds; round++) {
        for (const trouble of TROUBLES) {
          const id = flights.length + 1;
          const flight = { id, spec, level, trouble, rnd: stream(seed * 10000 + id) };
          flights.push({ id: `${level}/${spec.id}/${trouble}/${round}`, ...fly(flight, count) });
        }
      }
    }
    scopes[level] = { counts, minimums };
  }
  return { flights, tally: requireCoverage('flightmodel-equivalence', scopes) };
}
