/**
 * Career mission generator. Deterministic for a given pilot state: the RNG
 * is seeded from the pilot's seed, mission count and date.
 */
import type { CareerPilot, SquadronInfo } from '../core/campaignTypes';
import type { AircraftId, Livery, MissionDefinition, MissionFlightMember, MissionGroundTarget, MissionType, Nation, Side, Waypoint } from '../core/types';
import { NATION_SIDE } from '../core/types';
import { aceNamesOn } from '../data/aces';
import type { AerodromeWorld } from '../data/aerodromes';
import { AIRCRAFT } from '../data/aircraft';
import { composeLivery } from '../data/liveries';
import { BRIEFING_LANG } from '../data/nations';
import { getRank } from '../data/ranks';
import { getSquadronInfo } from '../data/squadrons';
import { terrainHeightAt } from '../world/terrain';
import { acesWith, chargeNames, enemyCount, fighterFlight, twoSeaterFlight } from './aiFlights';
import { formatLongDate, yearOf } from './dates';
import {
  aceMember,
  addBalloon,
  addBombTargets,
  addGround,
  addObjective,
  BOMB_TARGET_SETS,
  ensureSide,
  jitter,
  markingFor,
  meetDelay,
  nearestAerodrome,
  newCtx,
  PLAYER_FLIGHT_ID,
  playerFlight,
  wp,
  type GenCtx,
  type MissionPlan,
} from './missionBuilder';
import { squadronRoster } from './names';
import { add, centroid, describeLocation, dist, enemyDirection, frontAnchor, heading, pointOnSide, unit, type FrontPoint, type XZ } from './placement';
import { seedFrom } from './rng';
import { squadronAircraftOn, squadronBaseOn } from './squadronUtil';
import { describeWeather, fmt, randomTimeOfDay, seasonalWeather } from './weather';

export interface GenerateOptions {
  /** Begin parked on the home aerodrome instead of airborne near the lines. */
  startOnGround?: boolean;
}

/** Time on station that satisfies a patrol (the flight's two patrol legs orbit 2 x 120 s). */
const PATROL_STATION_S = 150;
/** Air-start distance behind the lines for career missions (~1 min of flying). */
const START_BEHIND_LINES_M = 3500;

/** Typical patrol altitude (m ASL) by year, capped under the aircraft's ceiling. */
function patrolAltitude(ctx: GenCtx): number {
  const y = yearOf(ctx.date);
  const [lo, hi] = y <= 1915 ? [1500, 2500] : y === 1916 ? [2000, 3200] : y === 1917 ? [2500, 4200] : [3000, 5000];
  const alt = Math.min(ctx.rng.range(lo, hi), AIRCRAFT[ctx.playerAircraft].performance.ceilingM * 0.8);
  return Math.round(alt / 100) * 100;
}

function fmtAlt(ctx: GenCtx, m: number): string {
  return ctx.imperial ? `${fmt(Math.round((m * 3.281) / 500) * 500)} feet` : `${fmt(Math.round(m / 100) * 100)} metres`;
}

function pickMissionType(ctx: GenCtx): CareerMissionType {
  const y = yearOf(ctx.date);
  // The draw walks the types in this order, so reordering them changes what a seed gives.
  const w: Record<CareerMissionType, number> = {
    patrol: 30,
    'free-hunt': 8,
    escort: 14,
    intercept: 14,
    'balloon-attack': 8,
    'balloon-defense': 6,
    'ground-attack': y >= 1918 ? 12 : y === 1917 ? 6 : 2,
    'airfield-attack': y >= 1918 ? 4 : y === 1917 ? 1.5 : 0,
  };
  if (ctx.side === 'central') {
    w.patrol -= 8;
    w.intercept += 8;
    w['balloon-defense'] += 4;
    w['free-hunt'] += 8;
  } else {
    w.patrol += 5;
    w.escort += 4;
  }
  if (AIRCRAFT[ctx.playerAircraft].role === 'two-seater') {
    w.escort -= 6;
    w['ground-attack'] += 8;
    w['balloon-attack'] = 3;
  }
  if (ctx.date < '1916-03-01') {
    w['balloon-attack'] = 2;
    w['balloon-defense'] = 1;
    w['ground-attack'] = 0;
  }
  for (const t of ctx.event?.emphasis ?? []) if (t in w) w[t as CareerMissionType] *= 1.6;
  return ctx.rng.weighted(Object.entries(w) as [CareerMissionType, number][]);
}

/** The parts of a stored personal livery that follow the pilot between aircraft types. */
function personalOverrides(l: CareerPilot['personalLivery']): Partial<Livery> | undefined {
  if (!l) return undefined;
  return { fuselage: l.fuselage, tail: l.tail, cowling: l.cowling, accent: l.accent, marking: l.marking };
}

