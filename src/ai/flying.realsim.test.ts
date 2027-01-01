/**
 * AI flying on the REAL flight model (src/sim): routes, formation, take-off and landing.
 * Split from realsim.test.ts (combat) so the two can run side by side.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { AircraftId, Waypoint } from '../core/types';
import { AIRCRAFT_LIST, getAircraft } from '../data/aircraft';
import { getAerodrome } from '../data/aerodromes';
import { formationOffset, slotPosition } from './navigation';
import { runSim, SimWorld } from './testing/realSimHarness';
import { routeFlight } from './testing/realScenarios';

const sideOf = (id: AircraftId) => (getAircraft(id).nation === 'germany' ? 'central' : 'allied');

describe('AI flying on the real flight model', { timeout: 60_000 }, () => {
  it('every type flies a route and a patrol orbit without stalling, crashing or losing height', () => {
    for (const spec of AIRCRAFT_LIST) {
      const side = sideOf(spec.id);
      const wps: Waypoint[] = [
        { x: 0, z: -5000, altitude: 1800, action: 'fly' },
        { x: 5000, z: -8000, altitude: 1500, action: 'fly' },
        { x: 8000, z: -3000, altitude: 1200, action: 'patrol', duration: 60 },
      ];
      const world = new SimWorld({ flights: [routeFlight('a', side, spec.id, wps)], frontX: side === 'allied' ? 60000 : -60000 });
      const ac = world.addAircraft({ aircraftId: spec.id, side, x: 0, z: 0, alt: 1500, heading: 0, flightId: 'a' });
      world.addAI(ac, 'regular');
      const minDist = wps.map(() => Infinity);
      let stalled = 0;
      let minAgl = Infinity;
      runSim(world, 480, {
        onStep: () => {
          const p = ac.state.position;
          wps.forEach((w, i) => (minDist[i] = Math.min(minDist[i], Math.hypot(w.x - p.x, w.z - p.z))));
          if (ac.state.stalled) stalled += 1 / 120;
          minAgl = Math.min(minAgl, ac.state.heightAboveGround);
        },
      });
      expect(ac.outcome, spec.id).toBeNull();
      expect(stalled, `${spec.id} stalled time`).toBeLessThan(2);
      expect(minAgl, spec.id).toBeGreaterThan(700);
      for (const d of minDist.slice(0, 2)) expect(d, spec.id).toBeLessThan(800);
    }
  });

  it('wingmen hold a vic formation through turns (mean slot error < 40 m)', () => {
    for (const id of ['se5a', 'albatros_dv', 'sopwith_camel', 'fokker_dri'] as AircraftId[]) {
      const side = sideOf(id);
      const wps: Waypoint[] = [
        { x: 0, z: -5000, altitude: 1500, action: 'fly' },
        { x: 5000, z: -8000, altitude: 1600, action: 'fly' },
        { x: 9000, z: -2000, altitude: 1500, action: 'fly' },
      ];
      const world = new SimWorld({ flights: [routeFlight('f', side, id, wps)], frontX: side === 'allied' ? 60000 : -60000 });
      const lead = world.addAircraft({ aircraftId: id, side, x: 0, z: 0, alt: 1500, heading: 0, flightId: 'f' });
      const wings = [1, 2].map((slot) =>
        world.addAircraft({
          aircraftId: id,
          side,
          x: formationOffset(slot).x,
          z: formationOffset(slot).z,
          alt: 1500,
          heading: 0,
          flightId: 'f',
        }),
      );
      world.addAI(lead, 'regular');
      wings.forEach((w, i) => world.addAI(w, 'regular', { leaderId: lead.id, formationSlot: i + 1 }));
      let err = 0;
      let n = 0;
      const slot = new Vector3();
      runSim(world, 300, {
        onStep: (t) => {
          if (t < 30) return;
          wings.forEach((w, i) => {
            err += slotPosition(lead, formationOffset(i + 1), slot).distanceTo(w.state.position);
            n++;
          });
        },
      });
      for (const a of [lead, ...wings]) expect(a.outcome, id).toBeNull();
      expect(err / n, `${id} mean slot error`).toBeLessThan(40);
    }
  });

  it('flights take off, fly the mission, return and land at their home aerodrome', () => {
    for (const id of ['se5a', 'sopwith_camel', 'spad_xiii', 'bristol_f2b', 'albatros_dv', 'fokker_dri', 'fokker_dvii'] as AircraftId[]) {
      const side = sideOf(id);
      const home = getAerodrome(side === 'central' ? 'douai' : 'filescamp')!;
      const hdg = (home.runwayHeadingDeg * Math.PI) / 180;
      const out = side === 'central' ? -1 : 1;
      const wps: Waypoint[] = [
        { x: home.x + out * 6000, z: home.z - 2000, altitude: 1500, action: 'fly' },
        { x: home.x + out * 9000, z: home.z + 2000, altitude: 1500, action: 'patrol', duration: 60 },
      ];
      const world = new SimWorld({ flights: [routeFlight('f', side, id, wps)] });
      const lead = world.addAircraft({ aircraftId: id, side, x: home.x, z: home.z, alt: 50, heading: hdg, flightId: 'f', onGround: true });
      const wing = world.addAircraft({
        aircraftId: id,
        side,
        x: home.x + Math.cos(hdg) * 25,
        z: home.z + Math.sin(hdg) * 25,
        alt: 50,
        heading: hdg,
        flightId: 'f',
        onGround: true,
      });
      world.addAI(lead, 'regular', { homeAerodromeId: home.id });
      world.addAI(wing, 'regular', { homeAerodromeId: home.id });
      let airborneAt = -1;
      runSim(world, 1600, {
        onStep: (t) => {
          if (airborneAt < 0 && lead.state.heightAboveGround > 30) airborneAt = t;
          return !!lead.outcome && !!wing.outcome;
        },
      });
      expect(airborneAt, `${id} lift-off`).toBeGreaterThan(0);
      expect(airborneAt, `${id} lift-off`).toBeLessThan(45);
      expect(lead.outcome, id).toBe('landed-friendly');
      expect(wing.outcome, id).toBe('landed-friendly');
      expect(Math.hypot(lead.state.position.x - home.x, lead.state.position.z - home.z), `${id} landed on the field`).toBeLessThan(1500);
    }
  });
});
