/**
 * Mission objectives: one rule per kind, holding the targets it is about and whatever it has
 * to remember. The mission director asks each undecided one every step (docs/campaign.md).
 */
import type { Vector3 } from 'three';
import type { AircraftEntity, BalloonEntity, GroundTargetEntity, MissionObjective, ObjectiveKind, PilotFate } from '../core/types';
import { isLost } from './outcomes';
import type { SessionWorld } from './world';

/** Horizontal distance (m) from the patrol line that still counts as "on station". */
const PATROL_STATION_RADIUS_M = 3000;
/** How close (m) counts as having reached a waypoint. */
const WAYPOINT_RADIUS_M = 1500;
/** An enemy target further than this from the player, over its own lines, has escaped. */
const ESCAPE_RANGE_M = 15000;

export interface ObjectiveRule {
  /** Its outcome depends on other aircraft or balloons, so once it is decided the flight goes home. */
  readonly recalls?: boolean;
  /** Note what happened in the last `dt` seconds. Called before the questions below, while undecided. */
  watch?(dt: number): void;
  /** It can no longer be achieved. */
  failed?(): boolean;
  /** Achieved already, in flight. Absent: only the end of the mission can tell. */
  achieved?(): boolean;
  /** Achieved if the mission ends now, with this fate for the player. */
  achievedAtEnd(playerFate: PilotFate | undefined): boolean;
  /** Seconds on station so far, for the measurement tools. */
  stationTime?(): number;
}

/** What the rules can see. */
export interface ObjectiveContext {
  readonly world: SessionWorld;
  /** The player's flight has fought the enemy: enough hits, or a kill. */
  engaged(): boolean;
}

export function objectiveRule(o: MissionObjective, ctx: ObjectiveContext): ObjectiveRule {
  return RULES[o.kind](o, ctx);
}

/** A rule that asks the same question in flight and at the end. */
const whenever = (achieved: () => boolean): ObjectiveRule => ({ achieved, achievedAtEnd: achieved });

const RULES: Record<ObjectiveKind, (o: MissionObjective, ctx: ObjectiveContext) => ObjectiveRule> = {
  'patrol-area': (o, { world, engaged }) => {
    const line = waypoints(o.targetIds, world);
    let onStation = 0; // s
    return {
      ...whenever(() => onStation >= o.count || engaged()),
      watch(dt) {
        const p = world.player;
        if (p && p.outcome === null && distanceToLine(line, p.state.position) <= PATROL_STATION_RADIUS_M) onStation += dt;
      },
      stationTime: () => onStation,
    };
  },

  'reach-waypoint': (o, { world }) => {
    const [wp] = waypoints(o.targetIds.slice(0, 1), world);
    return whenever(() => {
      const p = world.player;
      return !!p && !!wp && Math.hypot(p.state.position.x - wp.x, p.state.position.z - wp.z) < WAYPOINT_RADIUS_M;
    });
  },

  'destroy-aircraft': (o, { world }) => {
    const targets = flightsOf(o, world).flat();
    return {
      ...whenever(() => atLeast(o.count, targets, isLost)),
      recalls: true,
      failed: () => !atLeast(o.count, targets, (a) => isLost(a) || !hasEscaped(a, world)),
    };
  },

  'protect-flight': (o, { world }) => {
    const flights = flightsOf(o, world);
    const charges = flights.flat();
    /** Which flights have been seen over enemy ground. An escort only counts once all have been out. */
    const beenOut = flights.map(() => false);
    const abroad = (a: AircraftEntity) => world.sideOfFrontAt(a.state.position.x, a.state.position.z) !== a.side;
    const down = (a: AircraftEntity) => a.outcome === 'landed-friendly' || a.outcome === 'disengaged';
    const enoughAlive = () => atLeast(o.count, charges, (a) => !isLost(a));
    return {
      recalls: true,
      watch() {
        flights.forEach((members, i) => {
          beenOut[i] ||= members.some((a) => a.outcome === null && world.aircraft.includes(a) && abroad(a));
        });
      },
      failed: () => !enoughAlive(),
      // Every survivor is back over our lines, or down safely.
      achieved: () => beenOut.every(Boolean) && enoughAlive() && charges.every((a) => isLost(a) || down(a) || !abroad(a)),
      achievedAtEnd: () => beenOut.every(Boolean) && enoughAlive(),
    };
  },

  'destroy-balloons': (o, { world }) => {
    const targets = placed(o, world, 'balloon');
    return whenever(() => atLeast(o.count, targets, (b) => b.destroyed));
  },

  'protect-balloons': (o, { world }) => {
    const charges = placed(o, world, 'balloon');
    const enoughAloft = () => atLeast(o.count, charges, (b) => !b.destroyed);
    return { recalls: true, failed: () => !enoughAloft(), achievedAtEnd: enoughAloft };
  },

  'destroy-ground': (o, { world }) => {
    const targets = placed(o, world, 'ground');
    return whenever(() => atLeast(o.count, targets, (g) => g.destroyed));
  },

  survive: () => ({
    achievedAtEnd: (fate) => fate !== undefined && fate !== 'killed' && fate !== 'captured',
  }),
};