/** Wingmen for the player's flight on this date/type (the flight size drives enemy numbers). */
function rollWingmen(ctx: GenCtx): number {
  const y = yearOf(ctx.date);
  const [lo, hi] = AIRCRAFT[ctx.playerAircraft].role === 'two-seater' ? [1, 3] : y <= 1915 ? [0, 1] : y === 1916 ? [1, 3] : y === 1917 ? [2, 4] : [3, 5];
  return ctx.rng.int(lo, hi);
}

function playerMembers(ctx: GenCtx, pilot: CareerPilot, squadron: SquadronInfo): MissionFlightMember[] {
  const colours = { aircraftId: ctx.playerAircraft, nation: pilot.nation, date: ctx.date, squadronId: squadron.id };
  const rank = getRank(pilot.rankId);
  const mates = ctx.playerFlightSize - 1;
  const members: MissionFlightMember[] = [
    {
      pilotName: `${rank?.abbrev ?? ''} ${pilot.firstName[0] ?? ''}. ${pilot.lastName}`.trim(),
      skill: 'veteran',
      isPlayer: true,
      livery: composeLivery({ ...colours, personal: personalOverrides(pilot.personalLivery), marking: markingFor(pilot.nation, 0) }),
    },
  ];
  const aces = acesWith(ctx, squadron.id).filter(() => ctx.rng.chance(0.7)).slice(0, Math.min(2, mates));
  for (const ace of aces) members.push(aceMember(ace, colours));
  // The fallen and the captured don't come back: draw a bigger roster and leave them out.
  // Match without the rank: next quarter's roster may have promoted him.
  const bare = (name: string) => /(?:^|\s)(\p{Lu}\. .+)$/u.exec(name)?.[1] ?? name;
  const lost = new Set((pilot.lostMates ?? []).map(bare));
  // The surname pool holds about 28 names per nation; stay well inside it.
  const roster = squadronRoster(pilot.rngSeed, squadron.id, pilot.nation, ctx.date, pilot.difficulty, Math.min(8 + lost.size, 22), pilot.lastName).filter((r) => !lost.has(bare(r.name))).slice(0, 8);
  const picks = ctx.rng.shuffle(roster).slice(0, mates - aces.length);
  for (const r of picks) {
    members.push({ pilotName: r.name, skill: r.skill, livery: composeLivery({ ...colours, marking: markingFor(pilot.nation, members.length) }) });
  }
  return members;
}

/** Mission types a career can bring; the rest are flown as quick missions only. */
type CareerMissionType = Exclude<MissionType, 'dogfight' | 'bombing'>;

/** What every plan starts from, rolled before the type's own draws. */
interface Sortie {
  /** The mission type's name for the player's side, which starts the title. */
  name: string;
  /** The front where the mission is flown; lateral distances run along it from here. */
  fp: FrontPoint;
  /** Patrol altitude, m ASL. */
  alt: number;
  /** An enemy flight's altitude, near `alt`: a new draw on each call. */
  eAlt: () => number;
  /** Where the flight crosses the lines: how far along the front, and a point just on our side. */
  ingressLat: number;
  ingress: XZ;
  /** The air start, straight behind the crossing point. */
  start: XZ;
  /** The player's aerodrome, and the waypoint that lands there. */
  base: AerodromeWorld;
  home: Waypoint;
}

/**
 * Lays out one mission type: adds its flights, targets and objectives to `ctx` and returns the
 * player's part. Undefined, with nothing added, when the front here has no target for the type.
 */
type Planner = (ctx: GenCtx, s: Sortie) => MissionPlan | undefined;

const CAREER_TYPES: Record<CareerMissionType, { name: Record<Side, string>; plan: Planner }> = {
  patrol: { name: { allied: 'Offensive Patrol', central: 'Barrier Patrol' }, plan: planPatrol },
  'free-hunt': { name: { allied: 'Roving Commission', central: 'Free Hunt' }, plan: planFreeHunt },
  escort: { name: { allied: 'Escort', central: 'Escort' }, plan: planEscort },
  intercept: { name: { allied: 'Interception', central: 'Interception' }, plan: planIntercept },
  'balloon-attack': { name: { allied: 'Balloon Strafe', central: 'Balloon Attack' }, plan: planBalloonAttack },
  'balloon-defense': { name: { allied: 'Balloon Defence', central: 'Balloon Defence' }, plan: planBalloonDefense },
  'ground-attack': { name: { allied: 'Ground Strafing', central: 'Infantry Support' }, plan: planGroundAttack },
  'airfield-attack': { name: { allied: 'Aerodrome Raid', central: 'Aerodrome Raid' }, plan: planAirfieldAttack },
};

