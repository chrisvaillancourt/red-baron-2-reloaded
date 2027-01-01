/**
 * A flight's tape: what the picture needs, sampled SAMPLE_HZ times a second of flight time, in
 * typed arrays sized once when the flight starts (docs/game.md "Replay and photo mode").
 *
 * Four rings, each dropping its oldest records first:
 * - frames: per aircraft, pose, velocity, engine, controls, guns fired, each gunner's aim, damage,
 *   fire, crew, bombs aboard and outcome; per balloon and ground target, their state; where the
 *   frame's bombs in flight start in the bomb ring;
 * - events: the game events that set off effects and sounds (eventCodec.ts);
 * - tracers: each tracer round as it left the gun, and when it ended;
 * - bombs: the bombs in flight at each frame.
 *
 * The whole of an ordinary flight fits, and the last WINDOW_S of a longer one, in BUDGET_BYTES.
 * With many aircraft the frame ring is shortened to stay inside the budget.
 */
import type { WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, AircraftSpec, BalloonEntity, CrewStationId, GroundTargetEntity, MissionDefinition } from '../../core/types';
import { crewStations } from '../../data/crew';
import type { EventFields } from './eventCodec';

export const SAMPLE_HZ = 20;
/** Angle of attack and sideslip are kept in steps of this many radians, the load factor of G_STEP g. */
export const AIR_STEP = 0.001;
export const G_STEP = 0.01;
/** The longest stretch a tape keeps, s of flight time. */
export const WINDOW_S = 15 * 60;
export const BUDGET_BYTES = 30_000_000;
export const DAMAGE_ZONE_KEYS = [
  'engine',
  'fuelTank',
  'pilot',
  'gunner',
  'leftWing',
  'rightWing',
  'tail',
  'fuselage',
  'controls',
  'guns',
] as const;
const ZONE_COUNT = DAMAGE_ZONE_KEYS.length;

/** Bits of `FlightTape.flags`. */
export const FLAG = {
  onFire: 1,
  smoking: 2,
  fuelLeak: 4,
  engineDead: 8,
  pilotWounded: 16,
  pilotKilled: 32,
  structuralFailure: 64,
  destroyed: 128,
  onGround: 256,
  present: 512,
  stalled: 1024,
  blip: 2048,
} as const;

/** Who and what the tape is about: the flight's own entities, of which only the fixed fields are read. */
export interface TapeCast {
  readonly aircraft: readonly AircraftEntity[];
  readonly balloons: readonly BalloonEntity[];
  readonly groundTargets: readonly GroundTargetEntity[];
  readonly playerId: number | null;
  readonly mission: MissionDefinition;
  /** The flight's world, for the ground and the front (which don't change in flight). */
  readonly world: WorldQuery;
}

export interface TapeSizes {
  frames: number;
  events: number;
  tracers: number;
  bombs: number;
}

/**
 * A bomb is on every frame from its release to its burst. The bomb ring has room for each bomb the
 * flight carries to fall this long, so a raid keeps all of them (at most MAX_BOMB_BYTES).
 */
export const BOMB_FALL_S = 45;
const MAX_BOMB_BYTES = 8_000_000;

/** The rings of single records for a flight: events and tracers as they are, bombs by the load carried. */
export function ringsFor(cast: TapeCast): Omit<TapeSizes, 'frames'> {
  let carried = 0;
  for (const a of cast.aircraft) for (const n of a.bombs ?? []) carried += n;
  const bombs = Math.min(Math.floor(MAX_BOMB_BYTES / BOMB_BYTES), Math.max(DEFAULT_RINGS.bombs, carried * BOMB_FALL_S * SAMPLE_HZ));
  return { ...DEFAULT_RINGS, bombs };
}

/** Ring capacities for a budget: the rings of single records first, then as many frames as fit. */
export function planTape(cast: TapeCast, budget = BUDGET_BYTES, rings: Omit<TapeSizes, 'frames'> = ringsFor(cast)): TapeSizes {
  const fixed = rings.events * EVENT_BYTES + rings.tracers * TRACER_BYTES + rings.bombs * BOMB_BYTES;
  const perFrame = frameBytes(cast);
  const frames = Math.max(2, Math.min(Math.ceil(WINDOW_S * SAMPLE_HZ) + 1, Math.floor((budget - fixed) / perFrame)));
  return { ...rings, frames };
}

const DEFAULT_RINGS = { events: 98_304, tracers: 49_152, bombs: 16_384 };
const EVENT_BYTES = 8 + 1 + 4 + 4 + 1 + 1 + 4 + 12;
const TRACER_BYTES = 8 + 12 + 12 + 4 + 1 + 8;
const BOMB_BYTES = 12 + 12 + 1 + 4 + 4 + 1 + 4;

