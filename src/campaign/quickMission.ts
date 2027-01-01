/** Quick / single mission builder (instant action; not recorded in a career). */
import type { QuickMissionOptions } from '../core/campaignTypes';
import type { AircraftId, MissionDefinition, MissionFlight, MissionFlightMember, Nation, Side, Waypoint, Weather } from '../core/types';
import { NATION_SIDE } from '../core/types';
import { aceNamesOn, getAce } from '../data/aces';
import { AIRCRAFT, servedTogether } from '../data/aircraft';
import { composeLivery } from '../data/liveries';
import { CloudField, SIGHT_MIN_TRANSMITTANCE } from '../world/clouds';
import { terrainHeightAt } from '../world/terrain';
import { twoSeaterFlight } from './aiFlights';
import { midDate } from './dates';
import {
  aceMember,
  addBalloon,
  addBombTargets,
  addFlight,
  addGround,
  addObjective,
  BOMB_TARGET_SETS,
  cruiseSpeed,
  ensureSide,
  jitter,
  landAt,
  meetDelay,
  nearestAerodrome,
  newCtx,
  PLAYER_FLIGHT_ID,
  playerFlight,
  wp,
  type FlightRoute,
  type GenCtx,
  type MissionPlan,
} from './missionBuilder';
import {
  add,
  centroid,
  clampToSector,
  describeLocation,
  dist,
  enemyDirection,
  frontAnchor,
  heading,
  pointOnSide,
  unit,
  type FrontPoint,
  type XZ,
} from './placement';
import { seedFrom } from './rng';
import { aircraftPool, fliesType, nationForAircraft } from './squadronUtil';
import { describeWeather } from './weather';

/** Quick ground attack: defenders' scramble point beyond the target (m) and cruise height (m AGL). */
const GA_DEFENDER_RANGE = 7000;
const GA_DEFENDER_AGL = 350;
/** Seconds after the player reaches the target that the lead element arrives, and the gap to the next. */
const GA_FIRST_ARRIVAL = 150;
const GA_ELEMENT_GAP = 90;
/** A clear sight at the start of a head-on dogfight or on a bomb run lets this much light through. */
const CLEAR_START_TRANSMITTANCE = Math.max(0.5, SIGHT_MIN_TRANSMITTANCE);
/** The search step along the front for a clear one (m), and the order of the steps: nearest first, alternating sides. */
const CLEAR_START_STEP_M = 2000;
const FRONT_SEARCH_STEPS = [1, -1, 2, -2, 3, -3, 4, -4] as const;

/** Head-on dogfights start this far behind the lines (m): ~2.6 km apart, to merge in ~25 s as in RB2. */
const HEAD_ON_START_M = 1300;
/** How far behind our lines escorts form up (m); most types fly home to the field nearest there. */
const REAR_M = 2500;

/** Bombing raids: the target's depth behind the lines and the start's behind ours (m). */
const RAID_TARGET_DEPTH_M = 6000;
const RAID_START_M = 4000;
/** Bombing raids: the lowest bombing height (m), and the ceiling fraction a bomber cruises at. */
const RAID_MIN_ALT_M = 1000;
const RAID_CEILING_FRACTION = 0.8;
/** Interceptors: where they start beyond the target, and where they meet the raid (m before / after the target). */
const RAID_INTERCEPTOR_RANGE_M = 7000;
const RAID_FIRST_MEET_M = 2500;
const RAID_SECOND_MEET_M = 500;
/** Seconds the second element arrives after the bombers pass its meeting point. */
const RAID_SECOND_EXTRA_S = 30;
/** Distances (m) short of the target from which the bomb aimer must see it on the run. */
const RAID_SIGHT_BACK_M = [1000, 2000, 3000];

/** Flak round the target: metres along the run and to the right. */
const RAID_AA: readonly (readonly [number, number])[] = [
  [-300, 350],
  [200, -400],
];
const RAID_COUNT_WORDS = ['none', 'one', 'two', 'three', 'four', 'five'];

function escortLine(f: MissionFlight | undefined): string {
  if (!f) return '';
  const n = f.members.length;
  return `${n} ${AIRCRAFT[f.aircraftId].name}${n > 1 ? 's' : ''} fly as your escort.`;
}