function planMission(ctx: GenCtx, type: CareerMissionType, base: AerodromeWorld, fp: FrontPoint): MissionPlan & { type: CareerMissionType } {
  const { rng, date, side } = ctx;
  const alt = patrolAltitude(ctx);
  // Pacing (DECISIONS: contact within ~1.5-3 min): the flight starts in the air a short
  // ferry behind the lines, lined up with where it crosses them, rather than far back and
  // off to one side. The full ferry from the aerodrome is the startOnGround option.
  const ingressLat = rng.range(-2000, 2000);
  const { name, plan } = CAREER_TYPES[type];
  const planned = plan(ctx, {
    name: name[side],
    fp,
    alt,
    eAlt: () => Math.max(800, alt + rng.range(-600, 700)),
    ingressLat,
    ingress: pointOnSide(fp, side, 1500, date, ingressLat),
    start: pointOnSide(fp, side, START_BEHIND_LINES_M, date, ingressLat),
    base,
    home: wp(base, terrainHeightAt(base.x, base.z) + 300, 'land', { label: base.name }),
  });
  // With no target for the type, strafe the trenches instead: every front has some.
  return planned ? { type, ...planned } : planMission(ctx, 'ground-attack', base, fp);
}

/**
 * An 8 km patrol line `depth` metres into `patrolSide`'s ground, whose near end `p1` is where the
 * flight crosses the lines, and the one or two enemy flights that come to it (`enemies`, by id).
 */
function addPatrolLine(ctx: GenCtx, s: Sortie, patrolSide: Side, depth: number): { p1: XZ; p2: XZ; enemies: string[] } {
  const { rng, date, side, enemySide } = ctx;
  const { fp, eAlt, ingressLat, ingress, start } = s;
  const dirLat = rng.chance(0.5) ? 1 : -1;
  const p1 = pointOnSide(fp, patrolSide, depth, date, ingressLat - dirLat * 1500);
  const p2 = pointOnSide(fp, patrolSide, depth, date, ingressLat + dirLat * 6500);
  const enemyStart = pointOnSide(fp, enemySide, 6000, date, ingressLat + rng.range(-4000, 4000));
  const e1 = fighterFlight(ctx, {
    role: 'enemy', near: fp, count: enemyCount(ctx, 3), start: enemyStart, altitude: eAlt(),
    waypoints: [wp(p1, eAlt(), 'patrol', { duration: 400 }), wp(p2, eAlt(), 'patrol', { duration: 200 }), wp(enemyStart, eAlt(), 'fly')],
    task: 'fighter-sweep', spawnDelay: meetDelay(ctx, [start, ingress], p1, enemyStart),
  });
  const enemies = [e1.id];
  if (rng.chance(yearOf(date) >= 1917 ? 0.5 : 0.3)) {
    const recon = rng.chance(0.5);
    const s2 = pointOnSide(fp, enemySide, 8000, date, rng.range(-10000, 10000));
    const tgt = pointOnSide(fp, side, rng.range(2000, 5000), date, rng.range(-6000, 6000));
    const e2 = recon
      ? twoSeaterFlight(ctx, { role: 'enemy', count: rng.int(1, 2), start: s2, altitude: eAlt(), waypoints: [wp(tgt, eAlt(), 'patrol', { duration: 90 }), wp(s2, eAlt(), 'fly')], task: 'recon', spawnDelay: meetDelay(ctx, [start, ingress, p1], tgt, s2, 60) })
      : fighterFlight(ctx, { role: 'enemy', near: fp, count: enemyCount(ctx, 2), start: s2, altitude: eAlt(), waypoints: [wp(p2, eAlt(), 'patrol', { duration: 300 }), wp(s2, eAlt(), 'fly')], task: 'fighter-sweep', spawnDelay: meetDelay(ctx, [start, ingress, p1], p2, s2, 120) });
    enemies.push(e2.id);
  }
  return { p1, p2, enemies };
}

/** The Allies patrol beyond the lines, the Germans along their own side of them. */
function planPatrol(ctx: GenCtx, s: Sortie): MissionPlan {
  const { rng, side, enemySide } = ctx;
  const { alt, ingress, start, home } = s;
  const { p1, p2, enemies } = side === 'allied' ? addPatrolLine(ctx, s, enemySide, rng.range(1500, 4000)) : addPatrolLine(ctx, s, side, rng.range(1000, 2500));
  // Name the patrol line's ends by where they really lie (-Z is north), not by leg order.
  const p1North = p1.z <= p2.z;
  const minutes = Math.round(PATROL_STATION_S / 60);
  addObjective(ctx, { kind: 'patrol-area', description: `Hold the patrol line for ${minutes} minutes, or engage the enemy there.`, targetIds: [`${PLAYER_FLIGHT_ID}:1`, `${PLAYER_FLIGHT_ID}:2`], count: PATROL_STATION_S, primary: true });
  addObjective(ctx, { kind: 'destroy-aircraft', description: 'Engage any enemy machines encountered.', targetIds: enemies, count: 1, primary: false });
  const where = describeLocation(p1);
  const orders =
    side === 'allied'
      ? `Carry out an offensive patrol ${where}, between ${fmtAlt(ctx, alt - 300)} and ${fmtAlt(ctx, alt + 300)}, keeping well east of the lines. Hold the patrol line for at least ${minutes} minutes and engage all hostile machines met with.`
      : `Fly a barrier patrol along our side of the lines ${where} at ${fmtAlt(ctx, alt)}. Hold the line for at least ${minutes} minutes: no enemy machine is to cross into our sector unmolested.`;
  return {
    title: `${s.name} ${where}`, orders, start, altitude: alt, task: 'fighter-sweep',
    waypoints: [
      wp(ingress, alt, 'fly', { label: 'The lines' }),
      wp(p1, alt, 'patrol', { duration: 120, label: `Patrol line (${p1North ? 'north' : 'south'})` }),
      wp(p2, alt, 'patrol', { duration: 120, label: `Patrol line (${p1North ? 'south' : 'north'})` }),
      home,
    ],
  };
}

