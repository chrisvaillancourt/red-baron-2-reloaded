/**
 * A recovered flight (a new renderer after the graphics device is lost) waits for the new world behind its loading
 * card for RECOVER_TERRAIN_MS. With a cloud noise worker that never answers, the noise must be built before that
 * wait ends: built after, the main thread stops for about 0.7 s in flight and the clouds change under the player.
 */
import { afterEach, expect, it, vi } from 'vitest';
import type { Weather } from '../core/types';
import { QUALITY } from '../render/quality';
import { VolumetricClouds } from '../render/volumetric/volumetricClouds';
import { FlightSession, RECOVER_TERRAIN_MS } from './flightSession';

const w: Weather = { cloudCover: 0.35, cloudBaseM: 1500, cloudTopM: 2300, wind: [4, 0, -1], turbulence: 0, visibilityM: 30000 };

/** A worker that never answers. */
class SilentWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessageerror: ((e: Event) => void) | null = null;
  postMessage(): void {}
  terminate(): void {}
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('a recovered flight resumes with the cloud noise built, even when the worker never answers', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('Worker', SilentWorker);
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => setTimeout(() => fn(performance.now()), 16));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const v = new VolumetricClouds(QUALITY.high, QUALITY.high.volumetricClouds!, w, (x) => x, null, null);
  let ready = false;
  void v.ready.then(() => (ready = true));
  const renderer = { lost: false, update() {}, render() {}, whenReady: () => v.ready, prewarm: async () => {} };
  const session = { rig: { camera: null }, finished: false };
  const stream = (FlightSession.prototype as unknown as { streamAndPrewarm(r: unknown, ms: number): Promise<void> }).streamAndPrewarm;
  let resumed = -1;
  let readyThen = false;
  void stream.call(session, renderer, RECOVER_TERRAIN_MS).then(() => {
    resumed = performance.now();
    readyThen = ready;
  });
  await vi.advanceTimersByTimeAsync(RECOVER_TERRAIN_MS + 100);
  // Ready when the flight resumes: the wait ended because the world was, not because its time ran out.
  expect(readyThen).toBe(true);
  expect(resumed).toBeGreaterThan(0);
  expect(resumed).toBeLessThan(RECOVER_TERRAIN_MS);
  v.dispose();
});
