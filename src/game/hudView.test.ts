import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { makeAircraft, TestWorld } from '../ai/testing/testWorld';
import { DEFAULT_SETTINGS } from '../core/settings';
import { createGunStates } from '../sim/entity';
import { buildHudView, pinToEdge } from './hudView';

describe('ammunition counters', () => {
  const guns = (unlimited: boolean) => {
    const player = makeAircraft({ aircraftId: 'bristol_f2b', side: 'allied', x: 0, z: 0, alt: 1000, heading: 0 });
    player.guns = createGunStates(player.spec, unlimited);
    const view = buildHudView({
      player, world: new TestWorld(), camera: new PerspectiveCamera(), settings: DEFAULT_SETTINGS, timeScale: 1, cameraMode: 'cockpit',
      padlockId: null, padlockObstructed: false, targetId: null, aimDirection: null, waypointIndex: 0, wingmanOrders: new Map(), hint: null,
    });
    return view.guns.map((g) => [g.roundsLeft, g.spares]);
  };

  it('read as a full load when ammunition is unlimited', () => {
    expect(guns(true)).toEqual(guns(false));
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
