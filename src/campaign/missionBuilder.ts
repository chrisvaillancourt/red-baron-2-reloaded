/**
 * The mission being generated: the context planners draw from and add to, and the helpers
 * that put flights, balloons, ground targets and objectives in it. Career (missionGen.ts)
 * and quick missions (quickMission.ts) share it.
 *
 * Objective targetId conventions (documented in docs/campaign.md):
 *   destroy-aircraft / protect-flight -> MissionFlight ids
 *   destroy-balloons / protect-balloons -> MissionBalloon ids
 *   destroy-ground -> MissionGroundTarget ids
 *   reach-waypoint -> "<flightId>:<waypointIndex>"
 *   patrol-area -> ["<flightId>:<wpA>", "<flightId>:<wpB>"], count = seconds on station
 */
import type { CareerDifficulty, SquadronInfo } from '../core/campaignTypes';
import type {
  AircraftId,
  FlightRole,
  GroundTargetType,
  MissionBalloon,
  MissionFlight,
  MissionFlightMember,
  MissionGroundTarget,
  MissionObjective,
  Nation,
  Side,
  Waypoint,
} from '../core/types';
import type { Ace } from '../data/aces';
import { aerodromesActiveOn, type AerodromeWorld } from '../data/aerodromes';
import { AIRCRAFT } from '../data/aircraft';
import { eventOn, type HistoricalEvent } from '../data/history';
import { imperialNation } from '../data/nations';
import { sideOfFrontAt } from '../world/frontline';
import { clampToSector, dist, heading, pointOnSide, type FrontPoint, type XZ } from './placement';
import { Rng } from './rng';

export interface GenCtx {
  rng: Rng;
  date: string;
  side: Side;
  enemySide: Side;
  nation: Nation;
  difficulty: CareerDifficulty;
  event?: HistoricalEvent;
  imperial: boolean;
  /** Aces no longer available (killed/captured in this career). */
  unavailableAces: Set<string>;
  flights: MissionFlight[];
  balloons: MissionBalloon[];
  groundTargets: MissionGroundTarget[];
  objectives: MissionObjective[];
  counters: { flight: number; balloon: number; ground: number; objective: number };
  /** Player flight size (player + wingmen), rolled before planning so enemy numbers can scale to it. */
  playerFlightSize: number;
  /** Player's aircraft type, for arrival-time planning. */
  playerAircraft?: AircraftId;
  /** Enemy units and aces the briefing may mention. */
  intel: { squadrons: SquadronInfo[]; aces: Ace[] };
}

export function newCtx(seed: number, date: string, side: Side, nation: Nation, difficulty: CareerDifficulty, unavailableAces: Iterable<string> = []): GenCtx {
  return {
    rng: new Rng(seed),
    date,
    side,
    enemySide: side === 'allied' ? 'central' : 'allied',
    nation,
    difficulty,
    event: eventOn(date),
    imperial: imperialNation(nation),
    unavailableAces: new Set(unavailableAces),
    flights: [],
    balloons: [],
    groundTargets: [],
    objectives: [],
    counters: { flight: 0, balloon: 0, ground: 0, objective: 0 },
    playerFlightSize: 1,
    intel: { squadrons: [], aces: [] },
  };
}

export function cruiseSpeed(id: AircraftId): number {
  return (AIRCRAFT[id].performance.maxSpeedKmh / 3.6) * 0.8;
}

function nextId(ctx: GenCtx, kind: 'flight' | 'balloon' | 'ground' | 'objective', prefix: string): string {
  ctx.counters[kind] += 1;
  return `${prefix}-${ctx.counters[kind]}`;
}

export function wp(p: XZ, altitude: number, action: Waypoint['action'], extra: Partial<Waypoint> = {}): Waypoint {
  return { x: Math.round(p.x), z: Math.round(p.z), altitude: Math.round(altitude), action, ...extra };
}

export function markingFor(nation: Nation, i: number): string {
  return nation === 'britain' || nation === 'usa' ? String.fromCharCode(65 + (i % 26)) : String(i + 1);
}

export interface FlightSpec {
  role: FlightRole;
  side: Side;
  nation: Nation;
  aircraftId: AircraftId;
  squadronId?: string;
  members: MissionFlightMember[];
  start: XZ;
  altitude: number;
  waypoints: Waypoint[];
  task: MissionFlight['task'];
  spawnDelay?: number;
  escortFlightId?: string;
  startOnGround?: boolean;
  startHeading?: number;
  idPrefix: string;
}

export function addFlight(ctx: GenCtx, f: FlightSpec): MissionFlight {
  const first = f.waypoints[0] ?? f.start;
  const flight: MissionFlight = {
    id: nextId(ctx, 'flight', f.idPrefix),
    role: f.role,
    side: f.side,
    nation: f.nation,
    aircraftId: f.aircraftId,
    squadronId: f.squadronId,
    members: f.members,
    start: {
      x: Math.round(f.start.x),
      z: Math.round(f.start.z),
      altitude: Math.round(f.altitude),
      heading: f.startHeading ?? heading(f.start, first),
      airspeed: f.startOnGround ? 0 : Math.round(cruiseSpeed(f.aircraftId)),
    },
    startOnGround: f.startOnGround || undefined,
    waypoints: f.waypoints,
    spawnDelay: f.spawnDelay,
    task: f.task,
    escortFlightId: f.escortFlightId,
  };
  if (flight.spawnDelay === undefined) delete flight.spawnDelay;
  if (flight.escortFlightId === undefined) delete flight.escortFlightId;
  if (flight.squadronId === undefined) delete flight.squadronId;
  if (flight.startOnGround === undefined) delete flight.startOnGround;
  ctx.flights.push(flight);
  return flight;
}