/** The crew stations whose aim the tape keeps: every one but the pilot's, in `crewStations` order. */
export function aimStations(spec: AircraftSpec): CrewStationId[] {
  return crewStations(spec)
    .filter((st) => st.id !== 'pilot')
    .map((st) => st.id);
}
function stationsOf(cast: TapeCast): number {
  return Math.max(0, ...cast.aircraft.map((a) => aimStations(a.spec).length));
}
function storesOf(cast: TapeCast): number {
  return Math.max(0, ...cast.aircraft.map((a) => a.spec.bombs?.length ?? 0));
}
/** Engines kept apart: a twin's or more (the combat system makes `damage.engines` only once it fights). */
export function engineSlots(a: AircraftEntity): number {
  const n = a.spec.performance.engineCount ?? 1;
  return n > 1 ? n : 0;
}
function enginesOf(cast: TapeCast): number {
  return Math.max(0, ...cast.aircraft.map(engineSlots));
}
function aircraftBytes(cast: TapeCast): number {
  // pos 12, quat 8, vel 6, spin 6, rpm 2, speed 2, fuel 1, controls 4, guns 2, zones, flags 2, outcome 1,
  // angle of attack, sideslip and g 6, and 3 for each gun station's aim.
  return 52 + 3 * stationsOf(cast) + ZONE_COUNT + storesOf(cast) + enginesOf(cast);
}
function frameBytes(cast: TapeCast): number {
  return 8 + 8 + 2 + cast.aircraft.length * aircraftBytes(cast) + cast.balloons.length * 14 + cast.groundTargets.length * 2;
}

export class FlightTape {
  readonly sizes: TapeSizes;
  readonly aircraftCount: number;
  readonly stores: number;
  /** Aims kept per aircraft (the most gun stations of any). */
  readonly stations: number;
  readonly engines: number;
  // Frames, indexed by slot = frame % sizes.frames.
  readonly time: Float64Array;
  readonly pos: Float32Array;
  readonly quat: Int16Array;
  readonly vel: Int16Array;
  /** Angular velocity, body frame (SPIN_STEP). */
  readonly spin: Int16Array;
  readonly rpm: Uint16Array;
  readonly speed: Uint16Array;
  readonly fuel: Uint8Array;
  readonly ctl: Int8Array;
  /** Angle of attack, sideslip (AIR_STEP rad) and load factor (G_STEP g): what the buffet sounds from. */
  readonly air: Int16Array;
  readonly guns: Uint16Array;
  /** Per gun station (aimStations order), its aim in world axes; all 0 while it is idle. */
  readonly aim: Int8Array;
  readonly zones: Uint8Array;
  readonly flags: Uint16Array;
  readonly outcome: Uint8Array;
  readonly bombsAboard: Uint8Array;
  readonly engineDamage: Uint8Array;
  readonly balloonPos: Float32Array;
  /** Per balloon: health ×255, flags (1 burning, 2 destroyed, 4 observer bailed). */
  readonly balloonState: Uint8Array;
  /** Per ground target: health ×255, destroyed. */
  readonly groundState: Uint8Array;
  /** Absolute index in the bomb ring of the frame's first bomb, and how many. */
  readonly bombFrom: Float64Array;
  readonly bombCountAt: Uint16Array;
  // Events.
  readonly evTime: Float64Array;
  readonly evType: Uint8Array;
  readonly evA: Int32Array;
  readonly evB: Int32Array;
  readonly evC: Uint8Array;
  readonly evD: Uint8Array;
  readonly evN: Float32Array;
  readonly evPos: Float32Array;
  // Tracers.
  readonly trTime: Float64Array;
  readonly trPos: Float32Array;
  readonly trVel: Float32Array;
  readonly trAge: Float32Array;
  readonly trSide: Uint8Array;
  readonly trEnd: Float64Array;
  // Bombs.
  readonly bPos: Float32Array;
  readonly bVel: Float32Array;
  readonly bStore: Uint8Array;
  readonly bMass: Float32Array;
  readonly bShooter: Int32Array;
  readonly bSide: Uint8Array;
  readonly bAge: Float32Array;
  /** Records written so far, oldest dropped or not. */
  frameCount = 0;
  eventCount = 0;
  tracerCount = 0;
  bombCount = 0;

