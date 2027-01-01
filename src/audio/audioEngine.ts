/**
 * WebAudio implementation of the AudioEngine contract (src/core/interfaces.ts).
 *
 * Graph:
 *   engine voices / one-shots -> fxBus ─┐
 *   player loops (wind, wires) -> fxBus  ├─> master -> limiter -> destination
 *   music player -> musicIn -> musicBus ─┤   (musicIn also feeds a hall reverb)
 *   ui sounds -> uiBus ──────────────────┘
 */
import { Quaternion, Vector3, type Camera } from 'three';
import type { AudioEngine, BulletView, MusicCue, WorldQuery } from '../core/interfaces';
import type { AircraftEntity, DamageZone, GameEvent } from '../core/types';
import { GUNS } from '../data/aircraft';
import { predictBombImpact } from '../sim/bombs';
import { SoundBank, type SoundId } from './bank';
import { MusicPlayer } from './music/player';
import { NEAR_MISS_RADIUS, NearMisses } from './nearMiss';
import { airAbsorptionCutoff, dopplerFactor, selectNearest, soundDelay } from './spatial';
import { engineKindFor, type HitMaterial } from './synthBuffers';
import { WhistleQueue, whistleStart, type PendingWhistle } from './whistles';
import { createLimiter } from './limiter';
import { LoopVoice, MultiEngineVoice } from './voices';

export const MAX_ENGINE_VOICES = 6;
const ENGINE_HEAR_RANGE = 3500;
const MAX_ONE_SHOTS = 64;

/**
 * Per-sound UI levels, set from offline measurements (dev/measure-ui-audio.mjs) so
 * every UI sound peaks roughly 8-12 dB under the menu music's peaks: at unity the
 * 0.45 s confirm and 0.35 s back sounds peaked ~2 dB *above* the music and grew
 * tiresome on every button press.
 */
const UI_GAIN: Record<'click' | 'hover' | 'confirm' | 'back' | 'typewriter' | 'stamp', number> = {
  click: 1,
  hover: 0.45,
  confirm: 0.4,
  back: 0.45,
  typewriter: 0.85,
  stamp: 0.9,
};
/** A falling bomb's whistle is heard within this distance of where it lands, m. */
const BOMB_WHISTLE_RANGE = 700;

/** The concrete engine exposes a few extras beyond the shared contract. */
export interface ReloadedAudioEngine extends AudioEngine {
  /** The live context (null in the silent fallback). */
  readonly context: AudioContext | null;
  updateBullets(bullets: readonly BulletView[]): void;
  readonly currentMusic: MusicCue;
}

type HitZone = DamageZone | 'balloon' | 'ground';

interface OneShotOpts {
  gain?: number;
  rate?: number;
  /** World position; omit for a non-spatial (in-head) sound. */
  position?: Vector3;
  /** Panner reference distance, m. */
  ref?: number;
  /** Delay by speed of sound from the listener. */
  delayBySound?: boolean;
  /** Additional delay, s. */
  delay?: number;
  pan?: number;
  bus?: AudioNode;
}

/** What the player hears of his own aircraft's guns, engine and crew. In another aircraft these are silent. */
const OWN_SOUNDS: Partial<Record<GameEvent['type'], readonly (readonly [SoundId, OneShotOpts])[]>> = {
  'gun-jammed': [['jam', { gain: 0.9 }]],
  'gun-cleared': [
    ['latch', { gain: 0.8 }],
    ['latch', { gain: 0.8, delay: 0.18, rate: 0.8 }],
  ],
  'out-of-ammo': [['dryclick', { gain: 0.7 }]],
  'engine-damaged': [
    ['hit:metal', { gain: 0.8, rate: 0.7 }],
    ['jam', { gain: 0.6, rate: 0.6, delay: 0.1 }],
  ],
  'engine-dead': [
    ['jam', { gain: 0.7, rate: 0.5 }],
    ['jam', { gain: 0.5, rate: 0.45, delay: 0.35 }],
  ],
  'fire-started': [['whoomph', { gain: 0.5, rate: 1.6 }]],
  'pilot-hit': [['hit:wood', { gain: 1, rate: 0.45 }]],
};

interface RemoteEngine {
  voice: MultiEngineVoice;
  panner: PannerNode;
}

const _v = new Vector3();
const _q = new Quaternion();

