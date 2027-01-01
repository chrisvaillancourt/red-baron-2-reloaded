/**
 * The game events a replay needs, packed into fixed-size records: the ones that set off effects
 * and sounds. Radio, objectives and the mission's end are left out: the replay shows the flight,
 * not the HUD. A bomb burst keeps its place and size but not the targets it reached, which the
 * recorded ground-target state already shows.
 */
import { Vector3 } from 'three';
import type { AircraftOutcome, DamageZone, GameEvent, GunType } from '../../core/types';

/** The event types the tape keeps. */
export const RECORDED_EVENT_TYPES = [
  'gun-fired',
  'bullet-hit',
  'bullet-impact-ground',
  'gun-jammed',
  'gun-cleared',
  'drum-change',
  'out-of-ammo',
  'engine-damaged',
  'engine-dead',
  'fire-started',
  'pilot-hit',
  'structural-failure',
  'aircraft-destroyed',
  'aircraft-landed',
  'balloon-destroyed',
  'ground-destroyed',
  'explosion',
  'bomb-released',
  'bomb-exploded',
  'flak-burst',
  'collision',
] as const satisfies readonly GameEvent['type'][];
const TYPES = RECORDED_EVENT_TYPES;

export type RecordedEventType = (typeof TYPES)[number];
export type RecordedEvent = Extract<GameEvent, { type: RecordedEventType }>;

const GUNS: readonly GunType[] = ['spandau', 'parabellum', 'vickers', 'lewis', 'hotchkiss'];
const ZONES: readonly (DamageZone | 'balloon' | 'ground')[] = [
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
  'balloon',
  'ground',
];
export const OUTCOMES: readonly AircraftOutcome[] = [
  'shot-down',
  'crashed',
  'collided',
  'landed-friendly',
  'landed-enemy',
  'ditched',
  'pilot-killed',
  'disengaged',
];
const PARTS = ['leftWing', 'rightWing', 'tail'] as const;

const CODE = new Map<string, number>(TYPES.map((t, i) => [t, i]));

/** One event's fields, as numbers. `a`/`b`: entity ids (-1 for none); `c`/`d`: small codes; `n`: a size. */
export interface EventFields {
  type: number;
  a: number;
  b: number;
  c: number;
  d: number;
  n: number;
  x: number;
  y: number;
  z: number;
}

const idx = <T>(list: readonly T[], v: T | undefined): number => (v === undefined ? 0 : list.indexOf(v) + 1);
const at = <T>(list: readonly T[], code: number): T => list[Math.max(0, code - 1)];

/** Is this an event the replay keeps? */
export function recordedEventType(e: GameEvent): e is RecordedEvent {
  return CODE.has(e.type);
}

/** Fill `out` from a recorded event. No allocation. */
export function encodeEvent(e: RecordedEvent, out: EventFields): void {
  out.type = CODE.get(e.type)!;
  out.a = out.b = -1;
  out.c = out.d = out.n = 0;
  const p = 'position' in e ? e.position : null;
  out.x = p?.x ?? 0;
  out.y = p?.y ?? 0;
  out.z = p?.z ?? 0;
  switch (e.type) {
    case 'gun-fired':
      out.a = e.shooterId;
      out.c = idx(GUNS, e.gun);
      out.d = e.mountIndex === undefined ? 0 : e.mountIndex + 1;
      break;
    case 'bullet-hit':
      out.a = e.targetId;
      out.b = e.shooterId;
      out.c = idx(ZONES, e.zone);
      out.d = e.mountIndex === undefined ? 0 : e.mountIndex + 1;
      break;
    case 'gun-jammed':
    case 'gun-cleared':
    case 'drum-change':
    case 'out-of-ammo':
      out.a = e.aircraftId;
      out.d = e.mountIndex + 1;
      break;
    case 'engine-damaged':
    case 'engine-dead':
    case 'fire-started':
      out.a = e.aircraftId;
      break;
    case 'pilot-hit':
      out.a = e.aircraftId;
      out.c = e.killed ? 1 : 0;
      break;
    case 'structural-failure':
      out.a = e.aircraftId;
      out.c = idx(PARTS, e.part);
      break;
    case 'aircraft-destroyed':
      out.a = e.victimId;
      out.b = e.killerId ?? -1;
      out.c = idx(OUTCOMES, e.outcome);
      break;
    case 'aircraft-landed':
      out.a = e.aircraftId;
      out.c = e.friendlyTerritory ? 1 : 0;
      break;
    case 'balloon-destroyed':
      out.a = e.balloonId;
      out.b = e.killerId ?? -1;
      break;
    case 'ground-destroyed':
      out.a = e.targetId;
      out.b = e.killerId ?? -1;
      break;
    case 'explosion':
      out.n = e.size;
      break;
    case 'bomb-released':
      out.a = e.aircraftId;
      out.c = e.storeIndex + 1;
      break;
    case 'bomb-exploded':
      out.a = e.shooterId;
      out.n = e.explosiveKg;
      break;
    case 'collision':
      out.a = e.aId;
      out.b = e.bId;
      break;
    default:
      break;
  }
}

const orNull = (id: number): number | null => (id < 0 ? null : id);

/** The event a record holds (a new object: playback only). */
export function decodeEvent(f: EventFields): RecordedEvent {
  const type = TYPES[f.type];
  const position = new Vector3(f.x, f.y, f.z);
  const mountIndex = f.d > 0 ? f.d - 1 : undefined;
  switch (type) {
    case 'gun-fired':
      return { type, shooterId: f.a, gun: at(GUNS, f.c), position, mountIndex };
    case 'bullet-hit':
      return { type, targetId: f.a, shooterId: f.b, position, zone: at(ZONES, f.c), mountIndex };
    case 'bullet-impact-ground':
    case 'flak-burst':
      return { type, position };
    case 'gun-jammed':
    case 'gun-cleared':
    case 'drum-change':
    case 'out-of-ammo':
      return { type, aircraftId: f.a, mountIndex: mountIndex ?? 0 };
    case 'engine-damaged':
    case 'engine-dead':
    case 'fire-started':
      return { type, aircraftId: f.a };
    case 'pilot-hit':
      return { type, aircraftId: f.a, killed: f.c === 1 };
    case 'structural-failure':
      return { type, aircraftId: f.a, part: at(PARTS, f.c) };
    case 'aircraft-destroyed':
      return { type, victimId: f.a, killerId: orNull(f.b), outcome: at(OUTCOMES, f.c), position };
    case 'aircraft-landed':
      return { type, aircraftId: f.a, friendlyTerritory: f.c === 1 };
    case 'balloon-destroyed':
      return { type, balloonId: f.a, killerId: orNull(f.b), position };
    case 'ground-destroyed':
      return { type, targetId: f.a, killerId: orNull(f.b), position };
    case 'explosion':
      return { type, position, size: f.n };
    case 'bomb-released':
      return { type, aircraftId: f.a, storeIndex: Math.max(0, f.c - 1), position };
    case 'bomb-exploded':
      return { type, shooterId: f.a, position, explosiveKg: f.n, damagedTargetIds: [] };
    case 'collision':
      return { type, aId: f.a, bId: f.b, position };
  }
}

/** The type code of a recorded event type, for callers that scan records without decoding them. */
export function eventCode(type: RecordedEventType): number {
  return CODE.get(type)!;
}
