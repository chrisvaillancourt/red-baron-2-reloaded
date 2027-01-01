import { Group, Scene, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { buildQuickMission } from '../../campaign';
import { DEFAULT_SETTINGS } from '../../core/settings';
import { QUICK_DEFAULTS } from '../../data/quickDefaults';
import { getStationAim } from '../../sim';
import { headlessModules } from '../autoplay';
import { SimCore } from '../simCore';
import { TapeRecorder } from './tapeRecorder';
import { createBalloonVisual, syncBalloonVisual } from '../../render/objects/balloon';
import { createGroundTargetVisual, setGroundTargetDestroyed } from '../../render/objects/groundTargets';
import { ReplayScene } from './replayScene';
import { TapePlayer } from './tapePlayer';
import { tapedQuickFlight } from './testing/flights';

const visual = () => ({ object: new Group(), update() {}, setCockpitView() {}, dispose() {} });

it.each([
  ['burnt', { destroyed: true, observerBailed: true, burning: true, health: 0 }],
  // Hits that never touched off the hydrogen: he jumps below 60% and the balloon stays up.
  ['still up', { observerBailed: true, health: 0.58 }],
])('a jump back past an observer’s bail-out takes his parachute away (balloon %s)', async (_, state) => {
  const { core, recorder } = tapedQuickFlight({ seconds: 1, quick: { type: 'balloon-attack' } });
  const b = core.world.balloons[0];
  Object.assign(b, state);
  for (let i = 0; i < 120; i++) {
    core.step(1 / 120);
    recorder.afterStep();
  }
  const player = new TapePlayer(recorder.tape);
  const scene = new Scene();
  const renderer = { scene, createBalloonVisual, createGroundTargetVisual, setGroundTargetDestroyed, clearEffects() {} };
  const modules = { preloadAircraftModels: async () => {}, createAircraftVisual: async () => visual() };
  const view = new ReplayScene(modules as never, renderer as never, player, 'low');
  await view.load();
  const sync = () => {
    view.sync(0, null);
    for (const e of player.balloons) syncBalloonVisual(scene.getObjectByName(`balloon:${e.id}`) as Group, e, player.time);
  };
  const chutes = () => scene.children.filter((x) => x.name === 'parachute' && x.visible).length;
  for (let pass = 0; pass < 3; pass++) {
    player.seek(recorder.tape.endTime);
    sync();
    expect(chutes()).toBe(1);
    player.seek(0.5);
    await view.afterJump(true);
    sync();
    expect(player.balloons[0].observerBailed).toBe(false);
    expect(chutes()).toBe(0);
  }
});

it('each gun station turns its own gun: a Gotha’s dorsal gunner is not its nose gun', async () => {
  const mission = buildQuickMission(
    { ...QUICK_DEFAULTS, type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'se5a', wingmen: 0 },
    5000,
  );
  const sim = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
  sim.setPlayerStation('dorsal');
  const rec = new TapeRecorder(sim);
  for (let i = 0; i < 125; i++) {
    sim.step(1 / 120);
    rec.afterStep();
  }
  const flown = sim.world.player!;
  const real = getStationAim(flown, 'dorsal');
  expect(real).not.toBeNull();
  expect(getStationAim(flown, 'nose')).toBeNull();
  const player = new TapePlayer(rec.tape);
  player.seek(rec.tape.endTime);
  const laid: { station: string; world: Vector3 }[] = [];
  const modules = {
    preloadAircraftModels: async () => {},
    createAircraftVisual: async () => ({
      ...visual(),
      setStationAim(station: string, body: Vector3) {
        laid.push({ station, world: body.clone().applyQuaternion(player.player!.state.orientation) });
      },
    }),
  };
  const scene = new ReplayScene(modules as never, { scene: new Scene(), createGroundTargetVisual } as never, player, 'low');
  await scene.load();
  laid.length = 0;
  scene.sync(0, null);
  const dorsal = laid.filter((l) => l.station === 'dorsal');
  expect(dorsal.length).toBe(1);
  expect(dorsal[0].world.angleTo(real!)).toBeLessThan(0.02);
  expect(laid.some((l) => l.station === 'nose' && l.world.angleTo(real!) < 0.02)).toBe(false);
});

it('an idle gun goes back to its own station’s rest pose, not one for all', async () => {
  const mission = buildQuickMission(
    { ...QUICK_DEFAULTS, type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'se5a', wingmen: 0 },
    5000,
  );
  const sim = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
  sim.setPlayerStation('dorsal');
  const rec = new TapeRecorder(sim);
  for (let i = 0; i < 125; i++) {
    sim.step(1 / 120);
    rec.afterStep();
  }
  const manned = sim.world.time;
  // Back to the pilot's seat: the dorsal gun stands idle.
  sim.setPlayerStation('pilot');
  for (let i = 0; i < 125; i++) {
    sim.step(1 / 120);
    rec.afterStep();
  }
  expect(getStationAim(sim.world.player!, 'dorsal')).toBeNull();
  const player = new TapePlayer(rec.tape);
  const calls: string[] = [];
  const modules = {
    preloadAircraftModels: async () => {},
    createAircraftVisual: async () => ({
      ...visual(),
      setStationAim(station: string) {
        calls.push(`aim:${station}`);
      },
      stowStation(station: string) {
        calls.push(`stow:${station}`);
      },
    }),
  };
  const scene = new ReplayScene(modules as never, { scene: new Scene(), createGroundTargetVisual } as never, player, 'low');
  await scene.load();
  player.seek(manned - 0.1);
  scene.sync(0, null);
  expect(calls.at(-1)).toBe('aim:dorsal');
  calls.length = 0;
  player.seek(rec.tape.endTime);
  scene.sync(0, null);
  expect(calls).toEqual(['stow:dorsal']);
});
