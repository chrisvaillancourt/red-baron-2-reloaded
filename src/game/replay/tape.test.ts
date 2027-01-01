import { GCProfiler } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { createRng } from '../../sim';
import type { RecordedEvent } from './eventCodec';
import { BUDGET_BYTES, planTape, SAMPLE_HZ, WINDOW_S } from './tape';
import { TapePlayer } from './tapePlayer';
import { castOf } from './tapeRecorder';
import { tapedQuickFlight, type TapedFlight } from './testing/flights';

const DEG = 180 / Math.PI;
const ID_KEYS = ['shooterId', 'targetId', 'aircraftId', 'victimId', 'killerId', 'balloonId', 'aId', 'bId'] as const;

interface Gaps {
  /** Worst distance, m, and angle, degrees, of the aircraft still flying; the 99th percentile angle. */
  metres: number;
  degrees: number;
  degreesP99: number;
  /** Worst distance of a wreck (which may stop dead between two samples when it strikes). */
  wreckMetres: number;
}

/** The gaps between the flight's truth and the playback, seeking to each truth time in `order`. */
function gaps(flight: TapedFlight, player: TapePlayer, order: number[]): Gaps {
  const g: Gaps = { metres: 0, degrees: 0, degreesP99: 0, wreckMetres: 0 };
  const angles: number[] = [];
  for (const k of order) {
    const tr = flight.truth[k];
    player.seek(tr.t);
    const v = player.aircraft.find((a) => a.id === tr.id)!;
    const m = v.state.position.distanceTo(tr.position);
    if (!tr.flying) {
      g.wreckMetres = Math.max(g.wreckMetres, m);
      continue;
    }
    const d = v.state.orientation.angleTo(tr.orientation) * DEG;
    angles.push(d);
    g.metres = Math.max(g.metres, m);
    g.degrees = Math.max(g.degrees, d);
  }
  angles.sort((a, b) => a - b);
  g.degreesP99 = angles[Math.floor(angles.length * 0.99)];
  return g;
}

function expectClose(g: Gaps): void {
  expect(g.metres).toBeLessThan(0.02);
  expect(g.degrees).toBeLessThan(1);
  expect(g.degreesP99).toBeLessThan(0.2);
  expect(g.wreckMetres).toBeLessThan(1);
}

