/**
 * The AI flights that share the sky, enemy and friendly: which squadron, type and aces fly
 * them, how good they are and how many come.
 */
import type { CareerDifficulty, SquadronInfo } from '../core/campaignTypes';
import type { AircraftId, FlightRole, MissionFlight, MissionFlightMember, Nation, Side, SkillLevel, Waypoint } from '../core/types';
import { ACES, aceNamesOn, aceServiceOn, type Ace } from '../data/aces';
import { AIRCRAFT, inServiceOn } from '../data/aircraft';
import { composeLivery } from '../data/liveries';
import { yearOf } from './dates';
import { addFlight, markingFor, type GenCtx } from './missionBuilder';
import { dist, type XZ } from './placement';
import { aircraftPool, fliesType, nationForAircraft, squadronAircraftOn, squadronBaseOn, squadronsOfSide } from './squadronUtil';

const ENEMY_SKILL: Record<CareerDifficulty, readonly (readonly [SkillLevel, number])[]> = {
  recruit: [['novice', 6], ['regular', 3.5], ['veteran', 0.5]],
  pilot: [['novice', 3], ['regular', 5], ['veteran', 2], ['ace', 0.2]],
  ace: [['novice', 1.5], ['regular', 4], ['veteran', 3.5], ['ace', 1]],
};

function aceAircraft(ace: Ace, date: string, allowed: AircraftId[]): AircraftId | undefined {
  const svc = aceServiceOn(ace, date);
  return svc?.aircraft.find((a) => allowed.includes(a));
}

export function acesWith(ctx: GenCtx, squadronId: string): Ace[] {
  return ACES.filter((a) => !ctx.unavailableAces.has(a.id) && aceServiceOn(a, ctx.date)?.squadronId === squadronId);
}

function genericMembers(ctx: GenCtx, n: number, aircraftId: AircraftId, nation: Nation, squadronId?: string): MissionFlightMember[] {
  return Array.from({ length: n }, (_, i) => ({
    skill: ctx.rng.weighted(ENEMY_SKILL[ctx.difficulty]),
    livery: composeLivery({ aircraftId, nation, date: ctx.date, squadronId, marking: markingFor(nation, i) }),
  }));
}

/** Enemy (or friendly AI) fighter flight drawn from a nearby squadron, possibly led by a historical ace. */
export function fighterFlight(
  ctx: GenCtx,
  opts: { side: Side; role: FlightRole; near: XZ; count: number; start: XZ; altitude: number; waypoints: Waypoint[]; task: MissionFlight['task']; spawnDelay?: number; escortFlightId?: string; aceChance?: number },
): MissionFlight {
  const { rng, date } = ctx;
  const cands = squadronsOfSide(opts.side, date)
    .map((s) => ({ s, d: dist(squadronBaseOn(s, date), opts.near) }))
    .filter((c) => c.d < 70_000);
  let squadron: SquadronInfo | undefined;
  if (cands.length) {
    squadron = rng.weighted(cands.map((c) => [c.s, (1 / (1 + c.d / 15_000)) * (1 + 0.6 * acesWith(ctx, c.s.id).length)] as const));
  }
  let aircraftId: AircraftId;
  let nation: Nation;
  const members: MissionFlightMember[] = [];
  if (squadron) {
    const types = squadronAircraftOn(squadron, date);
    aircraftId = rng.weighted(types.map((t, i) => [t, i === 0 ? 3 : 1] as const));
    nation = squadron.nation;
    const diffScale = ctx.difficulty === 'recruit' ? 0.5 : ctx.difficulty === 'ace' ? 1.3 : 1;
    const chance = (opts.aceChance ?? Math.min(0.4, 0.22 * (ctx.event?.intensity ?? 1))) * diffScale;
    const aces = rng.shuffle(acesWith(ctx, squadron.id)).filter(() => rng.chance(chance)).slice(0, opts.count > 4 ? 2 : 1);
    for (const ace of aces) {
      const t = aceAircraft(ace, date, types);
      if (members.length === 0 && t) aircraftId = t;
      members.push({
        pilotName: aceNamesOn(ace, date).short,
        aceId: ace.id,
        skill: 'ace',
        livery: composeLivery({ aircraftId, nation, date, squadronId: squadron.id, aceId: ace.id }),
      });
      if (opts.role === 'enemy') ctx.intel.aces.push(ace);
    }
    if (opts.role === 'enemy' && !ctx.intel.squadrons.includes(squadron)) ctx.intel.squadrons.push(squadron);
  } else {
    aircraftId = rng.pick(aircraftPool(opts.side, 'fighter', date));
    nation = nationForAircraft(aircraftId, opts.side);
  }
  members.push(...genericMembers(ctx, Math.max(0, opts.count - members.length), aircraftId, nation, squadron?.id));
  // Ace liveries were composed before the final type was known for the leader; recompose.
  for (const m of members) if (m.aceId) m.livery = composeLivery({ aircraftId, nation, date, squadronId: squadron?.id, aceId: m.aceId });
  return addFlight(ctx, {
    role: opts.role,
    side: opts.side,
    nation,
    aircraftId,
    squadronId: squadron?.id,
    members,
    start: opts.start,
    altitude: opts.altitude,
    waypoints: opts.waypoints,
    task: opts.task,
    spawnDelay: opts.spawnDelay,
    escortFlightId: opts.escortFlightId,
    idPrefix: opts.role === 'enemy' ? 'enemy' : 'friendly',
  });
}