function planFreeHunt(ctx: GenCtx, s: Sortie): MissionPlan {
  const { alt, ingress, start, home } = s;
  const { p1, enemies } = addPatrolLine(ctx, s, ctx.enemySide, ctx.rng.range(3000, 7000));
  addObjective(ctx, { kind: 'destroy-aircraft', description: 'Bring down at least one enemy machine.', targetIds: enemies, count: 1, primary: true });
  const where = describeLocation(p1);
  const orders = `You have a free hand today. Cross the lines ${describeLocation(ingress)} at ${fmtAlt(ctx, alt)} and hunt ${where}. Pick your fights: height and the sun are your friends.`;
  return {
    title: `${s.name} ${where}`, orders, start, altitude: alt, task: 'fighter-sweep',
    waypoints: [wp(ingress, alt, 'fly', { label: 'Cross the lines' }), wp(p1, alt, 'patrol', { duration: 300, label: 'Hunting ground' }), wp(ingress, alt, 'fly', { label: 'Recross the lines' }), home],
  };
}

function planEscort(ctx: GenCtx, s: Sortie): MissionPlan {
  const { rng, date, side, enemySide } = ctx;
  const { fp, alt, eAlt, ingressLat, base, home } = s;
  const target = pointOnSide(fp, enemySide, rng.range(3500, 7000), date, ingressLat + rng.range(-3000, 3000));
  const rendezvous = pointOnSide(fp, side, 3000, date, ingressLat);
  const egress = pointOnSide(fp, side, 2500, date, ingressLat + rng.range(-3000, 3000));
  const bomb = yearOf(date) >= 1917 && rng.chance(0.4);
  const theirBase = nearestAerodrome(ctx, side, rendezvous, base.id) ?? base;
  // Bombers get a target to bomb: a set picked from the target's position, so no random
  // draw shifts the rest of the mission (docs/campaign.md "Bombing raid").
  const bombIds = bomb ? addBombTargets(ctx, BOMB_TARGET_SETS[Math.abs(Math.round(target.x / 97 + target.z / 89)) % BOMB_TARGET_SETS.length], target, unit(rendezvous, target), enemySide, fp) : [];
  const ts = twoSeaterFlight(ctx, {
    role: 'friendly', count: rng.int(2, 4), start: rendezvous, altitude: alt - 300,
    waypoints: [
      bomb ? wp(target, alt - 300, 'bomb', { targetIds: bombIds, label: 'Bomb target' }) : wp(target, alt - 300, 'patrol', { duration: 90, label: 'Photograph target' }),
      wp(egress, alt - 300, 'fly'),
      wp(theirBase, 400, 'land', { label: theirBase.name }),
    ],
    task: bomb ? 'bomb' : 'recon',
  });
  const start = ensureSide(ctx, add(rendezvous, unit(rendezvous, target), -1500), side, fp);
  const enemyStart = pointOnSide(fp, enemySide, 7000, date, ingressLat + rng.range(-5000, 5000));
  fighterFlight(ctx, {
    role: 'enemy', near: target, count: enemyCount(ctx, 3), start: enemyStart, altitude: eAlt(),
    waypoints: [wp(target, eAlt(), 'patrol', { duration: 300 }), wp(enemyStart, eAlt(), 'fly')], task: 'defend', spawnDelay: meetDelay(ctx, [start, rendezvous], target, enemyStart, 0, [-90, -10]),
  });
  if (yearOf(date) >= 1917 && rng.chance(0.4)) {
    const s2 = pointOnSide(fp, enemySide, 8000, date, rng.range(-8000, 8000));
    fighterFlight(ctx, { role: 'enemy', near: target, count: enemyCount(ctx, 2), start: s2, altitude: eAlt(), waypoints: [wp(egress, eAlt(), 'patrol', { duration: 200 }), wp(s2, eAlt(), 'fly')], task: 'fighter-sweep', spawnDelay: meetDelay(ctx, [start, rendezvous, target], egress, s2) });
  }
  const n = ts.members.length;
  const charge = chargeNames(ts.aircraftId, date);
  addObjective(ctx, { kind: 'protect-flight', description: `See at least ${Math.ceil(n / 2)} of the ${n} ${charge.plural} safely home.`, targetIds: [ts.id], count: Math.ceil(n / 2), primary: true });
  const meetAt = describeLocation(rendezvous);
  const targetAt = describeLocation(target);
  const objectiveAt = targetAt === meetAt ? `${Math.round(dist(rendezvous, target) / 1000)} km beyond the lines` : targetAt;
  const orders = `Rendezvous with ${n} ${charge.long} ${meetAt} at ${fmtAlt(ctx, alt)} and escort them to their objective ${objectiveAt}. ${bomb ? 'They carry bombs for the enemy\'s billets and dumps.' : 'They are to photograph the enemy\'s rear areas.'} Stay with your charges - they are your only concern.`;
  return {
    title: `${s.name} ${targetAt}`, orders, start, altitude: alt, task: 'escort', escortFlightId: ts.id,
    waypoints: [wp(rendezvous, alt, 'rendezvous', { label: 'Rendezvous' }), wp(target, alt, 'fly', { label: 'Objective' }), wp(egress, alt, 'fly', { label: 'The lines' }), home],
  };
}