describe('flight tape', () => {
  // A dogfight of five aircraft, with the truth kept every 5 steps: most of them between samples.
  const flight = tapedQuickFlight({ seconds: 240, every: 5, quick: { enemyCount: 3 } });
  const tape = flight.recorder.tape;

  it('plays every aircraft back within centimetres and a fraction of a degree, between samples too', () => {
    expect(flight.truth.length).toBeGreaterThan(5000);
    expectClose(
      gaps(
        flight,
        new TapePlayer(tape),
        flight.truth.map((_, i) => i),
      ),
    );
  });

  it('stays as close after jumps in any order', () => {
    const rng = createRng(7);
    const order = Array.from({ length: 4000 }, () => Math.floor(rng() * flight.truth.length));
    expectClose(gaps(flight, new TapePlayer(tape), order));
  });

  it('saw a fight: guns, hits and tracers are on the tape', () => {
    const kinds = new Set(flight.events.map((e) => e.e.type));
    expect(kinds.has('gun-fired')).toBe(true);
    expect(kinds.has('bullet-hit')).toBe(true);
    expect(tape.tracerCount).toBeGreaterThan(50);
    expect(tape.endTime).toBeGreaterThan(200);
  });

  it('hands each event over once, in order, in the frame it happened', () => {
    const player = new TapePlayer(tape);
    const seen: { from: number; to: number; e: RecordedEvent }[] = [];
    const rng = createRng(3);
    while (player.time < tape.endTime) {
      const from = player.time;
      const to = from + rng() * 0.3;
      player.advance(to, (e) => seen.push({ from, to, e }));
    }
    expect(seen.length).toBe(flight.events.length);
    expect(seen.filter((s) => 'shooterId' in s.e).length).toBeGreaterThan(10);
    for (let i = 0; i < seen.length; i++) {
      const want = flight.events[i];
      const got = seen[i];
      expect(got.e.type).toBe(want.e.type);
      // The aircraft (and balloons) each event is about: sounds and effects are placed by them.
      for (const key of ID_KEYS)
        if (key in want.e) expect((got.e as Record<string, unknown>)[key], key).toBe((want.e as Record<string, unknown>)[key]);
      if ('position' in want.e && 'position' in got.e) expect(got.e.position.distanceTo(want.e.position)).toBeLessThan(1e-3);
      expect(want.t).toBeGreaterThan(got.from);
      expect(want.t).toBeLessThanOrEqual(got.to);
    }
  });

  it('does not hand over events again after a jump back, nor those jumped over', () => {
    const player = new TapePlayer(tape);
    const mid = tape.endTime / 2;
    const seen: number[] = [];
    let count = 0;
    player.advance(mid, () => count++);
    player.seek(mid / 2);
    player.advance(mid / 2 + 5, () => seen.push(player.time));
    const inWindow = flight.events.filter((e) => e.t > mid / 2 && e.t <= mid / 2 + 5).length;
    expect(seen.length).toBe(inWindow);
    player.seek(mid + 20);
    let after = 0;
    player.advance(mid + 25, () => after++);
    expect(after).toBe(flight.events.filter((e) => e.t > mid + 20 && e.t <= mid + 25).length);
  });

  it('flies each tracer where the flight’s round flew, drag and all', () => {
    const player = new TapePlayer(tape);
    const gaps: number[] = [];
    for (const tr of flight.tracers) {
      player.seek(tr.t);
      const shown = player.tracers.bullets;
      // Only rounds at least half a second out, where a missing drag would show.
      tr.at.forEach((p, k) => {
        if (tr.age[k] > 0.5) gaps.push(shown.length ? Math.min(...shown.map((r) => r.position.distanceTo(p))) : Infinity);
      });
    }
    gaps.sort((a, b) => a - b);
    expect(gaps.length).toBeGreaterThan(100);
    // A round's end is known to within a frame, so a few are gone from the playback a little early.
    expect(gaps[Math.floor(gaps.length * 0.95)]).toBeLessThan(0.01);
  });

  it('puts the tracers back where they flew after a jump', () => {
    const a = new TapePlayer(tape);
    const b = new TapePlayer(tape);
    // Half a second after a tracer that flew a second or more left the gun.
    let k = 0;
    while (tape.trEnd[k] - tape.trTime[k] < 1) k++;
    const t = tape.trTime[k] + 0.5;
    a.seek(t - 1);
    for (let s = t - 1; s < t; s += 1 / 60) a.advance(s, () => {});
    a.advance(t, () => {});
    b.seek(t);
    expect(b.tracers.bullets.length).toBe(a.tracers.bullets.length);
    expect(a.tracers.bullets.length).toBeGreaterThan(0);
    const far = Math.max(...a.tracers.bullets.map((r) => Math.min(...b.tracers.bullets.map((q) => q.position.distanceTo(r.position)))));
    expect(far).toBeLessThan(0.01);
  });
});

