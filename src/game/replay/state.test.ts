import { expect, it } from 'vitest';
import { TapePlayer } from './tapePlayer';
import { tapedQuickFlight } from './testing/flights';

/**
 * Sounds and effects read more of an aircraft than its pose (audioEngine.ts: the crash when a
 * wreck reaches the ground, the buffet from the angle of attack and the g). The playback has them
 * as the flight did, at the samples and between them.
 */
it('plays back height above ground, angle of attack, sideslip, g and turn rate', () => {
  const flight = tapedQuickFlight({ seconds: 240, every: 5, seed: 5003, quick: { enemyCount: 3 } });
  const player = new TapePlayer(flight.recorder.tape);
  const worst = { agl: 0, aoa: 0, beta: 0, g: 0, spin: 0 };
  let high = 0;
  for (const tr of flight.truth) {
    if (!tr.flying) continue;
    player.seek(tr.t);
    const s = player.aircraft.find((a) => a.id === tr.id)!.state;
    worst.agl = Math.max(worst.agl, Math.abs(s.heightAboveGround - tr.heightAboveGround));
    worst.aoa = Math.max(worst.aoa, Math.abs(s.aoa - tr.aoa));
    worst.beta = Math.max(worst.beta, Math.abs(s.sideslip - tr.sideslip));
    worst.g = Math.max(worst.g, Math.abs(s.gLoad - tr.gLoad));
    worst.spin = Math.max(worst.spin, s.angularVelocity.distanceTo(tr.angularVelocity));
    if (tr.heightAboveGround > 500) high++;
  }
  expect(high).toBeGreaterThan(1000);
  expect(worst.agl).toBeLessThan(0.05);
  expect(worst.aoa).toBeLessThan(0.05);
  expect(worst.beta).toBeLessThan(0.05);
  expect(worst.g).toBeLessThan(0.5);
  expect(worst.spin).toBeLessThan(1);
});

it('a wreck shot down high is high in the replay too', () => {
  const flight = tapedQuickFlight({ seconds: 320, seed: 5000, quick: { enemyCount: 3 } });
  const player = new TapePlayer(flight.recorder.tape);
  const downed = flight.events.filter((x) => x.e.type === 'aircraft-destroyed');
  expect(downed.length).toBeGreaterThan(0);
  for (const { t, e } of downed) {
    if (e.type !== 'aircraft-destroyed') continue;
    player.seek(t + 0.051);
    const a = player.aircraft.find((x) => x.id === e.victimId)!;
    const p = a.state.position;
    expect(a.state.heightAboveGround).toBeCloseTo(p.y - flight.recorder.tape.cast.world.groundHeightAt(p.x, p.z), 3);
  }
});
