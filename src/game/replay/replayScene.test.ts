import { Group, Scene } from 'three';
import { expect, it } from 'vitest';
import { createBalloonVisual, syncBalloonVisual } from '../../render/objects/balloon';
import { createGroundTargetVisual, setGroundTargetDestroyed } from '../../render/objects/groundTargets';
import { ReplayScene } from './replayScene';
import { TapePlayer } from './tapePlayer';
import { tapedQuickFlight } from './testing/flights';

const visual = () => ({ object: new Group(), update() {}, setCockpitView() {}, dispose() {} });

it('a jump back past an observer’s bail-out takes his parachute away', async () => {
  const { core, recorder } = tapedQuickFlight({ seconds: 1, quick: { type: 'balloon-attack' } });
  const b = core.world.balloons[0];
  Object.assign(b, { destroyed: true, observerBailed: true, burning: true, health: 0 });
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
    await view.rewind();
    sync();
    expect(player.balloons[0].observerBailed).toBe(false);
    expect(chutes()).toBe(0);
  }
});