function planIntercept(ctx: GenCtx, s: Sortie): MissionPlan {
  const { rng, date, side, enemySide } = ctx;
  const { fp, alt, ingressLat, home } = s;
  const tgtDepth = rng.range(2500, 5000);
  const tgtLat = ingressLat + rng.range(-3000, 3000);
  const eStart = pointOnSide(fp, enemySide, 3500, date, tgtLat + rng.range(-5000, 5000));
  const tgt = pointOnSide(fp, side, tgtDepth, date, tgtLat);
  const eBack = pointOnSide(fp, enemySide, 6000, date, rng.range(-6000, 6000));
  // Scrambled to meet them: start between the aerodrome and their objective.
  const start = pointOnSide(fp, side, tgtDepth + 3000, date, tgtLat);
  const a = s.eAlt();
  const ts = twoSeaterFlight(ctx, { role: 'enemy', count: rng.int(1, 3), start: eStart, altitude: a, waypoints: [wp(tgt, a, 'patrol', { duration: 150, label: 'Enemy objective' }), wp(eBack, a, 'fly')], task: 'recon', spawnDelay: meetDelay(ctx, [start], tgt, eStart, 0, [-100, -30]) });
  const escortChance = yearOf(date) <= 1916 ? 0.3 : yearOf(date) === 1917 ? 0.5 : 0.6;
  if (rng.chance(escortChance)) {
    fighterFlight(ctx, { role: 'enemy', near: tgt, count: enemyCount(ctx, 2), start: add(eStart, { x: 0, z: 1 }, 600), altitude: a + 400, waypoints: [wp(tgt, a + 400, 'patrol', { duration: 150 }), wp(eBack, a + 400, 'fly')], task: 'escort', escortFlightId: ts.id, spawnDelay: ts.spawnDelay });
  }
  const quarry = chargeNames(ts.aircraftId, date);
  addObjective(ctx, { kind: 'destroy-aircraft', description: `Destroy the enemy ${quarry.inService ? `${AIRCRAFT[ts.aircraftId].shortName} ` : ''}two-seater${ts.members.length > 1 ? 's' : ''}.`, targetIds: [ts.id], count: 1, primary: true });
  const where = describeLocation(tgt);
  const orders = `Our observers report enemy two-seaters ranging for their artillery ${where}. Climb to ${fmtAlt(ctx, a)}, find them, and bring them down before they can take their photographs home.`;
  return { title: `${s.name} ${where}`, orders, start, altitude: alt, task: 'fighter-sweep', waypoints: [wp(tgt, a, 'patrol', { duration: 240, label: 'Interception area' }), home] };
}

/** Two or three balloons in a row behind `side`'s lines, each with `guns` anti-aircraft guns round it. */
function addBalloonLine(ctx: GenCtx, s: Sortie, side: Side, depths: readonly [number, number], guns: number): { ids: string[]; centre: XZ; depth: number; lat: number } {
  const { rng, date } = ctx;
  const n = rng.int(2, 3);
  const depth = rng.range(...depths);
  const lat = s.ingressLat + rng.range(-2000, 2000);
  const balloons = Array.from({ length: n }, (_, i) => addBalloon(ctx, side, pointOnSide(s.fp, side, depth + rng.range(-800, 800), date, lat + (i - (n - 1) / 2) * rng.range(1500, 3000))));
  for (const b of balloons) {
    for (let k = 0; k < guns; k++) addGround(ctx, 'aa-gun', side, ensureSide(ctx, jitter(ctx, b, 350), side, s.fp));
  }
  return { ids: balloons.map((b) => b.id), centre: centroid(balloons), depth, lat };
}

