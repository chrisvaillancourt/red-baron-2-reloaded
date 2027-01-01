/** The hand-over from the take-off to the route (airfield.ts `Takeoff`). */
import { describe, expect, it } from 'vitest';
import type { Waypoint } from '../core/types';
import { runSim, SimWorld } from './testing/realSimHarness';
import { routeFlight } from './testing/realScenarios';

describe('take-off', () => {
  it('goes on along the climb-out when it ends past the first waypoint', () => {
    for (const distance of [700, 1100, 1500]) {
      const route: Waypoint[] = [
        { x: distance, z: 0, altitude: 800, action: 'fly' },
        { x: 6000, z: 5000, altitude: 1000, action: 'patrol', duration: 30 },
      ];
      const world = new SimWorld({
        flights: [routeFlight('f1', 'allied', 'se5a', route, { task: 'fighter-sweep' })],
        seed: 3,
        date: '1918-06-01',
        frontX: 40_000,
      });
      const ac = world.addAircraft({
        id: 1,
        aircraftId: 'se5a',
        side: 'allied',
        flightId: 'f1',
        x: 0,
        z: 0,
        alt: 50,
        heading: Math.PI / 2,
        onGround: true,
      });
      const pilot = world.addAI(ac, 'regular', { task: 'fighter-sweep', seed: 100 });
      const rolls: number[] = [];
      runSim(world, 120, {
        onStep: () => {
          if (pilot.phase !== 'takeoff') rolls.push(Math.abs(ac.controls.roll));
          return rolls.length >= 4; // one AI tick
        },
      });
      expect(rolls).toHaveLength(4);
      // Nothing has set a new direction on that tick, so any other than his own is a hard turn.
      expect(Math.max(...rolls), `waypoint ${distance} m out`).toBeLessThan(0.3);
    }
  });
});
