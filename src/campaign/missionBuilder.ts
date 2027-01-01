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
import { aceNamesOn, type Ace } from '../data/aces';
import { aerodromesActiveOn, type AerodromeWorld } from '../data/aerodromes';
import { AIRCRAFT } from '../data/aircraft';
import { eventOn, type HistoricalEvent } from '../data/history';
import { composeLivery, type LiveryLayers } from '../data/liveries';
import { imperialNation } from '../data/nations';
import { sideOfFrontAt } from '../world/frontline';
import { terrainHeightAt } from '../world/terrain';
import { clampToSector, dist, heading, pointOnSide, type FrontPoint, type XZ } from './placement';
import { Rng } from './rng';

/** Fixed, so objectives and escorts can refer to the player's flight before it is built. */
export const PLAYER_FLIGHT_ID = 'player-1';

/** Flights the AI flies whole; the player's own is built by `playerFlight`. */
export type AiRole = Exclude<FlightRole, 'player-flight'>;

export interface GenCtx {
  rng: Rng;
  date: string;
  /** The player's side and nation. */
  side: Side;
  enemySide: Side;
  nation: Nation;
  /** The player's aircraft type, for altitudes and arrival times. */
  playerAircraft: AircraftId;
  difficulty: CareerDifficulty;
  event?: HistoricalEvent;
  imperial: boolean;
  /** Aces no longer available (killed/captured in this career). */
  unavailableAces: Set<string>;
  /** Every flight but the player's. */
  flights: MissionFlight[];
  balloons: MissionBalloon[];
  groundTargets: MissionGroundTarget[];
  objectives: MissionObjective[];
  /** Player flight size (player + wingmen), rolled before planning so enemy numbers can scale to it. */
  playerFlightSize: number;
  /** The first enemy unit and ace placed, which the briefing may mention. */
  intel: { squadron?: SquadronInfo; ace?: Ace };
}

export function newCtx(
  seed: number,
  o: {
    date: string;
    side: Side;
    nation: Nation;
    playerAircraft: AircraftId;
    difficulty: CareerDifficulty;
    unavailableAces?: Iterable<string>;
  },
): GenCtx {
  return {
    rng: new Rng(seed),
    date: o.date,
    side: o.side,
    enemySide: o.side === 'allied' ? 'central' : 'allied',
    nation: o.nation,
    playerAircraft: o.playerAircraft,
    difficulty: o.difficulty,
    event: eventOn(o.date),
    imperial: imperialNation(o.nation),
    unavailableAces: new Set(o.unavailableAces),
    flights: [],
    balloons: [],
    groundTargets: [],
    objectives: [],
    playerFlightSize: 1,
    intel: {},
  };
}

export function sideOfRole(ctx: GenCtx, role: FlightRole): Side {
  return role === 'enemy' ? ctx.enemySide : ctx.side;
}

export function cruiseSpeed(id: AircraftId): number {
  return (AIRCRAFT[id].performance.maxSpeedKmh / 3.6) * 0.8;
}

export function wp(p: XZ, altitude: number, action: Waypoint['action'], extra: Partial<Waypoint> = {}): Waypoint {
  return { x: Math.round(p.x), z: Math.round(p.z), altitude: Math.round(altitude), action, ...extra };
}

/** The waypoint that ends a route at an aerodrome, 300 m above the field. */
export function landAt(a: AerodromeWorld): Waypoint {
  return wp(a, terrainHeightAt(a.x, a.z) + 300, 'land', { label: a.name });
}

export function markingFor(nation: Nation, i: number): string {
  return nation === 'britain' || nation === 'usa' ? String.fromCharCode(65 + (i % 26)) : String(i + 1);
}

/** A historical ace flying one of a flight's aircraft in his own colours. */
export function aceMember(ace: Ace, l: Omit<LiveryLayers, 'aceId'>): MissionFlightMember {
  return { pilotName: aceNamesOn(ace, l.date).short, aceId: ace.id, skill: 'ace', livery: composeLivery({ ...l, aceId: ace.id }) };
}

/** Where a flight starts, where it goes and what for. */
export interface FlightRoute {
  start: XZ;
  altitude: number;
  /** Radians; absent points the flight at its first waypoint. */
  startHeading?: number;
  waypoints: Waypoint[];
  task: MissionFlight['task'];
  spawnDelay?: number;
  /** For escorts: the flight to protect. */
  escortFlightId?: string;
}

/** What a planner decides for the player's flight; the rest of the mission is already on the context. */
export interface MissionPlan extends FlightRoute {
  title: string;
  /** The briefing's orders. */
  orders: string;
}

export interface FlightSpec extends FlightRoute {
  role: FlightRole;
  nation: Nation;
  aircraftId: AircraftId;
  squadronId?: string;
  members: MissionFlightMember[];
  startOnGround?: boolean;
}

