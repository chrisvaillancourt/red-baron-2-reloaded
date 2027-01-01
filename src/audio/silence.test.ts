import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import type { GameEvent } from '../core/types';
import { WebAudioEngine } from './audioEngine';

/** A Web Audio node or parameter that takes anything: reads what was set, otherwise another of itself. */
function anything(): Record<string | symbol, unknown> {
  const set = new Map<string | symbol, unknown>();
  const p: Record<string | symbol, unknown> = new Proxy(function () {} as unknown as Record<string | symbol, unknown>, {
    get(_t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'connect') return (n: unknown) => n;
      if (k === 'then') return undefined;
      if (!set.has(k)) set.set(k, anything());
      return set.get(k);
    },
    set(_t, k, v) {
      set.set(k, v);
      return true;
    },
    apply: () => p,
  });
  return p;
}

interface FakeSource {
  startAt: number | null;
  stopAt: number | null;
  onended: (() => void) | null;
  bus: unknown;
}

/** Enough of an AudioContext for the engine, recording every buffer source it starts. */
function fakeContext() {
  const sources: FakeSource[] = [];
  const ctx = anything();
  ctx.sampleRate = 4000;
  ctx.currentTime = 10;
  ctx.state = 'running';
  ctx.createBuffer = (channels: number, length: number, sampleRate: number) => {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      length,
      sampleRate,
      numberOfChannels: channels,
      duration: length / sampleRate,
      copyToChannel() {},
      getChannelData: (i: number) => data[i],
    };
  };
  ctx.createBufferSource = () => {
    const node = anything();
    const rec: FakeSource = { startAt: null, stopAt: null, onended: null, bus: null };
    node.start = (t = ctx.currentTime as number) => (rec.startAt = t);
    node.stop = (t = ctx.currentTime as number) => (rec.stopAt = t);
    Object.defineProperty(rec, 'onended', { get: () => node.onended as (() => void) | null });
    sources.push(rec);
    return node;
  };
  return { ctx: ctx as unknown as AudioContext, sources };
}

const flak = (x: number): GameEvent => ({ type: 'flak-burst', position: new Vector3(x, 1000, 0) }) as unknown as GameEvent;
const at = new Vector3(0, 1000, 0);
/** Silent by then: never started, or stopped within a short fade of now. */
const silentSoon = (s: FakeSource, now: number) => s.stopAt !== null && s.stopAt <= now + 0.25;

it('falling silent stops the sounds already on their way (an explosion heard after its travel time)', () => {
  const { ctx, sources } = fakeContext();
  const audio = new WebAudioEngine(ctx);
  audio.handleEvent(flak(1000), at);
  const burst = sources.at(-1)!;
  expect(burst.startAt).toBeGreaterThan(12); // about 3 s of sound travel
  audio.playUi('click');
  const click = sources.at(-1)!;
  audio.stopFlight();
  expect(silentSoon(burst, 10)).toBe(true);
  // The pause card's own sounds are not the flight's.
  expect(click.stopAt).toBeNull();
});

it('sound comes back after the silence, with room for every one-shot again', () => {
  const { ctx, sources } = fakeContext();
  const audio = new WebAudioEngine(ctx);
  for (let i = 0; i < 80; i++) audio.handleEvent(flak(1000 + i), at);
  audio.stopFlight();
  // Stopped sources report their end later; the next burst after resuming is heard all the same.
  const before = sources.length;
  audio.handleEvent(flak(500), at);
  expect(sources.length).toBe(before + 1);
  expect(sources.at(-1)!.stopAt).toBeNull();
});
