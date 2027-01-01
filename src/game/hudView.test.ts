import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { makeAircraft, TestWorld } from '../ai/testing/testWorld';
import { DEFAULT_SETTINGS } from '../core/settings';
import { createGunStates } from '../sim/entity';
import { AIRCRAFT, AIRCRAFT_LIST } from '../data/aircraft';
import { buildHudView, gunLabel, pinToEdge } from './hudView';

describe('ammunition', () => {
  it('reaches the HUD as Infinity when it is unlimited', () => {
    const player = makeAircraft({ aircraftId: 'bristol_f2b', side: 'allied', x: 0, z: 0, alt: 1000, heading: 0 });
    player.guns = createGunStates(player.spec, true);
    const view = buildHudView({
      player,
      world: new TestWorld(),
      camera: new PerspectiveCamera(),
      settings: DEFAULT_SETTINGS,
      timeScale: 1,
      cameraMode: 'cockpit',
      padlockId: null,
      padlockObstructed: false,
      targetId: null,
      aimDirection: null,
      waypointIndex: 0,
      wingmanOrders: new Map(),
      hint: null,
    });
    expect(view.guns.map((g) => [g.roundsLeft, g.spares])).toEqual([
      [Infinity, Infinity],
      [Infinity, Infinity],
    ]);
  });
});

describe('gun labels', () => {
  const labels = (spec: (typeof AIRCRAFT_LIST)[number]) => spec.guns.map((_, i) => gunLabel(spec, i));

  it.each(AIRCRAFT_LIST.map((s) => [s.id, s] as const))('tell every gun of the %s apart', (_id, spec) => {
    expect(new Set(labels(spec)).size).toBe(spec.guns.length);
  });

  it('name the station, the side, both or neither, as the aircraft needs', () => {
    expect(labels(AIRCRAFT.gotha_gv)).toEqual(['Parabellum nose', 'Parabellum rear', 'Parabellum tunnel']);
    expect(labels(AIRCRAFT.sopwith_camel)).toEqual(['Vickers L', 'Vickers R']);
    expect(labels(AIRCRAFT.handley_page_o400)).toEqual(['Lewis nose L', 'Lewis nose R', 'Lewis rear L', 'Lewis rear R', 'Lewis ventral']);
    expect(labels(AIRCRAFT.bristol_f2b)).toEqual(['Vickers', 'Lewis']);
  });
});

describe('pinToEdge', () => {
  it('leaves on-screen points alone', () => {
    const p = { x: 0.3, y: 0.6, onScreen: true };
    expect(pinToEdge(p)).toBe(p);
  });

  it('moves an off-screen point to the edge in its direction', () => {
    const up = pinToEdge({ x: 0.5, y: -2, onScreen: false, edgeAngle: 0 });
    expect(up.onScreen).toBe(true);
    expect(up.x).toBeCloseTo(0.5);
    expect(up.y).toBeCloseTo(0.1); // clear of the heading tape
    const right = pinToEdge({ x: 3, y: 0.5, onScreen: false, edgeAngle: Math.PI / 2 });
    expect(right.x).toBeCloseTo(0.96);
    expect(right.y).toBeCloseTo(0.5);
  });
});