export class WebAudioEngine implements ReloadedAudioEngine {
  readonly context: AudioContext;
  private readonly bank: SoundBank;
  private readonly master: GainNode;
  private readonly output: AudioNode;
  private readonly musicBus: GainNode;
  private readonly fxBus: GainNode;
  private readonly uiBus: GainNode;
  private readonly music: MusicPlayer;
  private activeOneShots = 0;
  /** The flight's one-shots playing or still on their way (sound travel), each ended once. */
  private readonly flightShots = new Map<AudioBufferSourceNode, () => void>();

  // Flight state
  private playerId: number | null = null;
  private playerVoice: MultiEngineVoice | null = null;
  private playerPanner: PannerNode | null = null;
  private playerLoops: Record<'wind' | 'wire1' | 'wire2' | 'buffet' | 'rumble' | 'fire', LoopVoice> | null = null;
  private readonly remote = new Map<number, RemoteEngine>();
  private reselectTimer = 0;
  private voicedIds: number[] = [];
  private readonly listenerPos = new Vector3();
  private readonly listenerVel = new Vector3();
  private readonly lastListenerPos = new Vector3();
  private hasListener = false;
  private world: WorldQuery | null = null;
  private lastClearJam = false;
  private readonly crashed = new Set<number>();
  private readonly nearMisses = new NearMisses();
  private whizzBudget = 0;
  private readonly whistles = new WhistleQueue<PendingWhistle & { point: Vector3 }>();
  private playerSide: AircraftEntity['side'] | null = null;
  private cockpit = true;

  constructor(ctx?: AudioContext) {
    this.context = ctx ?? new AudioContext({ latencyHint: 'interactive' });
    const c = this.context;
    this.bank = new SoundBank(c);

    const limiter = createLimiter(c);
    this.master = c.createGain();
    this.master.connect(limiter.input);
    limiter.output.connect(c.destination);
    this.output = limiter.output;

    this.musicBus = c.createGain();
    this.fxBus = c.createGain();
    this.uiBus = c.createGain();
    this.musicBus.connect(this.master);
    this.fxBus.connect(this.master);
    this.uiBus.connect(this.master);

    const musicIn = c.createGain();
    const reverb = c.createConvolver();
    reverb.buffer = this.bank.hall();
    const reverbGain = c.createGain();
    reverbGain.gain.value = 0.35;
    musicIn.connect(this.musicBus);
    musicIn.connect(reverb).connect(reverbGain).connect(this.musicBus);
    this.music = new MusicPlayer(c, musicIn, { noise: this.bank.noise('white') });

    this.setVolumes(0.8, 0.6, 0.9);
  }

  get currentMusic(): MusicCue {
    return this.music.currentCue;
  }

  async resume(): Promise<void> {
    if (this.context.state !== 'running') await this.context.resume();
  }

  setVolumes(master: number, music: number, effects: number): void {
    const t = this.context.currentTime;
    this.master.gain.setTargetAtTime(clamp01(master), t, 0.05);
    this.musicBus.gain.setTargetAtTime(clamp01(music), t, 0.05);
    this.fxBus.gain.setTargetAtTime(clamp01(effects), t, 0.05);
    this.uiBus.gain.setTargetAtTime(clamp01(effects) * 0.8, t, 0.05);
  }

  playMusic(cue: MusicCue): void {
    if (cue === 'none' || cue === 'flight') this.music.stop();
    else this.music.play(cue);
  }

  playUi(sound: 'click' | 'hover' | 'confirm' | 'back' | 'typewriter' | 'stamp'): void {
    const rate =
      sound === 'typewriter' ? 0.9 + Math.random() * 0.25 : sound === 'click' || sound === 'hover' ? 0.96 + Math.random() * 0.08 : 1;
    this.oneShot(`ui:${sound}`, { bus: this.uiBus, rate, gain: UI_GAIN[sound] });
  }

  warmUp(): Promise<void> {
    return this.bank.warmFlight();
  }

  // -------------------------------------------------------------------------
  // Flight
  // -------------------------------------------------------------------------