describe('flight tape limits', () => {
  it('fits an ordinary flight whole, and fifteen minutes of a longer one, in the budget', () => {
    const { core } = tapedQuickFlight({ seconds: 0.1 });
    const cast = castOf(core.world);
    const sizes = planTape(cast);
    expect(sizes.frames).toBeGreaterThanOrEqual(WINDOW_S * SAMPLE_HZ);
    const { recorder } = tapedQuickFlight({ seconds: 0.1 });
    expect(recorder.tape.byteLength).toBeLessThanOrEqual(BUDGET_BYTES);
  });

  it('shortens the frame ring to keep a big flight inside the budget', () => {
    const { core } = tapedQuickFlight({ seconds: 0.1 });
    const cast = castOf(core.world);
    const big = { ...cast, aircraft: Array.from({ length: 30 }, () => cast.aircraft).flat() };
    const sizes = planTape(big);
    expect(sizes.frames).toBeLessThan(WINDOW_S * SAMPLE_HZ);
  });

  it('drops the oldest part first and keeps the rest exact', () => {
    // Room for 40 s of frames and a few thousand events: a 100 s flight overflows both.
    const flight = tapedQuickFlight({ seconds: 100, every: 7, sizes: { frames: 40 * SAMPLE_HZ, events: 4000, tracers: 800, bombs: 64 } });
    const tape = flight.recorder.tape;
    expect(tape.endTime).toBeGreaterThan(99);
    expect(tape.startTime).toBeGreaterThan(tape.endTime - 41);
    const player = new TapePlayer(tape);
    player.seek(0);
    expect(player.time).toBe(tape.startTime);
    const kept = flight.truth.map((_, i) => i).filter((i) => flight.truth[i].t >= tape.startTime + 0.1);
    expectClose(gaps(flight, player, kept));
    const seen: RecordedEvent[] = [];
    player.seek(tape.startTime);
    player.advance(tape.endTime, (e) => seen.push(e));
    expect(seen.length).toBe(flight.events.filter((e) => e.t > tape.startTime).length);
  });

  /** Sampling alone, many times over, on a world that holds still: no garbage to collect. */
  function scavengesWhileSampling({ recorder, core }: TapedFlight, warm: number, samples: number): number {
    const world = core.world;
    for (let i = 0; i < warm; i++) {
      world.time += 1 / SAMPLE_HZ;
      recorder.afterStep();
    }
    const profiler = new GCProfiler();
    profiler.start();
    for (let i = 0; i < samples; i++) {
      world.time += 1 / SAMPLE_HZ;
      recorder.afterStep();
    }
    const gcs = profiler.stop()?.statistics ?? [];
    return gcs.filter((g) => g.gcType === 'Scavenge').length;
  }

  /**
   * The same, but one collection is looked into before it counts: on a slow machine the code may still be settling in
   * (numbers are boxed until it is optimized). Real garbage shows again, and sooner, over three times the samples.
   */
  function garbageWhileSampling(flight: TapedFlight, warm: number, samples: number): number {
    return scavengesWhileSampling(flight, warm, samples) && scavengesWhileSampling(flight, warm, samples * 3);
  }

  it('allocates nothing per frame once recording', () => {
    expect(garbageWhileSampling(tapedQuickFlight({ seconds: 20 }), 50_000, 100_000)).toBe(0);
  });

  it('allocates nothing per frame recording twins either (a Gotha raid, engine by engine)', () => {
    const raid = tapedQuickFlight({
      seconds: 2,
      quick: { type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'se5a', wingmen: 3, enemyCount: 1 },
    });
    expect(raid.recorder.tape.engines).toBe(2);
    // Enough samples that 80 bytes each (the engine loop once did) would fill the young generation.
    expect(garbageWhileSampling(raid, 100_000, 400_000)).toBe(0);
    // Nor once engines are hit: a damaged one took 16 bytes a sample.
    for (const ac of raid.core.world.aircraft) ac.damage.engines = [0.1, 0.3];
<<<<<<< HEAD
    expect(garbageWhileSampling(raid, 100_000, 400_000)).toBe(0);
  });
||||||| 7877a3d
    expect(scavengesWhileSampling(raid, 100_000, 400_000)).toBe(0);
  });
=======
    expect(scavengesWhileSampling(raid, 100_000, 400_000)).toBe(0);
  }, 30_000); // a million samples: 1 to 3 s here, over Vitest's 5 s on a slow CI machine; the count matters, not the time
>>>>>>> origin/main
});
