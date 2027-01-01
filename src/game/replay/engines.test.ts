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

it('keeps "all but dead" apart from dead, and "nearly empty" from empty, in every byte it stores', () => {
  const mission = buildQuickMission(
    { ...QUICK_DEFAULTS, type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'sopwith_camel' },
    5000,
  );
  const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism, { aiPlayer: true });
  const flown = core.world.player!;
  const recorder = new TapeRecorder(core);
  for (let i = 0; i < 120; i++) {
    core.step(1 / SIM_HZ);
    recorder.afterStep();
  }
  // Ten hits of 0.1: the flight's engine still runs at 0.9999999999999999.
  let tenHits = 0;
  for (let i = 0; i < 10; i++) tenHits += 0.1;
  expect(tenHits).toBeLessThan(1);
  const d = flown.damage;
  d.engines![0] = tenHits;
  d.engines![1] = 1;
  d.zones.engine = tenHits;
  d.zones.pilot = tenHits;
  d.zones.gunner = tenHits;
  d.zones.tail = 1;
  d.zones.guns = 1e-9;
  flown.state.fuelL = flown.spec.performance.fuelCapacityL * 1e-4;
  // Sampling alone, the world holding still, so nothing else changes the values.
  for (let i = 0; i < 3; i++) {
    core.world.time += 1 / 20;
    recorder.afterStep();
  }
  const player = new TapePlayer(recorder.tape);
  player.seek(recorder.tape.endTime);
  const shown = player.player!;
  expect(shown.damage.engines![0]).toBeLessThan(1);
  expect(shown.damage.engines![1]).toBe(1);
  expect(shown.damage.zones.engine).toBeLessThan(1);
  expect(shown.damage.zones.pilot).toBeLessThan(1);
  expect(shown.damage.zones.gunner).toBeLessThan(1);
  expect(shown.damage.zones.tail).toBe(1);
  expect(shown.damage.zones.guns).toBeGreaterThan(0);
  expect(shown.state.fuelL).toBeGreaterThan(0);
});