  updateFlight(listener: Camera, player: AircraftEntity | null, world: WorldQuery, dt: number, cockpitView: boolean): void {
    const c = this.context;
    this.world = world;
    this.cockpit = cockpitView;
    const now = c.currentTime;

    // --- Listener pose & velocity.
    listener.getWorldPosition(this.listenerPos);
    if (this.hasListener && dt > 0) {
      _v.copy(this.listenerPos).sub(this.lastListenerPos).divideScalar(dt);
      // Camera cuts would produce huge velocities; ignore them.
      if (_v.length() < 400) this.listenerVel.lerp(_v, Math.min(1, dt * 10));
      else this.listenerVel.set(0, 0, 0);
    }
    this.lastListenerPos.copy(this.listenerPos);
    this.hasListener = true;
    listener.getWorldQuaternion(_q);
    const fwd = new Vector3(0, 0, -1).applyQuaternion(_q);
    const up = new Vector3(0, 1, 0).applyQuaternion(_q);
    setListener(c.listener, this.listenerPos, fwd, up, now);

    // --- Player aircraft.
    this.playerId = player?.id ?? null;
    this.playerSide = player?.side ?? null;
    const alive = player && player.outcome !== 'crashed' && player.outcome !== 'collided';
    if (player && alive) {
      this.ensurePlayerVoice(player);
      const s = player.state;
      const pp = this.playerPanner!;
      let doppler = 1;
      let cutoff = 7500;
      if (cockpitView) {
        _v.copy(fwd).multiplyScalar(1.5).add(this.listenerPos);
        setPannerPos(pp, _v, now);
      } else {
        setPannerPos(pp, s.position, now);
        const d = s.position.distanceTo(this.listenerPos);
        doppler = dopplerFactor(s.position, s.velocity, this.listenerPos, this.listenerVel);
        cutoff = airAbsorptionCutoff(d) * 0.8;
      }
      this.playerVoice!.update(
        {
          rpm: s.engineRpm,
          throttle: player.controls.throttle,
          blip: player.controls.blip && player.spec.performance.engineType === 'rotary',
          damage: player.damage.zones.engine,
          dead: player.damage.engineDead,
          doppler,
          cutoff,
          level: cockpitView ? 0.95 : 0.8,
        },
        player.damage.engines,
        s.airspeed * 9,
      );
      this.updatePlayerLoops(player, cockpitView);

      // Hammering a jammed gun (edge-triggered input).
      const press = player.controls.clearJam && !this.lastClearJam;
      this.lastClearJam = player.controls.clearJam;
      if (press && player.guns.some((g) => g.jammed)) this.oneShot('hammer', { gain: 0.8, rate: 0.95 + Math.random() * 0.1 });
    } else {
      this.releasePlayer();
    }

    // --- Other aircraft engines: nearest N get voices.
    this.reselectTimer -= dt;
    if (this.reselectTimer <= 0) {
      this.reselectTimer = 0.4;
      const sources = world.aircraft
        .filter((a) => a.id !== this.playerId && a.state.engineRpm > 30 && a.outcome !== 'crashed' && a.outcome !== 'collided')
        .map((a) => ({ id: a.id, pos: a.state.position }));
      this.voicedIds = selectNearest(sources, this.listenerPos, MAX_ENGINE_VOICES, ENGINE_HEAR_RANGE, new Set(this.remote.keys()));
      const keep = new Set(this.voicedIds);
      for (const [id, r] of this.remote) {
        if (!keep.has(id)) {
          r.voice.dispose(0.5);
          setTimeout(() => r.panner.disconnect(), 1000);
          this.remote.delete(id);
        }
      }
    }
    for (const id of this.voicedIds) {
      const a = world.getEntity(id);
      if (!a || a.kind !== 'aircraft') continue;
      let r = this.remote.get(id);
      if (!r) {
        const panner = makePanner(c, 'HRTF', 30);
        panner.connect(this.fxBus);
        const kind = engineKindFor(a.spec.performance.engineType, a.spec.performance.engineName);
        r = { voice: new MultiEngineVoice(c, this.bank, kind, a.spec.performance.engineCount ?? 1, panner), panner };
        this.remote.set(id, r);
      }
      const s = a.state;
      setPannerPos(r.panner, s.position, now);
      const d = s.position.distanceTo(this.listenerPos);
      r.voice.update(
        {
          rpm: s.engineRpm,
          throttle: a.controls.throttle,
          blip: a.controls.blip && a.spec.performance.engineType === 'rotary',
          damage: a.damage.zones.engine,
          dead: a.damage.engineDead,
          doppler: dopplerFactor(s.position, s.velocity, this.listenerPos, this.listenerVel),
          cutoff: airAbsorptionCutoff(d),
          level: a.spec.role === 'fighter' ? 0.8 : 1,
        },
        a.damage.engines,
        s.airspeed * 9,
      );
    }

    // --- Falling wrecks hitting the ground.
    for (const a of world.aircraft) {
      const wrecked =
        a.damage.destroyed ||
        a.outcome === 'shot-down' ||
        a.outcome === 'crashed' ||
        a.outcome === 'collided' ||
        a.outcome === 'pilot-killed';
      if (wrecked && a.state.heightAboveGround < 3 && a.state.airspeed > 15) this.crashAt(a.id, a.state.position);
    }

    this.whizzBudget = Math.min(4, this.whizzBudget + dt * 8);

    // Falling-bomb whistles whose start has come (at most MAX_WHISTLES at once, nearest first).
    const tNow = this.context.currentTime;
    for (const w of this.whistles.due(tNow)) {
      this.oneShot('bomb-whistle', {
        position: w.point,
        ref: 30,
        gain: 0.55,
        rate: w.rate,
        delay: Math.max(0, w.start - tNow),
        delayBySound: true,
      });
    }
  }

