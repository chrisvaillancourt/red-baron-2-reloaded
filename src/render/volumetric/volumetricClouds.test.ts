/**
 * The noise worker's failures (volumetricClouds.ts loadNoise): an error is dealt with, not left to raise the game's
 * fatal-error card; a worker that never answers can't keep a mission loading; a disposed world leaves no worker.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Weather } from '../../core/types';
import { QUALITY } from '../quality';
import { NOISE_DEADLINE_MS, VolumetricClouds } from './volumetricClouds';

const w: Weather = { cloudCover: 0.35, cloudBaseM: 1500, cloudTopM: 2300, wind: [4, 0, -1], turbulence: 0, visibilityM: 30000 };

/** A worker that does whatever the test tells it to, and remembers being terminated. */
class FakeWorker {
  static last: FakeWorker | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessageerror: ((e: Event) => void) | null = null;
  terminated = false;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(): void {}
  terminate(): void {
    this.terminated = true;
  }
}

const make = () => new VolumetricClouds(QUALITY.high, QUALITY.high.volumetricClouds!, w, (x) => x, null, null);

describe('the cloud noise worker', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    FakeWorker.last = null;
  });

  it('keeps a worker error from the window (the fatal-error card) and still gets the noise', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const v = make();
    const worker = FakeWorker.last!;
    const error = new Event('error', { cancelable: true });
    worker.onerror!(error);
    expect(error.defaultPrevented).toBe(true);
    await v.ready;
    expect(worker.terminated).toBe(true);
    v.dispose();
  });

  it('gives up on a worker that never answers, so the world is ready all the same', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const v = make();
    let ready = false;
    void v.ready.then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(NOISE_DEADLINE_MS - 100);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toBe(true);
    expect(FakeWorker.last!.terminated).toBe(true);
    v.dispose();
  });

  it('is stopped when the world is disposed, and builds nothing after', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const v = make();
    const worker = FakeWorker.last!;
    v.dispose();
    expect(worker.terminated).toBe(true);
    // A late error must not build the noise on the main thread (about 0.7 s) for a world that has gone.
    const t0 = performance.now();
    worker.onerror?.(new Event('error', { cancelable: true }));
    await v.ready;
    expect(performance.now() - t0).toBeLessThan(100);
  });
});