function planBalloonAttack(ctx: GenCtx, s: Sortie): MissionPlan {
  const { rng, date, enemySide } = ctx;
  const { fp, alt, ingress, start, home } = s;
  const { ids, centre: c, depth, lat } = addBalloonLine(ctx, s, enemySide, [3000, 5500], 2);
  if (rng.chance(0.6)) {
    // Scrambled as the attack goes in.
    const ds = pointOnSide(fp, enemySide, depth + 3000, date, lat);
    fighterFlight(ctx, { role: 'enemy', near: c, count: enemyCount(ctx, 2), start: ds, altitude: terrainHeightAt(ds.x, ds.z) + 500, waypoints: [wp(c, terrainHeightAt(c.x, c.z) + 1200, 'patrol', { duration: 600, label: 'Balloon line' })], task: 'defend', spawnDelay: meetDelay(ctx, [start, ingress], c, ds, 40, [0, 40]) });
  }
  addObjective(ctx, { kind: 'destroy-balloons', description: 'Flame at least one enemy observation balloon.', targetIds: ids, count: 1, primary: true });
  addObjective(ctx, { kind: 'destroy-balloons', description: `Destroy all ${ids.length} balloons.`, targetIds: ids, count: ids.length, primary: false });
  const where = describeLocation(c);
  const orders = `The enemy\'s observation balloons ${where} are directing his guns onto our trenches. Go in fast and low, flame them, and get out. Expect heavy fire from the ground: the balloon lines are ringed with anti-aircraft guns and machine guns.`;
  return {
    title: `${s.name} ${where}`, orders, start, altitude: alt, task: 'balloon-attack',
    waypoints: [wp(ingress, alt, 'fly', { label: 'The lines' }), wp(c, terrainHeightAt(c.x, c.z) + 1000, 'attack-balloon', { targetIds: ids, label: 'Balloon line' }), wp(ingress, 800, 'fly', { label: 'Home side' }), home],
  };
}

function planBalloonDefense(ctx: GenCtx, s: Sortie): MissionPlan {
  const { rng, date, side, enemySide } = ctx;
  const { fp, alt, eAlt, start, home } = s;
  const { ids, centre: c, lat } = addBalloonLine(ctx, s, side, [2500, 4500], 1);
  const es = pointOnSide(fp, enemySide, 4500, date, lat + rng.range(-4000, 4000));
  const e1 = fighterFlight(ctx, { role: 'enemy', near: c, count: enemyCount(ctx, 2), start: es, altitude: 2000, waypoints: [wp(c, 1200, 'attack-balloon', { targetIds: ids }), wp(es, 1500, 'fly')], task: 'balloon-attack', spawnDelay: meetDelay(ctx, [start], c, es, 40, [0, 60]), aceChance: 0.25 });
  const targets = [e1.id];
  if (rng.chance(0.35)) {
    const es2 = pointOnSide(fp, enemySide, 7000, date, rng.range(-6000, 6000));
    targets.push(fighterFlight(ctx, { role: 'enemy', near: c, count: enemyCount(ctx, 2), start: es2, altitude: eAlt(), waypoints: [wp(c, eAlt(), 'patrol', { duration: 300 }), wp(es2, eAlt(), 'fly')], task: 'fighter-sweep', spawnDelay: meetDelay(ctx, [start], c, es2, 150) }).id);
  }
  const n = ids.length;
  addObjective(ctx, { kind: 'protect-balloons', description: `Keep at least ${Math.max(1, n - 1)} of our ${n} balloons aloft.`, targetIds: ids, count: Math.max(1, n - 1), primary: true });
  addObjective(ctx, { kind: 'destroy-aircraft', description: 'Destroy the balloon attackers.', targetIds: targets, count: 1, primary: false });
  const where = describeLocation(c);
  const orders = `Enemy scouts have been shooting down our balloons ${where}. Patrol above the balloon line at ${fmtAlt(ctx, 1500)} and drive off any attackers. Mind our own anti-aircraft gunners - they are not particular.`;
  return { title: `${s.name} ${where}`, orders, start, altitude: Math.min(alt, 2500), task: 'defend', waypoints: [wp(c, 1500, 'patrol', { duration: 480, label: 'Balloon line' }), home] };
}