  updateBullets(bullets: readonly BulletView[]): void {
    if (!this.hasListener || this.playerSide === null) return;
    this.nearMisses.update(bullets, this.playerSide, this.listenerPos, (from, distance) => {
      if (this.whizzBudget < 1) return;
      this.whizzBudget -= 1;
      this.oneShot('whizz', {
        position: from.clone().add(this.listenerPos),
        ref: 4,
        gain: 0.9 * (1 - distance / NEAR_MISS_RADIUS) + 0.2,
        rate: 0.9 + Math.random() * 0.2,
      });
    });
  }

  handleEvent(e: GameEvent, listenerPos: Vector3): void {
    if (!this.hasListener) this.listenerPos.copy(listenerPos);
    const isPlayer = (id: number) => id === this.playerId;
    const near = (p: Vector3, r: number) => p.distanceTo(this.listenerPos) < r;
    const own = OWN_SOUNDS[e.type];
    if (own) {
      if ('aircraftId' in e && isPlayer(e.aircraftId)) for (const [id, opts] of own) this.oneShot(id, opts);
      return;
    }
    switch (e.type) {
      case 'drum-change':
        if (isPlayer(e.aircraftId)) this.drumChange();
        return;
      case 'gun-fired': {
        const id = `gun:${e.gun}` as SoundId;
        if (isPlayer(e.shooterId) && this.cockpit) {
          this.oneShot(id, { gain: 0.6, rate: 0.97 + Math.random() * 0.06, pan: (Math.random() - 0.5) * 0.3 });
        } else if (near(e.position, 2500)) {
          this.oneShot(id, { position: e.position.clone(), ref: 15, gain: 0.9, delayBySound: true, rate: 0.95 + Math.random() * 0.1 });
        }
        return;
      }
      case 'bullet-hit':
        if (isPlayer(e.targetId)) this.bulletHitsUs(e.zone);
        else if (near(e.position, 200)) this.bulletHitsNearby(e.zone, e.position);
        return;
      case 'bullet-impact-ground':
        if (near(e.position, 250))
          this.oneShot('hit:wood', {
            position: e.position.clone(),
            ref: 5,
            gain: 0.35,
            rate: 0.4 + Math.random() * 0.2,
            delayBySound: true,
          });
        return;
      case 'structural-failure': {
        const a = this.world?.getEntity(e.aircraftId);
        if (isPlayer(e.aircraftId)) {
          this.oneShot('hit:wood', { gain: 1, rate: 0.6 });
          this.oneShot('crash', { gain: 0.5, rate: 1.3 });
        } else if (a && a.kind === 'aircraft' && near(a.state.position, 800)) {
          this.oneShot('hit:wood', { position: a.state.position.clone(), ref: 20, gain: 1, rate: 0.6, delayBySound: true });
        }
        return;
      }
      case 'aircraft-destroyed':
        if (e.outcome === 'crashed' || this.heightOverGround(e.position) < 40) this.crashAt(e.victimId, e.position);
        return;
      case 'balloon-destroyed':
        this.oneShot('whoomph', { position: e.position.clone(), ref: 80, gain: 1, delayBySound: true });
        return;
      case 'ground-destroyed':
        this.oneShot('explosion', { position: e.position.clone(), ref: 60, gain: 0.9, delayBySound: true });
        return;
      case 'explosion':
        this.oneShot(e.size >= 1.5 ? 'explosion' : 'explosion-small', {
          position: e.position.clone(),
          ref: 40 * Math.max(0.5, e.size),
          gain: Math.min(1, 0.5 + e.size * 0.3),
          delayBySound: true,
        });
        return;
      case 'bomb-released':
        if (isPlayer(e.aircraftId)) this.oneShot('bomb-release', { gain: 0.75, rate: 0.95 + Math.random() * 0.1 });
        else if (near(e.position, 250))
          this.oneShot('bomb-release', { position: e.position.clone(), ref: 6, gain: 0.7, delayBySound: true });
        this.queueWhistle(e.aircraftId, e.storeIndex);
        return;
      case 'bomb-exploded': {
        // Bigger charges are louder, carry further and sit lower.
        const k = Math.cbrt(Math.max(0.2, e.explosiveKg));
        this.oneShot('bomb-burst', {
          position: e.position.clone(),
          ref: 25 * k,
          gain: Math.min(1, 0.45 + 0.18 * k),
          rate: Math.max(0.7, Math.min(1.3, 1.25 - 0.12 * k)),
          delayBySound: true,
        });
        return;
      }
      case 'flak-burst':
        this.oneShot('flak', { position: e.position.clone(), ref: 60, gain: 1, delayBySound: true, rate: 0.9 + Math.random() * 0.2 });
        return;
      case 'collision':
        if (isPlayer(e.aId) || isPlayer(e.bId)) this.oneShot('crash', { gain: 1 });
        else if (near(e.position, 1500)) this.oneShot('crash', { position: e.position.clone(), ref: 30, delayBySound: true });
        return;
      default:
        return;
    }
  }