/**
 * How briefings name a two-seater flight. The roster covers 1915-18 (B.E.2c, F.E.2b, Farman
 * F.40, Albatros C.III for the early war), but where a side has no type in service on the date a
 * later one stands in (aircraftPool; DECISIONS D-010) — name those generically.
 */
export function chargeNames(aircraftId: AircraftId, date: string): { plural: string; long: string; inService: boolean } {
  const spec = AIRCRAFT[aircraftId];
  const inService = inServiceOn(spec, date);
  if (inService) return { plural: `${spec.shortName}s`, long: `${spec.name} machines`, inService };
  const kind = spec.role === 'bomber' ? 'bombers' : 'two-seaters';
  return { plural: kind, long: `observation ${kind}`, inService };
}

/** Two-seater reconnaissance or bomber flight. */
export function twoSeaterFlight(
  ctx: GenCtx,
  opts: { side: Side; role: FlightRole; count: number; start: XZ; altitude: number; waypoints: Waypoint[]; task: 'recon' | 'bomb'; spawnDelay?: number; preferNation?: Nation },
): MissionFlight {
  const all = aircraftPool(opts.side, opts.task === 'bomb' ? 'bomber' : 'recon', ctx.date);
  // Escort your own nation's machines when it flies any in service (a French pilot escorts Farmans).
  const own = opts.preferNation ? all.filter((id) => fliesType(id, opts.preferNation!)) : [];
  const pool = own.length ? own : all;
  const aircraftId = ctx.rng.pick(pool);
  const spec = AIRCRAFT[aircraftId];
  const nation = opts.preferNation && fliesType(aircraftId, opts.preferNation) ? opts.preferNation : nationForAircraft(aircraftId, opts.side);
  return addFlight(ctx, {
    role: opts.role,
    side: opts.side,
    nation,
    aircraftId,
    members: genericMembers(ctx, opts.count, aircraftId, nation),
    start: opts.start,
    altitude: opts.altitude,
    waypoints: opts.waypoints,
    task: spec.role === 'bomber' ? 'bomb' : opts.task,
    spawnDelay: opts.spawnDelay,
    idPrefix: opts.role === 'enemy' ? 'enemy' : 'friendly',
  });
}

export function enemyCount(ctx: GenCtx, base: number): number {
  const y = yearOf(ctx.date);
  const yearAdd = y <= 1915 ? -1 : y === 1916 ? 0 : y === 1917 ? 1 : 2;
  const diffAdd = ctx.difficulty === 'recruit' ? -1 : ctx.difficulty === 'ace' ? 1 : 0;
  const intensity = ctx.event?.intensity ?? 1;
  const n = Math.round((base + yearAdd + diffAdd + ctx.rng.int(-1, 1)) * (0.8 + 0.2 * intensity));
  // Keep the odds fightable: at most one more than the player's flight (two on 'ace').
  const cap = ctx.playerFlightSize + (ctx.difficulty === 'ace' ? 2 : 1);
  return Math.max(1, Math.min(6, cap, n));
}
