import { expect, it } from 'vitest';
import { buildQuickMission } from '../../campaign';
import { DEFAULT_SETTINGS } from '../../core/settings';
import { QUICK_DEFAULTS } from '../../data/quickDefaults';
import { headlessModules } from '../autoplay';
import { SIM_HZ, SimCore } from '../simCore';
import { TapePlayer } from './tapePlayer';
import { TapeRecorder } from './tapeRecorder';

it('tapes a twin’s dead engine, though the flight makes its engine list only in combat', () => {
  const mission = buildQuickMission(
    { ...QUICK_DEFAULTS, type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'sopwith_camel' },
    5000,
  );
  const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism, { aiPlayer: true });
  const flown = core.world.player!;
  const recorder = new TapeRecorder(core);
  const h = 1 / SIM_HZ;
  for (let i = 0; i < 120; i++) {
    core.step(h);
    recorder.afterStep();
  }
  expect(flown.damage.engines?.length).toBe(flown.spec.performance.engineCount);
  flown.damage.engines![0] = 1;
  for (let i = 0; i < 240; i++) {
    core.step(h);
    recorder.afterStep();
  }
  const player = new TapePlayer(recorder.tape);
  player.seek(recorder.tape.endTime);
  const shown = player.player!.damage.engines!;
  expect(shown.length).toBe(flown.spec.performance.engineCount);
  expect(shown[0]).toBe(1);
  expect(shown[1]).toBeCloseTo(flown.damage.engines![1], 2);
});