  private bulletHitsUs(zone: HitZone): void {
    const mat = zoneMaterial(zone);
    this.oneShot(`hit:${mat}`, { gain: mat === 'metal' ? 0.7 : 0.9, rate: 0.9 + Math.random() * 0.2 });
    if (zone === 'pilot') this.oneShot('hit:wood', { gain: 0.9, rate: 0.5 });
  }

  private bulletHitsNearby(zone: HitZone, position: Vector3): void {
    const mat: HitMaterial = zone === 'ground' ? 'wood' : zone === 'engine' ? 'metal' : 'fabric';
    this.oneShot(`hit:${mat}`, { position: position.clone(), ref: 6, gain: 0.5, rate: zone === 'balloon' ? 0.5 : 1 });
  }

  /**
   * A falling bomb's whistle, heard near where it will land: the sim's own prediction for that
   * store from the releasing aircraft (the bomb leaves the CG with its velocity; same ballistics,
   * drag and wind as the real fall), ending as the burst is heard. It is queued (not scheduled, so
   * it holds no voice while the bomb falls) and played with the same sound-travel delay as the
   * burst (updateFlight).
   */
  private queueWhistle(aircraftId: number, storeIndex: number): void {
    const a = this.world?.getEntity(aircraftId);
    if (a?.kind !== 'aircraft' || !this.world) return;
    const hit = predictBombImpact(a, this.world.env, storeIndex);
    if (!hit) return;
    const distance = hit.point.distanceTo(this.listenerPos);
    if (distance >= BOMB_WHISTLE_RANGE) return;
    const rate = 0.94 + Math.random() * 0.12;
    const start = whistleStart(this.context.currentTime, hit.time, rate);
    if (start !== null) this.whistles.add({ start, rate, distance, point: hit.point });
  }

  stopFlight(): void {
    this.whistles.clear();
    // Silence is silence: a burst still travelling to the listener must not arrive in it.
    const t = this.context.currentTime;
    for (const [src, end] of this.flightShots) {
      src.stop(t + 0.05);
      end();
    }
    this.flightShots.clear();
    this.releasePlayer();
    for (const [, r] of this.remote) {
      r.voice.dispose(0.3);
      setTimeout(() => r.panner.disconnect(), 800);
    }
    this.remote.clear();
    this.voicedIds = [];
    this.crashed.clear();
    this.world = null;
    this.hasListener = false;
    this.playerSide = null;
    this.listenerVel.set(0, 0, 0);
  }

  /** Debug/QA: an analyser at the actual destination input, after volume and limiting. */
  debugOutputTap(): AnalyserNode {
    const a = this.context.createAnalyser();
    a.fftSize = 2048;
    this.output.connect(a);
    return a;
  }

