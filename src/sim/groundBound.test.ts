/** FlightEnvironment.maxGroundHeight only saves lookups: every flight is the same without it. */
import { describe, expect, it } from 'vitest';
import type { AircraftId } from '../core/types';
import { getAircraft } from '../data/aircraft';
import { createFlightEnvironment } from './atmosphere';
import { predictBombImpact } from './bombs';
import { createAircraftEntity } from './entity';
import { SIM_DT, stepFlight } from './flightModel';
import { realism } from './testUtil';

const TOP = 160;
const hills = (x: number, z: number) => 100 + 60 * Math.sin(x / 90) * Math.cos(z / 70);
/** Ground as high as the bound allows, so that skipping a lookup a moment too soon shows. */
const plateau = () => TOP;

function world(bound: number | undefined, ground: (x: number, z: number) => number) {
  let lookups = 0;
  const env = createFlightEnvironment((x, z) => (lookups++, ground(x, z)), { wind: [4, 0, 2], turbulence: 0.3 }, bound);
  return { env, lookups: () => lookups };
}

/** Fly with fixed controls for up to `seconds`; everything the flight model leaves behind, each step. */
function fly(id: AircraftId, bound: number | undefined, altitude: number, stick: number, seconds: number, ground = hills) {
  const { env, lookups } = world(bound, ground);
  const ac = createAircraftEntity({ id: 1, spec: getAircraft(id), env, start: { x: 0, z: 0, altitude, heading: 0.4, airspeed: 45 } });
  const from = lookups();
  const log: string[] = [];
  let steps = 0;
  for (; steps < seconds / SIM_DT && ac.outcome === null; steps++) {
    Object.assign(ac.controls, { throttle: 0.8, pitch: stick, roll: 0.05 });
    stepFlight(ac, env, realism(), SIM_DT);
    log.push(JSON.stringify([ac.state, ac.damage]));
  }
  return { log, outcome: ac.outcome, perStep: (lookups() - from) / steps };
}

describe('maxGroundHeight', () => {
  it.each([
    ['sopwith_camel', 'a hillside', hills],
    ['gotha_gv', 'a hillside', hills],
    ['sopwith_camel', 'the highest ground', plateau],
    ['gotha_gv', 'the highest ground', plateau],
  ] as const)('%s flies into %s at the same step', (id, _where, ground) => {
    const plain = fly(id, undefined, 260, -0.6, 40, ground);
    const bounded = fly(id, TOP, 260, -0.6, 40, ground);
    expect(plain.outcome).toBe('crashed');
    expect(bounded.log).toEqual(plain.log);
    expect(bounded.perStep).toBeLessThan(plain.perStep);
  });

  it('looks up only the ground under the aircraft when nothing can touch it', () => {
    expect(fly('sopwith_camel', undefined, 900, 0, 2).perStep).toBeGreaterThan(10);
    expect(fly('sopwith_camel', TOP, 900, 0, 2).perStep).toBe(2); // for the wind and the height above ground
  });

  it.each([
    ['a hillside', hills],
    ['the highest ground', plateau],
  ] as const)('drops a bomb on the same spot of %s', (_where, ground) => {
    const drop = (bound: number | undefined) => {
      const { env, lookups } = world(bound, ground);
      const spec = getAircraft('gotha_gv');
      // From heights a metre apart, so that some prediction steps end just above the ground.
      const hits = Array.from({ length: 12 }, (_, i) => {
        const ac = createAircraftEntity({
          id: 1,
          spec,
          env,
          bombs: spec.bombs!.map((b) => b.count),
          start: { x: 0, z: 0, altitude: 1500 + i, heading: 0, airspeed: 35 },
        });
        const hit = predictBombImpact(ac, env)!;
        return [...hit.point.toArray(), hit.time];
      });
      return { hits, lookups: lookups() };
    };
    const plain = drop(undefined);
    const bounded = drop(TOP);
    expect(bounded.hits).toEqual(plain.hits);
    expect(bounded.lookups).toBeLessThan(plain.lookups * 0.6);
  });
});
