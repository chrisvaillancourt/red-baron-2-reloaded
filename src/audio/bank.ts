/**
 * Lazily renders the synthesised buffers of ./synthBuffers.ts into
 * AudioBuffers for a given context, with a few variants per sound.
 */
import type { GunType } from '../core/types';
import {
  balloonWhoomph,
  bombBurst,
  bombRelease,
  bombWhistle,
  crashCrunch,
  drumScrape,
  engineLoop,
  explosion,
  fireLoop,
  flakCrump,
  gunShot,
  hallImpulse,
  hammerClank,
  hitSound,
  jamClunk,
  latchClick,
  noiseLoop,
  uiSound,
  whizz,
  type EngineKind,
  type HitMaterial,
  type UiSound,
} from './synthBuffers';

export type SoundId =
  | `gun:${GunType}`
  | `hit:${HitMaterial}`
  | 'whizz'
  | 'flak'
  | 'explosion'
  | 'explosion-small'
  | 'whoomph'
  | 'crash'
  | 'jam'
  | 'hammer'
  | 'latch'
  | 'dryclick'
  | 'scrape'
  | 'bomb-release'
  | 'bomb-whistle'
  | 'bomb-burst'
  | `ui:${UiSound}`;

const VARIANTS: Partial<Record<string, number>> = {
  gun: 4,
  hit: 4,
  whizz: 3,
  flak: 3,
  hammer: 2,
  'bomb-burst': 2,
  'ui:typewriter': 4,
};

/** Every sound a flight can play. Typed as a full record, so a new sound can't be left out. */
const FLIGHT_SOUNDS: Record<Exclude<SoundId, `ui:${UiSound}`>, true> = {
  'gun:vickers': true,
  'gun:spandau': true,
  'gun:lewis': true,
  'gun:parabellum': true,
  'gun:hotchkiss': true,
  'hit:fabric': true,
  'hit:wood': true,
  'hit:metal': true,
  whizz: true,
  flak: true,
  explosion: true,
  'explosion-small': true,
  whoomph: true,
  crash: true,
  jam: true,
  hammer: true,
  latch: true,
  dryclick: true,
  scrape: true,
  'bomb-release': true,
  'bomb-whistle': true,
  'bomb-burst': true,
};
const ENGINES: Record<EngineKind, true> = { rotary9: true, inline6: true, v8: true, v12: true };

/** Rendering stops for a frame after this long, so a loading screen keeps moving, ms. */
const WARM_SLICE_MS = 12;

export class SoundBank {
  private readonly cache = new Map<string, AudioBuffer[]>();
  private readonly loops = new Map<string, AudioBuffer>();

  constructor(private readonly ctx: BaseAudioContext) {}

  private toBuffer(data: Float32Array, channels: Float32Array[] = [data]): AudioBuffer {
    const b = this.ctx.createBuffer(channels.length, data.length, this.ctx.sampleRate);
    channels.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    return b;
  }

  private render(id: SoundId, seed: number): Float32Array {
    const sr = this.ctx.sampleRate;
    const [kind, arg] = id.split(':') as [string, string | undefined];
    switch (kind) {
      case 'gun':
        return gunShot(arg as GunType, sr, seed);
      case 'hit':
        return hitSound(arg as HitMaterial, sr, seed);
      case 'whizz':
        return whizz(sr, seed);
      case 'flak':
        return flakCrump(sr, seed);
      case 'explosion':
        return explosion(sr, seed, 3);
      case 'explosion-small':
        return explosion(sr, seed + 50, 1.6);
      case 'whoomph':
        return balloonWhoomph(sr, seed);
      case 'crash':
        return crashCrunch(sr, seed);
      case 'jam':
        return jamClunk(sr, seed);
      case 'hammer':
        return hammerClank(sr, seed);
      case 'latch':
        return latchClick(sr, seed, 1);
      case 'dryclick':
        return latchClick(sr, seed + 7, 1.8);
      case 'scrape':
        return drumScrape(sr, seed);
      case 'bomb-release':
        return bombRelease(sr, seed);
      case 'bomb-whistle':
        return bombWhistle(sr, seed);
      case 'bomb-burst':
        return bombBurst(sr, seed);
      case 'ui':
        return uiSound(arg as UiSound, sr, seed);
    }
    throw new Error(`Unknown sound ${id}`);
  }

  /** A random variant of the sound. */
  get(id: SoundId): AudioBuffer {
    let list = this.cache.get(id);
    if (!list) {
      const n = VARIANTS[id] ?? VARIANTS[id.split(':')[0]] ?? 1;
      list = Array.from({ length: n }, (_, i) => this.toBuffer(this.render(id, i + 1)));
      this.cache.set(id, list);
    }
    return list[Math.floor(Math.random() * list.length)];
  }

  /**
   * Render every sound a flight can play, a slice at a time. A sound rendered in flight costs
   * its first use up to 15 ms of a frame (the flak's three variants).
   */
  async warmFlight(): Promise<void> {
    const jobs: (() => unknown)[] = [
      ...(Object.keys(FLIGHT_SOUNDS) as SoundId[]).map((id) => () => this.get(id)),
      ...(Object.keys(ENGINES) as EngineKind[]).map((kind) => () => this.engine(kind)),
      ...(['white', 'pink', 'brown'] as const).map((kind) => () => this.noise(kind)),
      () => this.fire(),
    ];
    let t0 = performance.now();
    for (const job of jobs) {
      job();
      if (performance.now() - t0 < WARM_SLICE_MS) continue;
      await new Promise((r) => setTimeout(r, 0));
      t0 = performance.now();
    }
  }

  engine(kind: EngineKind): AudioBuffer {
    return this.loop(`engine:${kind}`, () => engineLoop(kind, this.ctx.sampleRate, 3));
  }

  noise(kind: 'white' | 'pink' | 'brown'): AudioBuffer {
    return this.loop(`noise:${kind}`, () => noiseLoop(kind, this.ctx.sampleRate, 4));
  }

  fire(): AudioBuffer {
    return this.loop('fire', () => fireLoop(this.ctx.sampleRate));
  }

  hall(): AudioBuffer {
    const key = 'hall';
    let b = this.loops.get(key);
    if (!b) {
      const [l, r] = hallImpulse(this.ctx.sampleRate);
      b = this.toBuffer(l, [l, r]);
      this.loops.set(key, b);
    }
    return b;
  }

  private loop(key: string, make: () => Float32Array): AudioBuffer {
    let b = this.loops.get(key);
    if (!b) {
      b = this.toBuffer(make());
      this.loops.set(key, b);
    }
    return b;
  }
}