function flightFrom(ctx: GenCtx, id: string, f: FlightSpec): MissionFlight {
  const flight: MissionFlight = {
    id,
    role: f.role,
    side: sideOfRole(ctx, f.role),
    nation: f.nation,
    aircraftId: f.aircraftId,
    members: f.members,
    start: {
      x: Math.round(f.start.x),
      z: Math.round(f.start.z),
      altitude: Math.round(f.altitude),
      heading: f.startHeading ?? heading(f.start, f.waypoints[0] ?? f.start),
      airspeed: f.startOnGround ? 0 : Math.round(cruiseSpeed(f.aircraftId)),
    },
    waypoints: f.waypoints,
    task: f.task,
  };
  if (f.squadronId !== undefined) flight.squadronId = f.squadronId;
  if (f.startOnGround) flight.startOnGround = true;
  if (f.spawnDelay !== undefined) flight.spawnDelay = f.spawnDelay;
  if (f.escortFlightId !== undefined) flight.escortFlightId = f.escortFlightId;
  return flight;
}

/** The player's flight. It leads the mission's flight list, so it isn't added to `ctx.flights`. */
export function playerFlight(ctx: GenCtx, f: Omit<FlightSpec, 'role' | 'nation' | 'aircraftId'>): MissionFlight {
  return flightFrom(ctx, PLAYER_FLIGHT_ID, { ...f, role: 'player-flight', nation: ctx.nation, aircraftId: ctx.playerAircraft });
}

export function addFlight(ctx: GenCtx, f: FlightSpec & { role: AiRole }): MissionFlight {
  const flight = flightFrom(ctx, `${f.role}-${ctx.flights.length + 1}`, f);
  ctx.flights.push(flight);
  return flight;
}

export function addBalloon(ctx: GenCtx, side: Side, p: XZ): MissionBalloon {
  const b: MissionBalloon = {
    id: `balloon-${ctx.balloons.length + 1}`,
    side,
    x: Math.round(p.x),
    z: Math.round(p.z),
    altitude: Math.round(ctx.rng.range(800, 1200)),
  };
  ctx.balloons.push(b);
  return b;
}

export function addGround(ctx: GenCtx, type: GroundTargetType, side: Side, p: XZ, headingRad?: number): MissionGroundTarget {
  const g: MissionGroundTarget = {
    id: `gt-${ctx.groundTargets.length + 1}`,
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
  {
    name: 'supply depot',
    what: 'dumps and lorries',
    targets: [
      ['supply-dump', 0, 0, false],
      ['supply-dump', 0, 45, false],
      ['supply-dump', 0, -45, false],
      ['truck', 45, 20, false],
      ['truck', 50, -25, false],
    ],
  },
  {
    name: 'hangars',
    what: 'hangars',
    targets: [
      ['hangar', 0, 0, false],
      ['hangar', 0, 50, false],
      ['hangar', 0, -50, false],
      ['tent-hangar', -60, 25, false],
    ],
  },
  {
    name: 'railhead',
    what: 'train and dumps',
    targets: [
      ['train', 0, 0, true],
      ['supply-dump', 30, 55, false],
      ['supply-dump', 30, -55, false],
    ],
  },
  {
    name: 'artillery park',
    what: 'guns and their dump',
    targets: [
      ['artillery', 0, -45, false],
      ['artillery', 0, -15, false],
      ['artillery', 0, 15, false],
      ['artillery', 0, 45, false],
      ['supply-dump', -50, 0, false],
    ],
  },
];

/** How far a bomb target set may slide off its point, in metres: [along the run, to its right], nearest first. */
const TARGET_SET_SLIDES: readonly (readonly [number, number])[] = [
  [0, 0],
  ...[60, 120, 180].flatMap(
    (d) =>
      [
        [d, 0],
        [0, d],
        [0, -d],
        [-d, 0],
      ] as const,
  ),
];

/**
 * Lay out `set` round `c` for a run along `dir` (unit), on `side`'s ground; returns the targets' ids. Where the
 * bending line cuts through the set, all of it slides a little, so the targets stay together. No random draws.
 */
export function addBombTargets(ctx: GenCtx, set: BombTargetSet, c: XZ, dir: XZ, side: Side, fp: FrontPoint): string[] {
  const right = { x: -dir.z, z: dir.x };
  const runHeading = heading({ x: 0, z: 0 }, dir);
  const at = (along: number, lat: number): XZ => ({ x: c.x + dir.x * along + right.x * lat, z: c.z + dir.z * along + right.z * lat });
  const onSide = ([da, dl]: readonly [number, number]) =>
    set.targets.every(([, along, lat]) => {
      const p = at(along + da, lat + dl);
      return sideOfFrontAt(p.x, p.z, ctx.date) === side;
    });
  const [da, dl] = TARGET_SET_SLIDES.find(onSide) ?? [0, 0];
  return set.targets.map(
    ([type, along, lat, across]) =>
      addGround(ctx, type, side, ensureSide(ctx, at(along + da, lat + dl), side, fp), across ? runHeading + Math.PI / 2 : runHeading).id,
  );
}

export function addObjective(ctx: GenCtx, o: Omit<MissionObjective, 'id'>): MissionObjective {
  const obj = { id: `obj-${ctx.objectives.length + 1}`, ...o };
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
export function meetDelay(
  ctx: GenCtx,
  playerPath: readonly XZ[],
  meet: XZ,
  from: XZ,
  extra = 0,
  jitter: readonly [number, number] = [-45, 15],
): number {
  const v = cruiseSpeed(ctx.playerAircraft);
  const pts = [...playerPath, meet];
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += dist(pts[i - 1], pts[i]);
  const t = d / v + extra - dist(from, meet) / v + ctx.rng.range(jitter[0], jitter[1]);
  return Math.round(Math.max(0, Math.min(900, t)));
}