/** A fighter of the player's side in service on the date, his own nation's if it flies one. */
function escortFighter(ctx: GenCtx): AircraftId {
  const pool = aircraftPool(ctx.side, 'fighter', ctx.date);
  const own = pool.filter((id) => fliesType(id, ctx.nation));
  return ctx.rng.pick(own.length ? own : pool);
}

/** Mid-way through the types' shared service; if they never met, mid-way through the player's (the Quick Mission screen says so). */
function quickDate(a: AircraftId, b: AircraftId): string {
  const A = AIRCRAFT[a];
  const B = AIRCRAFT[b];
  if (!servedTogether(A, B)) return midDate(A.introduced, A.retired);
  const from = A.introduced > B.introduced ? A.introduced : B.introduced;
  const to = A.retired < B.retired ? A.retired : B.retired;
  return midDate(from, to);
}

function quickWeather(ctx: GenCtx, o: QuickMissionOptions): Weather {
  const { rng } = ctx;
  const weather: Weather = {
    cloudCover: Math.max(0, Math.min(1, o.cloudCover)),
    cloudBaseM: 1500 + Math.round(rng.range(0, 800)),
    cloudTopM: 2600 + Math.round(rng.range(0, 800)),
    wind: [4, 0, -1],
    visibilityM: 30000,
    turbulence: 0.15,
  };
  weather.cloudTopM = Math.max(weather.cloudTopM, weather.cloudBaseM + 400);
  return weather;
}

function members(
  ctx: GenCtx,
  n: number,
  aircraftId: AircraftId,
  nation: Nation,
  skill: MissionFlightMember['skill'],
): MissionFlightMember[] {
  return Array.from({ length: n }, (_, i) => ({
    skill,
    livery: composeLivery({ aircraftId, nation, date: ctx.date, marking: String(i + 1) }),
  }));
}