export function addBalloon(ctx: GenCtx, side: Side, p: XZ): MissionBalloon {
  const b: MissionBalloon = { id: nextId(ctx, 'balloon', 'balloon'), side, x: Math.round(p.x), z: Math.round(p.z), altitude: Math.round(ctx.rng.range(800, 1200)) };
  ctx.balloons.push(b);
  return b;
}

export function addGround(ctx: GenCtx, type: GroundTargetType, side: Side, p: XZ, headingRad?: number): MissionGroundTarget {
  const g: MissionGroundTarget = {
    id: nextId(ctx, 'ground', 'gt'),
    type,
    side,
    x: Math.round(p.x),
    z: Math.round(p.z),
    heading: Math.round((headingRad ?? ctx.rng.range(0, Math.PI * 2)) * 1000) / 1000,
  };
  ctx.groundTargets.push(g);
  return g;
}

/** A set of ground targets for bombers to aim at: [type, metres along the run, metres to its right, lies across the run]. */
export interface BombTargetSet {
  name: string;
  what: string;
  targets: readonly (readonly [GroundTargetType, number, number, boolean])[];
}

/**
 * Target sets for a raid, laid out on the run line. The rows are 45-50 m apart, the
 * formation's spacing, so each bomber of a vic that releases on its leader passes over a
 * target (src/ai bomb run, docs/ai.md "Bombers").
 */
export const BOMB_TARGET_SETS: readonly BombTargetSet[] = [
  { name: 'supply depot', what: 'dumps and lorries', targets: [['supply-dump', 0, 0, false], ['supply-dump', 0, 45, false], ['supply-dump', 0, -45, false], ['truck', 45, 20, false], ['truck', 50, -25, false]] },
  { name: 'hangars', what: 'hangars', targets: [['hangar', 0, 0, false], ['hangar', 0, 50, false], ['hangar', 0, -50, false], ['tent-hangar', -60, 25, false]] },
  { name: 'railhead', what: 'train and dumps', targets: [['train', 0, 0, true], ['supply-dump', 30, 55, false], ['supply-dump', 30, -55, false]] },
  { name: 'artillery park', what: 'guns and their dump', targets: [['artillery', 0, -45, false], ['artillery', 0, -15, false], ['artillery', 0, 15, false], ['artillery', 0, 45, false], ['supply-dump', -50, 0, false]] },
];

/** Lay out `set` round `c` for a run along `dir` (unit), on `side`'s ground; returns the targets' ids. No random draws. */
export function addBombTargets(ctx: GenCtx, set: BombTargetSet, c: XZ, dir: XZ, side: Side, fp: FrontPoint): string[] {
  const right = { x: -dir.z, z: dir.x };
  const runHeading = heading({ x: 0, z: 0 }, dir);
  return set.targets.map(([type, along, lat, across]) => {
    const p = { x: c.x + dir.x * along + right.x * lat, z: c.z + dir.z * along + right.z * lat };
    return addGround(ctx, type, side, ensureSide(ctx, p, side, fp), across ? runHeading + Math.PI / 2 : runHeading).id;
  });
}

export function addObjective(ctx: GenCtx, o: Omit<MissionObjective, 'id'>): MissionObjective {
  const obj = { id: nextId(ctx, 'objective', 'obj'), ...o };
  ctx.objectives.push(obj);
  return obj;
}

/** Nudge p until it lies on `side` (small jitters can cross a bending line). */
export function ensureSide(ctx: GenCtx, p: XZ, side: Side, fp: FrontPoint): XZ {
  if (sideOfFrontAt(p.x, p.z, ctx.date) === side) return p;
  return pointOnSide(fp, side, Math.max(2000, dist(p, fp)), ctx.date);
}

export function jitter(ctx: GenCtx, p: XZ, r: number): XZ {
  return clampToSector({ x: p.x + ctx.rng.range(-r, r), z: p.z + ctx.rng.range(-r, r) });
}

/** Nearest active aerodrome of `side`, lying on that side of the lines. */
export function nearestAerodrome(ctx: GenCtx, side: Side, p: XZ, exclude?: string): AerodromeWorld | undefined {
  return aerodromesActiveOn(ctx.date)
    .filter((a) => a.side === side && a.id !== exclude && sideOfFrontAt(a.x, a.z, ctx.date) === side)
    .sort((a, b) => dist(a, p) - dist(b, p))[0];
}

/**
 * Spawn delay (s) for a flight starting at `from` so it reaches `meet` about when the player does
 * after flying `playerPath` then `meet` (+`extra` seconds), give or take `jitter`. Keeps the first
 * contact within a few minutes of the start, as in RB2, instead of leaving the player alone for ten.
 */
export function meetDelay(ctx: GenCtx, playerPath: readonly XZ[], meet: XZ, from: XZ, extra = 0, jitter: readonly [number, number] = [-45, 15]): number {
  const v = ctx.playerAircraft ? cruiseSpeed(ctx.playerAircraft) : 45;
  const pts = [...playerPath, meet];
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += dist(pts[i - 1], pts[i]);
  const t = d / v + extra - dist(from, meet) / v + ctx.rng.range(jitter[0], jitter[1]);
  return Math.round(Math.max(0, Math.min(900, t)));
}
