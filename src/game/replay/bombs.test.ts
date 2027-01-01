import { describe, expect, it } from 'vitest';
import { BOMB_FALL_S, planTape, SAMPLE_HZ, WINDOW_S } from './tape';
import { TapePlayer } from './tapePlayer';
import { castOf } from './tapeRecorder';
import { tapedQuickFlight } from './testing/flights';

describe('bombs on tape', () => {
  // An ordinary raid: five Breguets, every bomb released.
  const flight = tapedQuickFlight({
    seconds: 420,
    every: 7,
    quick: { type: 'bombing', playerAircraft: 'breguet_14b2', wingmen: 4, enemyCount: 1 },
  });
  const tape = flight.recorder.tape;
  const released = flight.events.filter((e) => e.e.type === 'bomb-released');

  it('keeps every bomb of the raid, from its release to its burst', () => {
    const carried = flight.core.world.allAircraft().reduce((n, a) => n + (a.spec.bombs ?? []).reduce((m, s) => m + s.count, 0), 0);
    expect(carried).toBeGreaterThanOrEqual(4 * 32);
    expect(released.length).toBe(carried);
    expect(tape.startTime).toBe(tape.frameTime(0));
    const player = new TapePlayer(tape);
    let shownAt = 0;
    for (let f = tape.firstFrame; f < tape.frameCount; f++) {
      const n = tape.bombCountAt[tape.frameSlot(f)];
      if (!n) continue;
      player.seek(tape.frameTime(f));
      expect(player.bombTrack.bombs.length).toBe(n);
      shownAt++;
    }
    expect(shownAt).toBeGreaterThan(10 * SAMPLE_HZ);
    // The room given to each bomb: no bomb of the raid fell for longer.
    let oldest = 0;
    for (let i = 0; i < Math.min(tape.bombCount, tape.sizes.bombs); i++) oldest = Math.max(oldest, tape.bAge[i]);
    expect(oldest).toBeGreaterThan(5);
    expect(oldest).toBeLessThan(BOMB_FALL_S);
  });

  it('has room for five bombers’ bombs, and still fifteen minutes of frames', () => {
    const cast = castOf(flight.core.world);
    const flown = cast.aircraft.find((a) => a.id === cast.playerId)!;
    const breguet = { ...flown, bombs: flown.spec.bombs!.map((s) => s.count) }; // loaded, as at take-off
    const five = { ...cast, aircraft: [...cast.aircraft.filter((a) => !a.bombs?.length), ...Array.from({ length: 5 }, () => breguet)] };
    const sizes = planTape(five);
    expect(sizes.bombs).toBeGreaterThanOrEqual(5 * 32 * BOMB_FALL_S * SAMPLE_HZ);
    expect(sizes.frames).toBeGreaterThan(WINDOW_S * SAMPLE_HZ);
  });

  it('shows each falling bomb where it really was, between samples too', () => {
    const player = new TapePlayer(tape);
    let worst = 0;
    let seen = 0;
    for (const truth of flight.bombs) {
      player.seek(truth.t);
      const shown = player.bombTrack.bombs;
      if (shown.length !== truth.at.length) continue; // released or burst between the sample and now
      for (const p of truth.at) {
        worst = Math.max(worst, Math.min(...shown.map((b) => b.position.distanceTo(p))));
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(0.002);
  });

  it('starts the replay no earlier than the bombs it still has, when their ring overflows', () => {
    const small = tapedQuickFlight({
      seconds: 420,
      quick: { type: 'bombing', playerAircraft: 'breguet_14b2', wingmen: 1, enemyCount: 1 },
      sizes: { frames: 420 * SAMPLE_HZ, events: 98_304, tracers: 49_152, bombs: 2000 },
    });
    const t = small.recorder.tape;
    expect(t.bombCount).toBeGreaterThan(t.sizes.bombs);
    const player = new TapePlayer(t);
    for (let f = t.frameAt(t.startTime); f < t.frameCount; f++) {
      const n = t.bombCountAt[t.frameSlot(f)];
      if (t.frameTime(f) < t.startTime || !n) continue;
      player.seek(t.frameTime(f));
      expect(player.bombTrack.bombs.length).toBe(n);
    }
  });
});