/** Undefined when no enemy aerodrome lies within 45 km of the lines here. */
function planAirfieldAttack(ctx: GenCtx, s: Sortie): MissionPlan | undefined {
  const { rng, enemySide } = ctx;
  const { fp, alt, ingress, start, home } = s;
  const field = nearestAerodrome(ctx, enemySide, fp);
  if (!field || dist(field, fp) > 45_000) return undefined;
  const rwy = (field.runwayHeadingDeg * Math.PI) / 180;
  const perp = { x: Math.cos(rwy), z: Math.sin(rwy) };
  const along = { x: Math.sin(rwy), z: -Math.cos(rwy) };
  const hangarIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const p = add(add(field, perp, 180 + rng.range(0, 60)), along, (i - 1.5) * 60);
    hangarIds.push(addGround(ctx, i < 2 ? 'hangar' : 'tent-hangar', enemySide, p, rwy).id);
  }
  addGround(ctx, 'supply-dump', enemySide, add(field, perp, 320), rwy);
  for (let k = 0; k < 2; k++) addGround(ctx, 'aa-gun', enemySide, jitter(ctx, add(field, perp, -250), 200));
  fighterFlight(ctx, { role: 'enemy', near: field, count: enemyCount(ctx, 2), start: field, altitude: terrainHeightAt(field.x, field.z) + 600, waypoints: [wp(field, 1200, 'patrol', { duration: 600, label: field.name })], task: 'defend', spawnDelay: meetDelay(ctx, [start, ingress], field, field, -60, [-20, 20]), aceChance: 0.2 });
  addObjective(ctx, { kind: 'destroy-ground', description: `Destroy at least two hangars at ${field.name}.`, targetIds: hangarIds, count: 2, primary: true });
  const orders = `The enemy\'s aerodrome at ${field.name} is to be attacked. Cross the lines at ${fmtAlt(ctx, alt)}, then dive on the sheds and machines on the ground. His scouts will be taking off to meet you - hit hard and leave fast.`;
  return {
    title: `${s.name}: ${field.name}`, orders, start, altitude: alt, task: 'ground-attack',
    waypoints: [wp(ingress, alt, 'fly', { label: 'The lines' }), wp(field, terrainHeightAt(field.x, field.z) + 300, 'attack-ground', { targetIds: hangarIds, label: field.name }), wp(ingress, 1200, 'fly', { label: 'Home side' }), home],
  };
}

function planGroundAttack(ctx: GenCtx, s: Sortie): MissionPlan {
  const { rng, date, side, enemySide } = ctx;
  const { fp, alt, eAlt, ingressLat, ingress, start, home } = s;
  const into = enemyDirection(fp, side);
  const lat = ingressLat + rng.range(-2000, 2000);
  const targets: MissionGroundTarget[] = [];
  for (let i = 0; i < 2; i++) targets.push(addGround(ctx, 'trench-mg', enemySide, pointOnSide(fp, enemySide, rng.range(500, 1200), date, lat + rng.range(-600, 600))));
  // The number of guns is drawn again before each one; a seed's later draws follow from that.
  for (let i = 0; i < rng.int(2, 3); i++) targets.push(addGround(ctx, 'artillery', enemySide, pointOnSide(fp, enemySide, rng.range(2500, 4000), date, lat + i * 120)));
  const road = pointOnSide(fp, enemySide, rng.range(3000, 5000), date, lat + rng.range(-1500, 1500));
  const roadHeading = heading(road, add(road, into, 1));
  for (let i = 0; i < 3; i++) targets.push(addGround(ctx, 'truck', enemySide, ensureSide(ctx, add(road, into, i * 40), enemySide, fp), roadHeading));
  addGround(ctx, 'aa-gun', enemySide, pointOnSide(fp, enemySide, 2000, date, lat + 800));
  const c = centroid(targets);
  if (rng.chance(0.5)) {
    const es = pointOnSide(fp, enemySide, 6000, date, lat);
    fighterFlight(ctx, { role: 'enemy', near: c, count: enemyCount(ctx, 2), start: es, altitude: terrainHeightAt(es.x, es.z) + 500, waypoints: [wp(c, terrainHeightAt(c.x, c.z) + 500, 'patrol', { duration: 400 }), wp(es, eAlt(), 'fly')], task: 'fighter-sweep', spawnDelay: meetDelay(ctx, [start, ingress], c, es, 120, [0, 60]) });
  }
  const ids = targets.map((t) => t.id);
  addObjective(ctx, { kind: 'destroy-ground', description: `Destroy at least ${Math.ceil(ids.length / 3)} targets: machine-gun posts, batteries and transport.`, targetIds: ids, count: Math.ceil(ids.length / 3), primary: true });
  addObjective(ctx, { kind: 'destroy-ground', description: 'Destroy every target.', targetIds: ids, count: ids.length, primary: false });
  const where = describeLocation(c);
  const orders = `Go down and strafe the enemy\'s forward positions ${where}: machine-gun posts in the front line, a battery behind it, and transport on the roads. Keep moving and do not linger over the trenches - every rifle in the line will be firing at you.`;
  return {
    title: `${s.name} ${where}`, orders, start, altitude: Math.min(alt, 2000), task: 'ground-attack',
    waypoints: [wp(ingress, 1500, 'fly', { label: 'The lines' }), wp(c, terrainHeightAt(c.x, c.z) + 300, 'attack-ground', { targetIds: ids, label: 'Targets' }), wp(ingress, 1000, 'fly', { label: 'Home side' }), home],
  };
}

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const SIGN_OFF: Record<Nation, string> = {
  germany: 'Hals- und Beinbruch!',
  britain: 'Good hunting, and good luck.',
  france: 'Bonne chasse !',
  usa: 'Give \'em hell.',
};

