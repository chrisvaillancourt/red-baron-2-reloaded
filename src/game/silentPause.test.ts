import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../core/interfaces';
import { FlightAudio } from './flightAudio';
import { desktopSession } from './testing/desktopSession';

/** A flight that stands still is silent, whatever holds it, and sounds again when it goes on (Q-26). */
interface HeldSession {
  started: boolean;
  touchCapable: boolean;
  touchCapture: boolean;
  mapOpen: boolean;
  tick(now: number): void;
  setPaused(p: boolean, menu?: boolean): void;
  interruptTouch(): void;
}

/** As the audio engine: every update keeps the engines running, until `stopFlight`. */
function fakeEngine() {
  const engine = { sounding: false, stops: 0 };
  const api: Partial<AudioEngine> = {
    resume: async () => {},
    updateFlight: () => void (engine.sounding = true),
    handleEvent: () => {},
    updateBullets: () => {},
    stopFlight: () => {
      engine.sounding = false;
      engine.stops++;
    },
  };
  return Object.assign(engine, { api: api as AudioEngine });
}

function flight() {
  const d = desktopSession([]);
  const s = d.session as unknown as HeldSession;
  const engine = fakeEngine();
  Object.assign(s, {
    started: true,
    audio: new FlightAudio(engine.api),
    renderer: { update: () => {}, render: () => {} },
    step: () => {},
  });
  // The HUD comes after the sound in a frame: what it is given doesn't matter here.
  Object.assign(d.hud, { update: () => {}, setGEffect: () => {} });
  let now = 0;
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) s.tick((now += 1000 / 60));
  };
  frames(3);
  expect(engine.sounding).toBe(true);
  return { s, engine, frames, resume: d.resume };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a held flight', () => {
  it('is silent on the pause card, asks for silence once, and sounds again on resuming', () => {
    const { s, engine, frames, resume } = flight();
    s.setPaused(true);
    frames(30);
    expect(engine.sounding).toBe(false);
    expect(engine.stops).toBe(1);
    resume();
    frames(1);
    expect(engine.sounding).toBe(true);
    // A second pause is as silent as the first.
    s.setPaused(true);
    frames(2);
    expect(engine.sounding).toBe(false);
  });

  it('is silent while it asks whether to end the flight', () => {
    const { s, engine, frames } = flight();
    s.setPaused(true, false);
    frames(2);
    expect(engine.sounding).toBe(false);
  });

  it('stays silent on the pause card after an interruption (the phone locked, another app)', () => {
    const { s, engine, frames, resume } = flight();
    s.touchCapable = true;
    s.interruptTouch();
    expect(engine.sounding).toBe(false);
    frames(3);
    expect(engine.sounding).toBe(false);
    resume();
    frames(1);
    expect(engine.sounding).toBe(true);
  });

  it.each(['touchCapture', 'mapOpen'] as const)('is silent under the touch menu and map (%s)', (holds) => {
    const { s, engine, frames } = flight();
    s.touchCapable = true;
    s[holds] = true;
    frames(3);
    expect(engine.sounding).toBe(false);
    s[holds] = false;
    frames(1);
    expect(engine.sounding).toBe(true);
  });
});

it('a desktop flight goes on under the map, and so does its sound', () => {
  const { s, engine, frames } = flight();
  s.mapOpen = true;
  frames(3);
  expect(engine.sounding).toBe(true);
  expect(engine.stops).toBe(0);
});
