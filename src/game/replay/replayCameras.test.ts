import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { LIVE_REACH_M } from './photoMode';
import { noInput, ReplayCameras } from './replayCameras';
import { tapedQuickFlight } from './testing/flights';

describe('photo cameras stay within reach', () => {
  const { core } = tapedQuickFlight({ seconds: 1 });
  const ac = core.world.player!;
  const p = ac.state.position;

  function photoCameras(): ReplayCameras {
    const cams = new ReplayCameras(70, 16 / 9, 0.2, 20000);
    cams.maxDistance = LIVE_REACH_M;
    cams.confined = true;
    return cams;
  }

  it('has its first pose near the aircraft before any frame', () => {
    const cams = photoCameras();
    cams.orbitFrom(p.clone().add(new Vector3(30, 5, 0)), ac);
    expect(cams.camera.position.distanceTo(p)).toBeLessThanOrEqual(LIVE_REACH_M);
  });

  it('switching to free on the very first frame (Y held) never leaves the reach', () => {
    const cams = photoCameras();
    cams.orbitFrom(p.clone().add(new Vector3(30, 5, 0)), ac);
    cams.setView('free');
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      cams.update(1 / 60, ac, core.world, p, noInput());
      worst = Math.max(worst, cams.camera.position.distanceTo(p));
    }
    expect(worst).toBeLessThanOrEqual(LIVE_REACH_M + 1e-6);
  });

  it('a glide from far away is held within reach in every frame', () => {
    const cams = photoCameras();
    cams.orbitFrom(p.clone().add(new Vector3(30, 5, 0)), ac);
    cams.camera.position.set(p.x + 5000, p.y, p.z);
    cams.setView('free');
    const move = { ...noInput(), move: new Vector3(1, 0, 1) };
    let worst = 0;
    for (let i = 0; i < 120; i++) {
      cams.update(1 / 60, ac, core.world, p, move);
      worst = Math.max(worst, cams.camera.position.distanceTo(p));
    }
    expect(worst).toBeLessThanOrEqual(LIVE_REACH_M + 1e-6);
  });
});