function intelParagraph(ctx: GenCtx): string {
  const parts: string[] = [];
  const { squadron: sq, ace } = ctx.intel;
  if (sq) parts.push(`Intelligence reports the machines of ${sq.shortName} active in this sector${sq.motto && ctx.side === 'allied' && sq.nation === 'germany' ? ` - ${sq.motto.toLowerCase()}` : ''}.`);
  if (ace && ctx.rng.chance(0.7)) parts.push(`Be warned: ${aceNamesOn(ace, ctx.date).display}${ace.nickname ? `, "${ace.nickname}",` : ''} has been seen over this part of the front.`);
  return parts.join(' ');
}

export function generateCareerMission(pilot: CareerPilot, aircraftChoice: AircraftId | undefined, options: GenerateOptions = {}): MissionDefinition {
  const squadron = getSquadronInfo(pilot.squadronId);
  if (!squadron) throw new Error(`Unknown squadron ${pilot.squadronId}`);
  const date = pilot.date;
  const available = squadronAircraftOn(squadron, date);
  if (!available.length) throw new Error(`${squadron.shortName} has no aircraft on ${date}`);
  const aircraftId =
    aircraftChoice && available.includes(aircraftChoice) ? aircraftChoice : pilot.preferredAircraft && available.includes(pilot.preferredAircraft) ? pilot.preferredAircraft : available[0];
  const ctx = newCtx(seedFrom(pilot.rngSeed, pilot.missionsFlown, date, 'mission'), {
    date,
    side: NATION_SIDE[pilot.nation],
    nation: pilot.nation,
    playerAircraft: aircraftId,
    difficulty: pilot.difficulty,
    unavailableAces: Object.keys(pilot.alteredAces ?? {}),
  });
  const home = squadronBaseOn(squadron, date);

  const fp = frontAnchor(home, date, ctx.rng.range(-15000, 15000));
  const type = pickMissionType(ctx);
  ctx.playerFlightSize = 1 + rollWingmen(ctx);
  const plan = planMission(ctx, type, home, fp);

  const members = playerMembers(ctx, pilot, squadron);
  const parked = { startOnGround: true, start: home, altitude: terrainHeightAt(home.x, home.z), startHeading: (home.runwayHeadingDeg * Math.PI) / 180 };
  const player = playerFlight(ctx, { ...plan, ...(options.startOnGround ? parked : {}), squadronId: squadron.id, members });

  // Occasionally another friendly patrol shares the sky.
  if (yearOf(date) >= 1917 && ctx.rng.chance(0.25)) {
    const fs = pointOnSide(fp, ctx.side, 6000, date, ctx.rng.range(-10000, 10000));
    const fa = patrolAltitude(ctx);
    fighterFlight(ctx, { role: 'friendly', near: fs, count: ctx.rng.int(2, 4), start: fs, altitude: fa, waypoints: [wp(pointOnSide(fp, ctx.side, 1500, date, ctx.rng.range(-8000, 8000)), fa, 'patrol', { duration: 400 }), wp(fs, fa, 'fly')], task: 'fighter-sweep', spawnDelay: Math.round(ctx.rng.range(0, 200)), aceChance: 0.15 });
  }

  const timeOfDay = randomTimeOfDay(ctx.rng);
  const weather = seasonalWeather(date, ctx.rng);
  const lang = BRIEFING_LANG[pilot.nation];
  const rank = getRank(pilot.rankId);
  const wingmen = members.length - 1;
  const paragraphs = [
    `${squadron.name}, ${home.name}. ${formatLongDate(date, lang)}.`,
    ctx.event ? `${ctx.event.title}: ${ctx.event.briefing[ctx.side]}` : '',
    `${rank?.abbrev ?? ''} ${pilot.lastName}, ${lowerFirst(plan.orders)}${wingmen > 0 ? ` You will lead a flight of ${wingmen + 1} ${AIRCRAFT[aircraftId].shortName}s${members.some((m) => m.aceId && !m.isPlayer) ? `, with ${members.filter((m) => m.aceId && !m.isPlayer).map((m) => m.pilotName).join(' and ')} flying in your flight` : ''}.` : ` You will fly alone.`}`,
    intelParagraph(ctx),
    `Weather: ${describeWeather(weather, ctx.imperial)}`,
    SIGN_OFF[pilot.nation],
  ].filter(Boolean);

  return {
    id: `c-${pilot.id}-${pilot.missionsFlown + 1}`,
    type: plan.type,
    title: plan.title,
    briefing: paragraphs.join('\n\n'),
    date,
    timeOfDay,
    weather,
    flights: [player, ...ctx.flights],
    balloons: ctx.balloons,
    groundTargets: ctx.groundTargets,
    objectives: ctx.objectives,
    homeAerodromeId: home.id,
    isCareer: true,
  };
}