  /** Tear down everything (e.g. on page unload). */
  async close(): Promise<void> {
    this.stopFlight();
    this.music.dispose();
    await this.context.close();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private ensurePlayerVoice(player: AircraftEntity): void {
    const kind = engineKindFor(player.spec.performance.engineType, player.spec.performance.engineName);
    const count = player.spec.performance.engineCount ?? 1;
    if (this.playerVoice && this.playerVoice.kind === kind && this.playerVoice.count === count) return;
    this.releasePlayer();
    const c = this.context;
    this.playerPanner = makePanner(c, 'equalpower', 15);
    this.playerPanner.connect(this.fxBus);
    this.playerVoice = new MultiEngineVoice(c, this.bank, kind, count, this.playerPanner);
    this.playerLoops = {
      wind: new LoopVoice(c, this.bank.noise('pink'), this.fxBus, 'lowpass', 400),
      wire1: new LoopVoice(c, this.bank.noise('white'), this.fxBus, 'bandpass', 1000, 28),
      wire2: new LoopVoice(c, this.bank.noise('white'), this.fxBus, 'bandpass', 1470, 28),
      buffet: new LoopVoice(c, this.bank.noise('brown'), this.fxBus, 'lowpass', 90),
      rumble: new LoopVoice(c, this.bank.noise('brown'), this.fxBus, 'lowpass', 200),
      fire: new LoopVoice(c, this.bank.fire(), this.fxBus, 'lowpass', 6000),
    };
  }

  private updatePlayerLoops(player: AircraftEntity, cockpitView: boolean): void {
    const L = this.playerLoops!;
    const s = player.state;
    const a = s.airspeed;
    const view = cockpitView ? 1 : 0.35;
    L.wind.set(Math.min(1.2, (a / 75) ** 2) * 0.35 * view, 250 + a * 22);
    const dive = clamp01(-s.velocity.y / 25);
    const wire = clamp01((a - 45) / 40) ** 2 * (0.35 + 0.65 * dive) * 0.12 * view;
    L.wire1.set(wire, a * 20);
    L.wire2.set(wire * 0.7, a * 29.4);
    const stallAmt = s.stalled ? 1 : clamp01((s.aoa - 0.22) / 0.08);
    const gBuffet = clamp01((s.gLoad - 4) / 2) * 0.6;
    const buffet = Math.max(stallAmt, gBuffet) * clamp01(a / 25) * (0.6 + 0.4 * Math.random()) * 0.6 * view;
    L.buffet.set(buffet, 90, undefined, 0.03);
    const groundSpeed = Math.hypot(s.velocity.x, s.velocity.z);
    const rumble = s.onGround && groundSpeed > 1.5 ? clamp01(groundSpeed / 25) * 0.5 * (0.6 + 0.4 * Math.random()) : 0;
    L.rumble.set(rumble, 180, undefined, 0.03);
    L.fire.set(player.damage.onFire ? 0.45 : 0, 6000, undefined, 0.3);
  }

  private releasePlayer(): void {
    this.playerVoice?.dispose(0.4);
    this.playerVoice = null;
    if (this.playerPanner) {
      const p = this.playerPanner;
      setTimeout(() => p.disconnect(), 1000);
      this.playerPanner = null;
    }
    if (this.playerLoops) {
      for (const l of Object.values(this.playerLoops)) l.dispose(0.4);
      this.playerLoops = null;
    }
  }

  private heightOverGround(p: Vector3): number {
    return this.world ? p.y - this.world.groundHeightAt(p.x, p.z) : Infinity;
  }

  /** An aircraft hits the ground, heard once. */
  private crashAt(id: number, position: Vector3): void {
    if (this.crashed.has(id)) return;
    this.crashed.add(id);
    if (id === this.playerId) {
      this.oneShot('crash', { gain: 1 });
      this.oneShot('explosion-small', { gain: 0.8, delay: 0.1 });
    } else if (position.distanceTo(this.listenerPos) < 4000) {
      this.oneShot('crash', { position: position.clone(), ref: 40, gain: 1, delayBySound: true });
      this.oneShot('explosion-small', { position: position.clone(), ref: 50, gain: 0.8, delayBySound: true, delay: 0.1 });
    }
  }

  private drumChange(): void {
    const t = GUNS.lewis.drumChangeTime;
    this.oneShot('latch', { gain: 0.8 });
    this.oneShot('scrape', { gain: 0.7, delay: 0.3 });
    this.oneShot('scrape', { gain: 0.7, delay: Math.max(0.8, t - 1.3), rate: 0.9 });
    this.oneShot('jam', { gain: 0.6, delay: Math.max(1.2, t - 0.5), rate: 1.5 });
    this.oneShot('latch', { gain: 0.8, delay: Math.max(1.4, t - 0.25), rate: 1.2 });
  }

  private oneShot(id: SoundId, o: OneShotOpts = {}): void {
    if (this.activeOneShots >= MAX_ONE_SHOTS) return;
    const c = this.context;
    if (c.state !== 'running') return;
    const src = c.createBufferSource();
    src.buffer = this.bank.get(id);
    src.playbackRate.value = o.rate ?? 1;
    const g = c.createGain();
    g.gain.value = o.gain ?? 1;
    let t = c.currentTime + (o.delay ?? 0);
    const nodes: AudioNode[] = [src, g];
    src.connect(g);
    if (o.position) {
      const d = o.position.distanceTo(this.listenerPos);
      if (o.delayBySound) t += soundDelay(d);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = airAbsorptionCutoff(d);
      const panner = makePanner(c, d < 400 ? 'HRTF' : 'equalpower', o.ref ?? 15);
      setPannerPos(panner, o.position, c.currentTime);
      g.connect(lp)
        .connect(panner)
        .connect(o.bus ?? this.fxBus);
      nodes.push(lp, panner);
    } else if (o.pan) {
      const sp = c.createStereoPanner();
      sp.pan.value = o.pan;
      g.connect(sp).connect(o.bus ?? this.fxBus);
      nodes.push(sp);
    } else {
      g.connect(o.bus ?? this.fxBus);
    }
    this.activeOneShots++;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      this.activeOneShots--;
      this.flightShots.delete(src);
      for (const n of nodes) n.disconnect();
    };
    src.onended = end;
    if (o.bus !== this.uiBus) {
      this.flightShots.set(src, () => {
        // A short fade rather than a click; the nodes are let go once it has run.
        g.gain.setTargetAtTime(0, c.currentTime, 0.01);
        ended = true;
        this.activeOneShots--;
        setTimeout(() => {
          for (const n of nodes) n.disconnect();
        }, 200);
      });
    }
    src.start(t);
  }
}

