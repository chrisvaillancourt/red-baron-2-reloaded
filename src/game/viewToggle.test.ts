import { expect, it } from 'vitest';
import { DEFAULT_KEY_BINDINGS, DEFAULT_SETTINGS } from '../core/settings';
import type { CrewStationId } from '../core/types';
import { CameraRig } from './cameras';
import { FlightSession } from './flightSession';
import type { EdgeAction } from './actions';
import { InputManager } from './input';
import { headlessModules } from './autoplay';
import { PlayerCrew } from './playerCrew';
import { SimCore } from './simCore';
import { bristolFight } from './testing/crewMissions';

/** The session's own command path, without a renderer (as in stationHandoff.test.ts). */
function seat(station: CrewStationId) {
  const mission = bristolFight(station);
  const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
  const input = new InputManager(new EventTarget() as HTMLElement, () => DEFAULT_SETTINGS.controls);
  const rig = new CameraRig(70, 16 / 9);
  const crew = new PlayerCrew({ core, input, rig, message: () => {}, bindings: () => DEFAULT_KEY_BINDINGS, visual: () => undefined });
  const session = new FlightSession({} as never, {} as never, mission, DEFAULT_SETTINGS, {} as never) as unknown as {
    handleCommands(commands: EdgeAction[]): void;
  };
  Object.assign(session, { core, world: core.world, input, rig, crew });
  crew.start();
  return {
    rig,
    command: (c: EdgeAction) => {
      session.handleCommands([c]);
      return rig.mode;
    },
  };
}

it('one command switches between the cockpit and the chase view, from any view', () => {
  const { rig, command } = seat('pilot');
  rig.setMode('cockpit');
  expect(command('viewToggle')).toBe('chase');
  expect(command('viewToggle')).toBe('cockpit');
  rig.setMode('orbit');
  expect(command('viewToggle')).toBe('cockpit');
  command('viewFlyby');
  expect(command('viewToggle')).toBe('cockpit');
});

it('at a gun it switches between the gun and the chase view', () => {
  const { rig, command } = seat('observer');
  expect(rig.mode).toBe('gunner');
  expect(command('viewToggle')).toBe('chase');
  expect(command('viewToggle')).toBe('gunner');
});