/** `n` rounded and kept in the range the Quick Mission screen offers. */
function clampCount(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** What every quick planner starts from. */
interface QuickSetup {
  o: QuickMissionOptions;
  /** The front where the mission is flown, and how far that is along it from Arras (m). */
  fp: FrontPoint;
  frontShift: number;
  /** 2.5 km behind our lines at `fp`. */
  rear: XZ;
  /** The chosen height, m ASL. */
  alt: number;
  startMode: 'head-on' | 'advantage' | 'disadvantage';
  wingmen: number;
  enemyNation: Nation;
  /** The enemy pilots; a named ace leads them. */
  enemies: MissionFlightMember[];
}

interface QuickPlan extends MissionPlan {
  /** The aerodrome to land at; '' when the player's side has none. */
  homeId: string;
  /** Set by the types laid out round the clouds, which draw the weather first. */
  weather?: Weather;
}

/**
 * Lays out one quick mission type: adds its flights, targets and objectives to `ctx` and returns
 * the player's part.
 */
type QuickPlanner = (ctx: GenCtx, q: QuickSetup) => QuickPlan;

const QUICK_PLANNERS: Record<QuickMissionOptions['type'], QuickPlanner> = {
  dogfight: planDogfight,
  'balloon-attack': planBalloonAttack,
  escort: planEscort,
  intercept: planIntercept,
  'ground-attack': planGroundAttack,
  bombing: planBombing,
};

/** The front `shift` metres along the line from the sector's centre, near Arras. */
function frontNearArras(ctx: GenCtx, shift: number): FrontPoint {
  return frontAnchor({ x: 0, z: 0 }, ctx.date, shift);
}

/** The friendly aerodrome nearest `p` and the waypoint that lands there; '' and none without one. */
function homeNear(ctx: GenCtx, p: XZ): { homeId: string; land: Waypoint[] } {
  const home = nearestAerodrome(ctx, ctx.side, p);
  return home ? { homeId: home.id, land: [landAt(home)] } : { homeId: '', land: [] };
}

function addEnemies(ctx: GenCtx, q: QuickSetup, route: FlightRoute, pilots = q.enemies): MissionFlight {
  return addFlight(ctx, { ...route, role: 'enemy', nation: q.enemyNation, aircraftId: q.o.enemyAircraft, members: pilots });
}

/** Two halves, the larger first, that arrive one after the other; a lone pilot comes alone. */
function inElements(pilots: MissionFlightMember[]): MissionFlightMember[][] {
  const half = Math.ceil(pilots.length / 2);
  return pilots.length >= 2 ? [pilots.slice(0, half), pilots.slice(half)] : [pilots];
}

/**
 * `layout` at the mission's place on the front or, when cloud makes that not `clear`, at the
 * nearest clear one up to 8 km along it (D-082). No random draws, so a layout that is already
 * clear is unchanged. Under a solid overcast nothing is clear, and it stays where it was.
 */
function slideUntilClear<T>(ctx: GenCtx, q: QuickSetup, layout: (fp: FrontPoint) => T, clear: (l: T) => boolean): T {
  const first = layout(q.fp);
  if (clear(first)) return first;
  for (const k of FRONT_SEARCH_STEPS) {
    const moved = layout(frontNearArras(ctx, q.frontShift + k * CLEAR_START_STEP_M));
    if (clear(moved)) return moved;
  }
  return first;
}

type Pose = Required<Pick<FlightRoute, 'start' | 'altitude' | 'startHeading'>>;
interface DogfightStart {
  player: Pose;
  enemy: Pose;
}

/** Nose to nose across the lines, each flight over its own side. */
function headOnStart(ctx: GenCtx, fp: FrontPoint, alt: number): DogfightStart {
  const p = pointOnSide(fp, ctx.side, HEAD_ON_START_M, ctx.date);
  const e = pointOnSide(fp, ctx.enemySide, HEAD_ON_START_M, ctx.date);
  return {
    player: { start: p, altitude: alt, startHeading: heading(p, e) },
    enemy: { start: e, altitude: alt, startHeading: heading(e, p) },
  };
}

/** Both flights along the lines, the hunter 1.6 km behind the other and 500 m above it. */
function chaseStart(fp: FrontPoint, alt: number, hunter: keyof DogfightStart): DogfightStart {
  const lead = add(fp, fp.tangent, 800);
  const trail = add(fp, fp.tangent, -800);
  const startHeading = heading(trail, lead);
  const above: Pose = { start: trail, altitude: alt + 500, startHeading };
  const below: Pose = { start: lead, altitude: alt, startHeading };
  return hunter === 'player' ? { player: above, enemy: below } : { player: below, enemy: above };
}

function planDogfight(ctx: GenCtx, q: QuickSetup): QuickPlan {
  const { o, alt, startMode, enemies } = q;
  const weather = quickWeather(ctx, o);
  const clouds = new CloudField(weather);
  const headOn = (fp: FrontPoint) => headOnStart(ctx, fp, alt);
  // Instant action merges in ~25 s, so a head-on dogfight must not start with a cloud between
  // the flights: both would fly through it blind and wander apart (9 in 96 default fights went
  // more than 30 s with no sight of the enemy).
  const clearLine = ({ player: p, enemy: e }: DogfightStart) =>
    clouds.transmittance(p.start.x, p.altitude, p.start.z, e.start.x, e.altitude, e.start.z, 0) >= CLEAR_START_TRANSMITTANCE;
  const unmoved = startMode === 'head-on' ? headOn(q.fp) : chaseStart(q.fp, alt, startMode === 'advantage' ? 'player' : 'enemy');
  const { player, enemy } = startMode === 'head-on' ? slideUntilClear(ctx, q, headOn, clearLine) : unmoved;
  // Home stays the field nearest the unmoved start.
  const { homeId, land } = homeNear(ctx, unmoved.player.start);

  const foe = addEnemies(ctx, q, { ...enemy, waypoints: [wp(player.start, alt, 'patrol', { duration: 900 })], task: 'fighter-sweep' });
  addObjective(ctx, {
    kind: 'destroy-aircraft',
    description: `Destroy all ${enemies.length} enemy aircraft.`,
    targetIds: [foe.id],
    count: enemies.length,
    primary: true,
  });
  return {
    ...player,
    title: `Dogfight: ${AIRCRAFT[o.playerAircraft].shortName} vs ${enemies.length} ${AIRCRAFT[o.enemyAircraft].shortName}`,
    orders:
      startMode === 'head-on'
        ? 'The enemy is closing head-on.'
        : startMode === 'advantage'
          ? 'You have the height and the enemy has not seen you. Dive!'
          : 'The enemy is above and behind you - break!',
    task: 'fighter-sweep',
    homeId,
    weather,
    waypoints: [wp(enemy.start, alt, 'patrol', { duration: 900, label: 'Engagement' }), ...land],
  };
}

function planBalloonAttack(ctx: GenCtx, q: QuickSetup): QuickPlan {
  const { date, side, enemySide } = ctx;
  const { fp } = q;
  const balloons = [0, 1, 2].map((i) => addBalloon(ctx, enemySide, pointOnSide(fp, enemySide, 4000, date, (i - 1) * 2000)));
  for (const b of balloons) addGround(ctx, 'aa-gun', enemySide, ensureSide(ctx, jitter(ctx, b, 300), enemySide, fp));
  const c = centroid(balloons);
  const ground = terrainHeightAt(c.x, c.z);
  const start = pointOnSide(fp, side, 3000, date);
  // Defenders scramble when the attack is seen: they take off behind the balloon line and
  // climb in to arrive ~40 s after you, rather than waiting above to bounce you.
  const dStart = add(c, enemyDirection(fp, side), 4000);
  addEnemies(ctx, q, {
    start: dStart,
    altitude: terrainHeightAt(dStart.x, dStart.z) + 500,
    waypoints: [wp(c, ground + 1200, 'patrol', { duration: 900 })],
    task: 'defend',
    spawnDelay: meetDelay(ctx, [start], c, dStart, 40, [0, 30]),
  });
  const ids = balloons.map((b) => b.id);
  addObjective(ctx, {
    kind: 'destroy-balloons',
    description: 'Flame at least one enemy balloon.',
    targetIds: ids,
    count: 1,
    primary: true,
  });
  addObjective(ctx, {
    kind: 'destroy-balloons',
    description: 'Destroy all three balloons.',
    targetIds: ids,
    count: ids.length,
    primary: false,
  });
  const { homeId, land } = homeNear(ctx, q.rear);
  return {
    title: `Balloon Attack ${describeLocation(c)}`,
    orders: 'Three observation balloons hang over the enemy lines. Flame them.',
    start,
    altitude: q.alt,
    startHeading: heading(start, c),
    task: 'balloon-attack',
    homeId,
    waypoints: [wp(c, ground + 1000, 'attack-balloon', { targetIds: ids, label: 'Balloons' }), ...land],
  };
}

function planEscort(ctx: GenCtx, q: QuickSetup): QuickPlan {
  const { fp, alt, rear } = q;
  const eDir = enemyDirection(fp, ctx.side);
  const { homeId, land } = homeNear(ctx, rear);
  const target = pointOnSide(fp, ctx.enemySide, 7000, ctx.date);
  const ts = twoSeaterFlight(ctx, {
    role: 'friendly',
    count: 3,
    start: add(rear, eDir, 300),
    altitude: alt - 200,
    waypoints: [wp(target, alt - 200, 'patrol', { duration: 90 }), ...land],
    task: 'recon',
  });
  addEnemies(ctx, q, {
    start: add(target, eDir, 5000),
    altitude: alt + 300,
    waypoints: [wp(target, alt, 'patrol', { duration: 600 })],
    task: 'defend',
    spawnDelay: 60,
  });
  addObjective(ctx, {
    kind: 'protect-flight',
    description: 'Bring at least two of the two-seaters home.',
    targetIds: [ts.id],
    count: 2,
    primary: true,
  });
  const start = add(rear, eDir, -800);
  return {
    title: `Escort ${describeLocation(target)}`,
    orders: `Escort three ${AIRCRAFT[ts.aircraftId].shortName}s to their objective and back.`,
    start,
    altitude: alt,
    startHeading: heading(start, target),
    task: 'escort',
    escortFlightId: ts.id,
    homeId,
    waypoints: [wp(target, alt, 'fly', { label: 'Objective' }), ...land],
  };
}

function planIntercept(ctx: GenCtx, q: QuickSetup): QuickPlan {
  const { date, side, enemySide } = ctx;
  const { o, fp, alt, enemies } = q;
  // Both flights run about 4.5 km to the intercept point, so they meet there in a
  // minute and a half rather than the player orbiting for two minutes first.
  const tgt = pointOnSide(fp, side, 3000, date);
  const intruders = addEnemies(ctx, q, {
    start: pointOnSide(fp, enemySide, 1500, date),
    altitude: alt,
    waypoints: [wp(tgt, alt, 'patrol', { duration: 300 })],
    task: AIRCRAFT[o.enemyAircraft].role === 'fighter' ? 'fighter-sweep' : 'recon',
  });
  addObjective(ctx, {
    kind: 'destroy-aircraft',
    description: 'Intercept and destroy the intruders.',
    targetIds: [intruders.id],
    count: Math.ceil(enemies.length / 2),
    primary: true,
  });
  const start = pointOnSide(fp, side, 7500, date);
  const { homeId, land } = homeNear(ctx, q.rear);
  return {
    title: `Interception ${describeLocation(tgt)}`,
    orders: `Enemy ${AIRCRAFT[o.enemyAircraft].shortName}s are crossing the lines. Stop them.`,
    start,
    altitude: Math.max(300, alt - 300),
    startHeading: heading(start, tgt),
    task: 'fighter-sweep',
    homeId,
    waypoints: [wp(tgt, alt, 'patrol', { duration: 300, label: 'Intercept' }), ...land],
  };
}

function planGroundAttack(ctx: GenCtx, q: QuickSetup): QuickPlan {
  const { date, side, enemySide } = ctx;
  const { fp } = q;
  const eDir = enemyDirection(fp, side);
  const along = fp.tangent;
  const c = pointOnSide(fp, enemySide, 2500, date);
  const ids = [
    addGround(ctx, 'artillery', enemySide, c).id,
    addGround(ctx, 'artillery', enemySide, ensureSide(ctx, add(c, along, 120), enemySide, fp)).id,
    addGround(ctx, 'truck', enemySide, ensureSide(ctx, add(c, eDir, 600), enemySide, fp)).id,
    addGround(ctx, 'truck', enemySide, ensureSide(ctx, add(c, eDir, 640), enemySide, fp)).id,
    addGround(ctx, 'trench-mg', enemySide, pointOnSide(fp, enemySide, 700, date)).id,
  ];
  addGround(ctx, 'aa-gun', enemySide, ensureSide(ctx, add(c, along, -500), enemySide, fp));
  const start = pointOnSide(fp, side, 4000, date);
  // Scouts are called down on the strafers once the attack is seen. They scramble in
  // elements from behind the target and climb in low, so they arrive with no height to
  // spare: the lead element about when a quick attack is finished, the rest a minute and
  // a half later. Fight the first pair or run for the lines before the second arrives.
  const ground = terrainHeightAt(c.x, c.z);
  inElements(q.enemies).forEach((pilots, i) => {
    const dStart = add(c, eDir, GA_DEFENDER_RANGE + i * 1500);
    const spawnDelay = meetDelay(ctx, [start], c, dStart, GA_FIRST_ARRIVAL + i * GA_ELEMENT_GAP, [0, 30]);
    addEnemies(
      ctx,
      q,
      {
        start: add(dStart, along, (i ? -1 : 1) * 800),
        altitude: terrainHeightAt(dStart.x, dStart.z) + GA_DEFENDER_AGL,
        waypoints: [wp(c, ground + GA_DEFENDER_AGL, 'patrol', { duration: 600 })],
        task: 'fighter-sweep',
        spawnDelay,
      },
      pilots,
    );
  });
  addObjective(ctx, {
    kind: 'destroy-ground',
    description: 'Destroy at least three ground targets.',
    targetIds: ids,
    count: 3,
    primary: true,
  });
  const { homeId, land } = homeNear(ctx, q.rear);
  return {
    title: `Ground Attack ${describeLocation(c)}`,
    orders: 'Strafe the enemy battery and its transport.',
    start,
    altitude: Math.min(q.alt, 1200),
    startHeading: heading(start, c),
    task: 'ground-attack',
    homeId,
    waypoints: [wp(c, ground + 300, 'attack-ground', { targetIds: ids, label: 'Targets' }), ...land],
  };
}

/** A raid's line of flight: from behind our lines to a target behind the enemy's, opposite. */
interface RaidRun {
  fp: FrontPoint;
  start: XZ;
  target: XZ;
  /** Unit vector along the run. */
  dir: XZ;
}

function raidRun(ctx: GenCtx, fp: FrontPoint): RaidRun {
  const target = pointOnSide(fp, ctx.enemySide, RAID_TARGET_DEPTH_M, ctx.date);
  const start = pointOnSide(fp, ctx.side, RAID_START_M, ctx.date);
  return { fp, start, target, dir: unit(start, target) };
}

function planBombing(ctx: GenCtx, q: QuickSetup): QuickPlan {
  const { rng, date, side, enemySide } = ctx;
  const { o } = q;
  const altitude = Math.round(
    Math.min(Math.max(o.altitudeM, RAID_MIN_ALT_M), AIRCRAFT[o.playerAircraft].performance.ceilingM * RAID_CEILING_FRACTION),
  );
  const vBomber = cruiseSpeed(o.playerAircraft);
  const weather = quickWeather(ctx, o);
  const clouds = new CloudField(weather);
  // The bomb aimer must see the target from the run-in, when the formation gets there and with
  // the clouds drifted.
  const clearRun = (r: RaidRun) => {
    const n = dist(r.start, r.target);
    const gy = terrainHeightAt(r.target.x, r.target.z);
    return RAID_SIGHT_BACK_M.every((back) => {
      const p = add(r.target, r.dir, -back);
      return (
        clouds.transmittance(p.x, altitude, p.z, r.target.x, gy + 5, r.target.z, Math.max(0, n - back) / vBomber) >=
        CLEAR_START_TRANSMITTANCE
      );
    });
  };
  const { fp, start, target: c, dir } = slideUntilClear(ctx, q, (front) => raidRun(ctx, front), clearRun);
  const right = { x: -dir.z, z: dir.x };
  const at = (along: number, lat: number): XZ => ({ x: c.x + dir.x * along + right.x * lat, z: c.z + dir.z * along + right.z * lat });
  const runHeading = heading(start, c);
  const layout = BOMB_TARGET_SETS[rng.int(0, BOMB_TARGET_SETS.length - 1)];
  const ids = addBombTargets(ctx, layout, c, dir, enemySide, fp);
  for (const [along, lat] of RAID_AA) addGround(ctx, 'aa-gun', enemySide, ensureSide(ctx, at(along, lat), enemySide, fp), runHeading);
  // Home by another way: turn off the target for the lines a few kilometres along the front.
  const rally = pointOnSide(fp, side, 1500, date, (rng.chance(0.5) ? 1 : -1) * 3500);
  const { homeId, land } = homeNear(ctx, rally);

  // Interceptors are called up when the raid crosses the lines. They climb in from deep
  // behind the target: the first element meets the formation on its run-in, the second
  // over the target, so the bombers have the lines and most of the run-in to themselves.
  const eDir = enemyDirection(fp, side);
  const vEnemy = cruiseSpeed(o.enemyAircraft);
  inElements(q.enemies).forEach((pilots, i) => {
    const meet = i === 0 ? at(-RAID_FIRST_MEET_M, 0) : at(RAID_SECOND_MEET_M, 0);
    const from = clampToSector(add(add(c, eDir, RAID_INTERCEPTOR_RANGE_M + i * 1500), fp.tangent, (i ? -1 : 1) * 1500));
    const tBombers = dist(start, meet) / vBomber;
    const spawnDelay = Math.round(Math.max(0, tBombers + i * RAID_SECOND_EXTRA_S - dist(from, meet) / vEnemy + rng.range(0, 30)));
    addEnemies(
      ctx,
      q,
      {
        start: from,
        altitude: altitude + 200,
        waypoints: [wp(meet, altitude + 200, 'patrol', { duration: 600 })],
        task: 'defend',
        spawnDelay,
      },
      pilots,
    );
  });

  const escorts = clampCount(o.escortCount ?? 0, 0, 4);
  if (escorts > 0) {
    const aircraftId = o.escortAircraft && AIRCRAFT[o.escortAircraft]?.role === 'fighter' ? o.escortAircraft : escortFighter(ctx);
    const nation = nationForAircraft(aircraftId, side);
    addFlight(ctx, {
      role: 'friendly',
      nation,
      aircraftId,
      members: members(ctx, escorts, aircraftId, nation, o.wingmanSkill),
      start: add(add(start, dir, -450), right, 150),
      altitude: altitude + 300,
      startHeading: runHeading,
      waypoints: land,
      task: 'escort',
      escortFlightId: PLAYER_FLIGHT_ID,
    });
  }
  const enough = Math.min(ids.length, Math.max(1, Math.ceil((1 + q.wingmen) / 2)));
  addObjective(ctx, {
    kind: 'destroy-ground',
    description: `Destroy at least ${RAID_COUNT_WORDS[enough]} of the ${layout.what}.`,
    targetIds: ids,
    count: enough,
    primary: true,
  });
  addObjective(ctx, {
    kind: 'destroy-ground',
    description: `Destroy all of the ${layout.what}.`,
    targetIds: ids,
    count: ids.length,
    primary: false,
  });
  const where = describeLocation(c);
  return {
    title: `Bombing Raid ${where}`,
    orders: `Bomb the enemy ${layout.name} ${where} and bring the formation home. Hold formation: enemy scouts will come up to meet you${escorts ? ', and your escort will try to keep them off' : ''}.`,
    start,
    altitude,
    startHeading: runHeading,
    task: 'bomb',
    homeId,
    weather,
    waypoints: [wp(c, altitude, 'bomb', { targetIds: ids, label: 'Target' }), wp(rally, altitude, 'fly', { label: 'Rally' }), ...land],
  };
}

export function buildQuickMission(o: QuickMissionOptions, seed = Math.floor(Math.random() * 2 ** 31)): MissionDefinition {
  // The screen restores its options from localStorage, so the type may be one we don't know.
  const type = Object.hasOwn(QUICK_PLANNERS, o.type) ? o.type : 'ground-attack';
  const playerSpec = AIRCRAFT[o.playerAircraft];
  const enemySpec = AIRCRAFT[o.enemyAircraft];
  const side: Side = o.playerSide ?? NATION_SIDE[playerSpec.nation];
  const date = o.date ?? quickDate(o.playerAircraft, o.enemyAircraft);
  const nation = nationForAircraft(o.playerAircraft, side);
  const ctx = newCtx(seedFrom(seed, 'quick'), { date, side, nation, playerAircraft: o.playerAircraft, difficulty: 'pilot' });

  const wingmen = clampCount(o.wingmen, 0, 3);
  const crew = members(ctx, 1 + wingmen, o.playerAircraft, nation, o.wingmanSkill);
  // The player's own skill only matters to the autoplayer; match career missions (veteran).
  Object.assign(crew[0], { isPlayer: true, pilotName: 'You', skill: 'veteran' });
  if (o.playerStation && o.playerStation !== 'pilot') crew[0].station = o.playerStation;

  const enemyNation = nationForAircraft(o.enemyAircraft, ctx.enemySide);
  const enemies = members(ctx, clampCount(o.enemyCount, 1, 8), o.enemyAircraft, enemyNation, o.enemySkill);
  const ace = o.enemyAceId ? getAce(o.enemyAceId) : undefined;
  if (ace) enemies[0] = aceMember(ace, { aircraftId: o.enemyAircraft, nation: enemyNation, date });

  // Fight over the lines near Arras, somewhere along a 40 km stretch.
  const frontShift = ctx.rng.range(-20000, 20000);
  const fp = frontNearArras(ctx, frontShift);
  const plan = QUICK_PLANNERS[type](ctx, {
    o,
    fp,
    frontShift,
    rear: pointOnSide(fp, side, REAR_M, date),
    alt: Math.max(300, o.altitudeM),
    startMode: o.startPosition === 'random' ? ctx.rng.pick(['head-on', 'advantage', 'disadvantage'] as const) : o.startPosition,
    wingmen,
    enemyNation,
    enemies,
  });
  const weather = plan.weather ?? quickWeather(ctx, o);

  const briefing = [
    plan.orders,
    ace ? `Your opponent: ${aceNamesOn(ace, date).display}${ace.nickname ? ` - "${ace.nickname}"` : ''}. ${ace.bio}` : '',
    `You fly the ${playerSpec.name}${wingmen ? ` with ${wingmen} wingm${wingmen > 1 ? 'en' : 'an'}` : ''} against ${enemies.length} ${enemySpec.name}${enemies.length > 1 ? 's' : ''}.`,
    escortLine(ctx.flights.find((f) => f.escortFlightId === PLAYER_FLIGHT_ID)),
    `Weather: ${describeWeather(weather, ctx.imperial)}`,
  ].filter(Boolean);

  return {
    id: `q-${seed.toString(36)}`,
    type,
    title: plan.title,
    briefing: briefing.join('\n\n'),
    date,
    timeOfDay: o.timeOfDay,
    weather,
    flights: [playerFlight(ctx, { ...plan, members: crew }), ...ctx.flights],
    balloons: ctx.balloons,
    groundTargets: ctx.groundTargets,
    objectives: ctx.objectives,
    homeAerodromeId: plan.homeId,
    isCareer: false,
  };
}
