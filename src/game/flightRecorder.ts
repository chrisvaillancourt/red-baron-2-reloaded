/**
 * Flight recorder: the statistics a flight report needs that the MissionResult doesn't carry
 * (docs/game.md "Flight report"). Hits taken, what took the player out, time in combat, each
 * enemy's first firing pass (from above, out of the sun, seen or unseen), the player's gunnery
 * (aimStats.ts), time at each crew station, time compression and frame rate. Headless (no DOM), so the autoplayer and tests can record a flight too.
 *
 * Feed it: `afterStep()` after every SimCore step, `frame()` and `frameWork()` once per rendered
 * frame (browser only), and `telemetry()` when the flight ends. It subscribes to the core's event bus itself.
 */
import type { AIController } from '../core/interfaces';
import type { AircraftEntity, CrewStationId, EnemyEntryTelemetry, FlightTelemetry } from '../core/types';
import { crewStations } from '../data/crew';
import { EntryTracker, type PassRecord } from '../ai/entryStats';
import { AimTracker } from './aimStats';
import { LossCauseTracker } from './lossCause';
import type { SimCore } from './simCore';

/** Seconds between geometry and combat samples (mission time). */
const SAMPLE_S = 0.1;
/** Frame-time histogram: 0.5 ms buckets up to 250 ms (4 fps). */
const BUCKET_MS = 0.5;
const BUCKETS = 500;
/** A wait this long between frames is visible at 60 Hz: one was dropped (as in tools/playtest/perf-summary.mjs). */
const LATE_MS = 25;

export interface FlightRecorderOptions {
  /** Did the human player know about this enemy (the HUD's PlayerAwareness)? */
  playerKnows?(enemyId: number): boolean;
}

export class FlightRecorder {
  private readonly loss: LossCauseTracker;
  private readonly entries: EntryTracker;
  private readonly aim: AimTracker;
  private readonly firstPass = new Map<number, PassRecord>();
  private hitsTaken = 0;
  private nextSample = 0;
  private compressedRealS = 0;
  private compressedSimS = 0;
  private maxScale = 1;
  private readonly frameTimes = new TimeHistogram();
  private readonly workTimes = new TimeHistogram();
  private lateFrames = 0;
  private longestFrameMs = 0;
  /** Seconds at each crew station; null on a single-seater. */
  private readonly stationTime: Partial<Record<CrewStationId, number>> | null;
  private lastStepT: number;
  private readonly unsub: () => void;

  constructor(
    private readonly core: SimCore,
    opts: FlightRecorderOptions = {},
  ) {
    const world = core.world;
    const player = world.player;
    this.loss = new LossCauseTracker(world, player, () => (player ? phaseOf(core.ai.get(player.id)) : '?'));
    this.entries = new EntryTracker(
      world,
      (id) => core.ai.get(id),
      (a) => String(a.id),
      undefined,
      {
        // Combat time is reported for the player only; skip the per-aircraft turn bookkeeping.
        combatOf: (a) => a === player,
        seenBy: (target, shooter) => (player && target.id === player.id && opts.playerKnows ? opts.playerKnows(shooter.id) : undefined),
        onPass: (p) => {
          if (!player || p.shooter.side === player.side || this.firstPass.has(p.shooter.id)) return;
          this.firstPass.set(p.shooter.id, p);
        },
      },
    );
    this.aim = new AimTracker(world, player);
    this.stationTime = player && crewStations(player.spec).length > 1 ? {} : null;
    this.lastStepT = world.time;
    this.unsub = core.bus.onAny((e) => {
      this.loss.onEvent(e);
      this.aim.onEvent(e);
      if (e.type === 'bullet-hit' && player && e.targetId === player.id) this.hitsTaken++;
      if (e.type === 'gun-fired') {
        const a = world.getEntity(e.shooterId);
        if (a?.kind === 'aircraft') this.entries.onFired(a, e.mountIndex);
      }
    });
  }

  /** After every sim step. */
  afterStep(): void {
    this.loss.step();
    this.aim.afterStep();
    const world = this.core.world;
    const h = world.time - this.lastStepT;
    this.lastStepT = world.time;
    if (this.stationTime && world.player?.outcome === null) {
      const st = this.core.playerStation;
      this.stationTime[st] = (this.stationTime[st] ?? 0) + h;
    }
    if (world.time < this.nextSample) return;
    const dt = SAMPLE_S + (world.time - this.nextSample);
    this.nextSample = world.time + SAMPLE_S;
    // Also accumulates the player's combat time: alive, with an enemy within 1.5 km.
    this.entries.sample(dt);
  }