function atLeast<T>(count: number, items: readonly T[], is: (item: T) => boolean): boolean {
  let n = 0;
  for (const item of items) if (is(item)) n++;
  return n >= count;
}

/** The members of each flight an objective names, those still to come included. */
function flightsOf(o: MissionObjective, w: SessionWorld): AircraftEntity[][] {
  return o.targetIds.map((id) => w.flightMembers.get(id) ?? []);
}

function placed(o: MissionObjective, w: SessionWorld, kind: 'balloon'): BalloonEntity[];
function placed(o: MissionObjective, w: SessionWorld, kind: 'ground'): GroundTargetEntity[];
function placed(o: MissionObjective, w: SessionWorld, kind: 'balloon' | 'ground') {
  return o.targetIds.map((id) => w.getEntity(w.missionIdToEntity.get(id) ?? -1)).filter((e) => e?.kind === kind);
}

/** An enemy target aircraft that got clean away: landed, gone, or far off over its own lines. */
function hasEscaped(a: AircraftEntity, w: SessionWorld): boolean {
  if (a.outcome === 'landed-friendly' || a.outcome === 'disengaged') return true;
  if (a.outcome !== null) return false; // lost
  const p = w.player;
  const pos = a.state.position;
  if (!p || !(pos.distanceTo(p.state.position) > ESCAPE_RANGE_M)) return false;
  return w.sideOfFrontAt(pos.x, pos.z) === a.side && w.aircraft.includes(a); // not one yet to spawn
}

interface Place {
  x: number;
  z: number;
}

/**
 * Resolve waypoint references: the campaign convention "<flightId>:<waypointIndex>"
 * (docs/campaign.md), or a bare index / waypoint label on the player's own flight.
 */
function waypoints(refs: readonly string[], w: SessionWorld): Place[] {
  return refs
    .map((key) => {
      const sep = key.lastIndexOf(':');
      const flight = w.getFlight(sep > 0 ? key.slice(0, sep) : (w.player?.flightId ?? ''));
      const ref = sep > 0 ? key.slice(sep + 1) : key;
      const index = ref !== '' && Number.isFinite(Number(ref)) ? Number(ref) : flight?.waypoints.findIndex((wp) => wp.label === ref);
      return flight?.waypoints[index ?? -1];
    })
    .filter((p) => !!p);
}

/** Horizontal distance from `pos` to a line of waypoints (or to a single one). Infinity from none. */
function distanceToLine(pts: readonly Place[], pos: Vector3): number {
  if (!pts.length) return Infinity;
  if (pts.length === 1) return Math.hypot(pos.x - pts[0].x, pos.z - pts[0].z);
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const len2 = abx * abx + abz * abz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((pos.x - a.x) * abx + (pos.z - a.z) * abz) / len2)) : 0;
    best = Math.min(best, Math.hypot(pos.x - (a.x + abx * t), pos.z - (a.z + abz * t)));
  }
  return best;
}