  constructor(
    readonly cast: TapeCast,
    sizes: TapeSizes = planTape(cast),
  ) {
    this.sizes = sizes;
    const n = sizes.frames;
    const a = (this.aircraftCount = cast.aircraft.length);
    this.stores = storesOf(cast);
    this.stations = stationsOf(cast);
    this.engines = enginesOf(cast);
    this.time = new Float64Array(n);
    this.pos = new Float32Array(n * a * 3);
    this.quat = new Int16Array(n * a * 4);
    this.vel = new Int16Array(n * a * 3);
    this.spin = new Int16Array(n * a * 3);
    this.rpm = new Uint16Array(n * a);
    this.speed = new Uint16Array(n * a);
    this.fuel = new Uint8Array(n * a);
    this.ctl = new Int8Array(n * a * 4);
    this.air = new Int16Array(n * a * 3);
    this.guns = new Uint16Array(n * a);
    this.aim = new Int8Array(n * a * this.stations * 3);
    this.zones = new Uint8Array(n * a * ZONE_COUNT);
    this.flags = new Uint16Array(n * a);
    this.outcome = new Uint8Array(n * a);
    this.bombsAboard = new Uint8Array(n * a * this.stores);
    this.engineDamage = new Uint8Array(n * a * this.engines);
    this.balloonPos = new Float32Array(n * cast.balloons.length * 3);
    this.balloonState = new Uint8Array(n * cast.balloons.length * 2);
    this.groundState = new Uint8Array(n * cast.groundTargets.length * 2);
    this.bombFrom = new Float64Array(n);
    this.bombCountAt = new Uint16Array(n);
    const e = sizes.events;
    this.evTime = new Float64Array(e);
    this.evType = new Uint8Array(e);
    this.evA = new Int32Array(e);
    this.evB = new Int32Array(e);
    this.evC = new Uint8Array(e);
    this.evD = new Uint8Array(e);
    this.evN = new Float32Array(e);
    this.evPos = new Float32Array(e * 3);
    const t = sizes.tracers;
    this.trTime = new Float64Array(t);
    this.trPos = new Float32Array(t * 3);
    this.trVel = new Float32Array(t * 3);
    this.trAge = new Float32Array(t);
    this.trSide = new Uint8Array(t);
    this.trEnd = new Float64Array(t);
    const b = sizes.bombs;
    this.bPos = new Float32Array(b * 3);
    this.bVel = new Float32Array(b * 3);
    this.bStore = new Uint8Array(b);
    this.bMass = new Float32Array(b);
    this.bShooter = new Int32Array(b);
    this.bSide = new Uint8Array(b);
    this.bAge = new Float32Array(b);
  }

  /** Bytes held by every ring. */
  get byteLength(): number {
    let total = 0;
    for (const v of Object.values(this)) if (ArrayBuffer.isView(v)) total += v.byteLength;
    return total;
  }

  /** The oldest frame still kept (absolute index). */
  get firstFrame(): number {
    return Math.max(0, this.frameCount - this.sizes.frames);
  }
  get firstEvent(): number {
    return Math.max(0, this.eventCount - this.sizes.events);
  }
  get firstTracer(): number {
    return Math.max(0, this.tracerCount - this.sizes.tracers);
  }
  get firstBomb(): number {
    return Math.max(0, this.bombCount - this.sizes.bombs);
  }

  frameSlot(frame: number): number {
    return frame % this.sizes.frames;
  }
  frameTime(frame: number): number {
    return this.time[frame % this.sizes.frames];
  }

  /**
   * The earliest time the replay can show in full: the oldest frame, or later when the event,
   * tracer or bomb ring has already dropped records from after it.
   */
  get startTime(): number {
    if (this.frameCount === 0) return 0;
    let t = this.frameTime(this.firstFrame);
    if (this.eventCount > this.sizes.events) t = Math.max(t, this.evTime[this.firstEvent % this.sizes.events]);
    if (this.tracerCount > this.sizes.tracers) t = Math.max(t, this.trTime[this.firstTracer % this.sizes.tracers]);
    if (this.bombCount > this.sizes.bombs) t = Math.max(t, this.frameTime(this.firstWholeBombFrame()));
    return t;
  }

  /** The first kept frame whose bombs in flight are all still in the bomb ring. */
  private firstWholeBombFrame(): number {
    const first = this.firstBomb;
    let lo = this.firstFrame;
    let hi = this.frameCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.bombFrom[this.frameSlot(mid)] >= first) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
  get endTime(): number {
    return this.frameCount === 0 ? 0 : this.frameTime(this.frameCount - 1);
  }

  /** The last kept frame at or before `t` (clamped to the kept frames). */
  frameAt(t: number): number {
    let lo = this.firstFrame;
    let hi = this.frameCount - 1;
    if (hi < lo || t <= this.frameTime(lo)) return lo;
    if (t >= this.frameTime(hi)) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.frameTime(mid) <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** The first kept event after `t` (absolute index; eventCount when there is none). */
  eventAfter(t: number): number {
    let lo = this.firstEvent;
    let hi = this.eventCount;
    const n = this.sizes.events;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.evTime[mid % n] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Write one event record; the oldest goes when the ring is full. */
  pushEvent(time: number, f: EventFields): void {
    const i = this.eventCount++ % this.sizes.events;
    this.evTime[i] = time;
    this.evType[i] = f.type;
    this.evA[i] = f.a;
    this.evB[i] = f.b;
    this.evC[i] = f.c;
    this.evD[i] = f.d;
    this.evN[i] = f.n;
    this.evPos[i * 3] = f.x;
    this.evPos[i * 3 + 1] = f.y;
    this.evPos[i * 3 + 2] = f.z;
  }

  /** Read event `index` (absolute) into `out`. */
  readEvent(index: number, out: EventFields): number {
    const i = index % this.sizes.events;
    out.type = this.evType[i];
    out.a = this.evA[i];
    out.b = this.evB[i];
    out.c = this.evC[i];
    out.d = this.evD[i];
    out.n = this.evN[i];
    out.x = this.evPos[i * 3];
    out.y = this.evPos[i * 3 + 1];
    out.z = this.evPos[i * 3 + 2];
    return this.evTime[i];
  }
}