  /**
   * Once per rendered frame. `dtRaw`: real seconds since the last frame, unclamped (frame rate).
   * `dtStep`: the real seconds the session let the sim advance (clamped to its MAX_FRAME_DT), so
   * a background tab or hitch doesn't inflate the compression totals.
   */
  frame(dtRaw: number, dtStep: number, timeScale: number): void {
    if (dtRaw <= 0) return;
    const ms = dtRaw * 1000;
    this.frameTimes.add(ms);
    if (ms > LATE_MS) this.lateFrames++;
    this.longestFrameMs = Math.max(this.longestFrameMs, ms);
    if (timeScale > 1) {
      this.compressedRealS += dtStep;
      this.compressedSimS += dtStep * timeScale;
      this.maxScale = Math.max(this.maxScale, timeScale);
    }
  }

  /** After each rendered frame: the milliseconds the game itself took on the main thread. */
  frameWork(ms: number): void {
    this.workTimes.add(ms);
  }

  telemetry(): FlightTelemetry {
    this.entries.finish();
    const world = this.core.world;
    const player = world.player;
    const enemies: EnemyEntryTelemetry[] = player
      ? world
          .allAircraft()
          .filter((a) => a.side !== player.side)
          .map((a) => enemyEntry(a, this.firstPass.get(a.id), player))
      : [];
    return {
      hitsTaken: this.hitsTaken,
      lossCause: this.loss.cause,
      combatTimeS: round1(player ? this.entries.get(String(player.id)).combat : 0),
      timeCompression: { realS: round1(this.compressedRealS), simS: round1(this.compressedSimS), maxScale: this.maxScale },
      fps: this.frameRate(),
      enemies,
      aim: this.aim.telemetry(),
      ...(this.stationTime ? { stationTimeS: Object.fromEntries(Object.entries(this.stationTime).map(([k, v]) => [k, round1(v)])) } : {}),
    };
  }

  dispose(): void {
    this.unsub();
  }

  private frameRate(): FlightTelemetry['fps'] {
    const { frameTimes, workTimes } = this;
    if (!frameTimes.count) return null;
    return {
      p50: round1(1000 / frameTimes.quantile(0.5)),
      p95: round1(1000 / frameTimes.quantile(0.95)),
      frames: frameTimes.count,
      late: this.lateFrames,
      longestMs: round1(this.longestFrameMs),
      ...(workTimes.count ? { workMs: { p50: round1(workTimes.quantile(0.5)), p95: round1(workTimes.quantile(0.95)) } } : {}),
    };
  }
}

/** Counts of times in milliseconds, so a long flight costs no more memory than a short one. */
class TimeHistogram {
  private readonly buckets = new Uint32Array(BUCKETS + 1);
  count = 0;

  add(ms: number): void {
    this.count++;
    this.buckets[Math.min(BUCKETS, Math.floor(ms / BUCKET_MS))]++;
  }

  /** The q-th quantile, as the midpoint of its bucket. */
  quantile(q: number): number {
    const want = q * this.count;
    let seen = 0;
    let i = 0;
    while (i < BUCKETS && (seen += this.buckets[i]) < want) i++;
    return (i + 0.5) * BUCKET_MS;
  }
}

function enemyEntry(a: AircraftEntity, p: PassRecord | undefined, player: AircraftEntity): EnemyEntryTelemetry {
  return {
    aircraftId: a.spec.id,
    flightId: a.flightId,
    callsign: a.callsign,
    ...(a.aceId ? { aceId: a.aceId } : {}),
    skill: a.skill,
    outcome: a.outcome ?? 'in-flight',
    firstPass: p
      ? {
          t: round1(p.time),
          atPlayer: p.target.id === player.id,
          heightAdvM: Math.round(p.heightAdvM),
          above: p.above,
          upSun: p.upSun,
          seen: p.seen,
        }
      : null,
  };
}

function phaseOf(c: AIController | undefined): string {
  return (c as { phase?: string } | undefined)?.phase ?? '?';
}

const round1 = (x: number) => Math.round(x * 10) / 10;