function zoneMaterial(zone: HitZone): HitMaterial {
  switch (zone) {
    case 'engine':
    case 'guns':
    case 'fuelTank':
      return 'metal';
    case 'pilot':
    case 'gunner':
    case 'controls':
      return 'wood';
    case 'fuselage':
      return Math.random() < 0.6 ? 'fabric' : 'wood';
    default:
      return 'fabric';
  }
}

function makePanner(c: BaseAudioContext, model: PanningModelType, ref: number): PannerNode {
  const p = c.createPanner();
  p.panningModel = model;
  p.distanceModel = 'inverse';
  p.refDistance = ref;
  p.rolloffFactor = 1.1;
  p.maxDistance = 20000;
  return p;
}

function setPannerPos(p: PannerNode, v: { x: number; y: number; z: number }, t: number): void {
  if (p.positionX) {
    p.positionX.setValueAtTime(v.x, t);
    p.positionY.setValueAtTime(v.y, t);
    p.positionZ.setValueAtTime(v.z, t);
  } else {
    (p as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(v.x, v.y, v.z);
  }
}

function setListener(l: AudioListener, pos: Vector3, fwd: Vector3, up: Vector3, t: number): void {
  if (l.positionX) {
    l.positionX.setValueAtTime(pos.x, t);
    l.positionY.setValueAtTime(pos.y, t);
    l.positionZ.setValueAtTime(pos.z, t);
    l.forwardX.setValueAtTime(fwd.x, t);
    l.forwardY.setValueAtTime(fwd.y, t);
    l.forwardZ.setValueAtTime(fwd.z, t);
    l.upX.setValueAtTime(up.x, t);
    l.upY.setValueAtTime(up.y, t);
    l.upZ.setValueAtTime(up.z, t);
  } else {
    const legacy = l as unknown as {
      setPosition(x: number, y: number, z: number): void;
      setOrientation(x: number, y: number, z: number, ux: number, uy: number, uz: number): void;
    };
    legacy.setPosition(pos.x, pos.y, pos.z);
    legacy.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}
