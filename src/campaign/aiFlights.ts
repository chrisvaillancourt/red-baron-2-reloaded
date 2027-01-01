/**
 * The AI flights that share the sky, enemy and friendly: which squadron, type and aces fly
 * them, how good they are and how many come.
 */
import type { CareerDifficulty, SquadronInfo } from '../core/campaignTypes';
import type { AircraftId, MissionFlight, MissionFlightMember, Nation, Side, SkillLevel } from '../core/types';
import { ACES, aceServiceOn, type Ace } from '../data/aces';
import { AIRCRAFT, inServiceOn } from '../data/aircraft';
import { composeLivery } from '../data/liveries';
import { yearOf } from './dates';
import { aceMember, addFlight, markingFor, sideOfRole, type AiRole, type FlightRoute, type GenCtx } from './missionBuilder';
import { dist, type XZ } from './placement';
import { aircraftPool, fliesType, nationForAircraft, squadronAircraftOn, squadronBaseOn, squadronsOfSide } from './squadronUtil';

const ENEMY_SKILL: Record<CareerDifficulty, readonly (readonly [SkillLevel, number])[]> = {
  recruit: [
    ['novice', 6],
    ['regular', 3.5],
    ['veteran', 0.5],
  ],
  pilot: [
    ['novice', 3],
    ['regular', 5],
    ['veteran', 2],
    ['ace', 0.2],
  ],
  ace: [
    ['novice', 1.5],
    ['regular', 4],
    ['veteran', 3.5],
    ['ace', 1],
  ],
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

/** A squadron of `side` based within 70 km of `near`; close ones and those with aces are likelier. */
function pickSquadron(ctx: GenCtx, side: Side, near: XZ): SquadronInfo | undefined {
  const { rng, date } = ctx;
  const inRange = squadronsOfSide(side, date)
    .map((s) => ({ s, d: dist(squadronBaseOn(s, date), near) }))
    .filter((c) => c.d < 70_000);
  if (!inRange.length) return undefined;
  return rng.weighted(inRange.map((c) => [c.s, (1 / (1 + c.d / 15_000)) * (1 + 0.6 * acesWith(ctx, c.s.id).length)] as const));
}

/** The squadron's aces who come along: each by chance, at most one (two in a flight of five or more). */
function pickAces(ctx: GenCtx, squadron: SquadronInfo, count: number, aceChance?: number): Ace[] {
  const { rng } = ctx;
  const diffScale = ctx.difficulty === 'recruit' ? 0.5 : ctx.difficulty === 'ace' ? 1.3 : 1;
  const chance = (aceChance ?? Math.min(0.4, 0.22 * (ctx.event?.intensity ?? 1))) * diffScale;
  return rng
    .shuffle(acesWith(ctx, squadron.id))
    .filter(() => rng.chance(chance))
    .slice(0, count > 4 ? 2 : 1);
}

/** Enemy (or friendly AI) fighter flight drawn from a squadron near `near`, possibly led by a historical ace. */
export function fighterFlight(
  ctx: GenCtx,
  opts: FlightRoute & { role: AiRole; near: XZ; count: number; aceChance?: number },
): MissionFlight {
  const { near, count, aceChance, ...route } = opts;
  const { rng, date } = ctx;
  const side = sideOfRole(ctx, opts.role);
  const squadron = pickSquadron(ctx, side, near);
  if (!squadron) {
    const aircraftId = rng.pick(aircraftPool(side, 'fighter', date));
    const nation = nationForAircraft(aircraftId, side);
    return addFlight(ctx, { ...route, nation, aircraftId, members: genericMembers(ctx, count, aircraftId, nation) });
  }
  const { nation, id: squadronId } = squadron;
  const types = squadronAircraftOn(squadron, date);
  const issued = rng.weighted(types.map((t, i) => [t, i === 0 ? 3 : 1] as const));
  const aces = pickAces(ctx, squadron, count, aceChance);
  // The whole flight flies its leading ace's type, if the squadron has it.
  const aircraftId = (aces.length && aceAircraft(aces[0], date, types)) || issued;
  if (opts.role === 'enemy') {
    ctx.intel.squadron ??= squadron;
    ctx.intel.ace ??= aces[0];
  }
  return addFlight(ctx, {
    ...route,
    nation,
    aircraftId,
    squadronId,
    members: [
      ...aces.map((a) => aceMember(a, { aircraftId, nation, date, squadronId })),
      ...genericMembers(ctx, count - aces.length, aircraftId, nation, squadronId),
    ],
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

/**
 * Two-seater reconnaissance or bomber flight. A friendly one is of the player's own nation when
 * it flies any type in service (a French pilot escorts Farmans).
 */
export function twoSeaterFlight(ctx: GenCtx, opts: FlightRoute & { role: AiRole; count: number; task: 'recon' | 'bomb' }): MissionFlight {
  const { count, ...route } = opts;
  const side = sideOfRole(ctx, opts.role);
  const pool = aircraftPool(side, opts.task === 'bomb' ? 'bomber' : 'recon', ctx.date);
  const own = opts.role === 'friendly' ? pool.filter((id) => fliesType(id, ctx.nation)) : [];
  const aircraftId = ctx.rng.pick(own.length ? own : pool);
  const nation = own.length ? ctx.nation : nationForAircraft(aircraftId, side);
  return addFlight(ctx, {
    ...route,
    nation,
    aircraftId,
    members: genericMembers(ctx, count, aircraftId, nation),
    task: AIRCRAFT[aircraftId].role === 'bomber' ? 'bomb' : opts.task,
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
