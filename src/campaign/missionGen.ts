/**
 * Career mission generator. Deterministic for a given pilot state: the RNG
 * is seeded from the pilot's seed, mission count and date.
 */
import type { CareerPilot, SquadronInfo } from '../core/campaignTypes';
import type { AircraftId, Livery, MissionDefinition, MissionFlightMember, Nation } from '../core/types';
import { NATION_SIDE } from '../core/types';
import { aceNamesOn } from '../data/aces';
import { AIRCRAFT } from '../data/aircraft';
import { composeLivery } from '../data/liveries';
import { BRIEFING_LANG } from '../data/nations';
import { getRank } from '../data/ranks';
import { getSquadronInfo } from '../data/squadrons';
import { terrainHeightAt } from '../world/terrain';
import { acesWith, fighterFlight } from './aiFlights';
import { patrolAltitude, pickMissionType, planCareerMission } from './careerPlanners';
import { formatLongDate, yearOf } from './dates';
import { aceMember, markingFor, newCtx, playerFlight, wp, type GenCtx } from './missionBuilder';
import { squadronRoster } from './names';
import { frontAnchor, pointOnSide } from './placement';
import { seedFrom } from './rng';
import { squadronAircraftOn, squadronBaseOn } from './squadronUtil';
import { describeWeather, randomTimeOfDay, seasonalWeather } from './weather';

export interface GenerateOptions {
  /** Begin parked on the home aerodrome instead of airborne near the lines. */
  startOnGround?: boolean;
}

/** The parts of a stored personal livery that follow the pilot between aircraft types. */
function personalOverrides(l: CareerPilot['personalLivery']): Partial<Livery> | undefined {
  if (!l) return undefined;
  return { fuselage: l.fuselage, tail: l.tail, cowling: l.cowling, accent: l.accent, marking: l.marking };
}

/** Wingmen for the player's flight on this date/type (the flight size drives enemy numbers). */
function rollWingmen(ctx: GenCtx): number {
  const y = yearOf(ctx.date);
  const [lo, hi] =
    AIRCRAFT[ctx.playerAircraft].role === 'two-seater' ? [1, 3] : y <= 1915 ? [0, 1] : y === 1916 ? [1, 3] : y === 1917 ? [2, 4] : [3, 5];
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
  const aces = acesWith(ctx, squadron.id)
    .filter(() => ctx.rng.chance(0.7))
    .slice(0, Math.min(2, mates));
  for (const ace of aces) members.push(aceMember(ace, colours));
  // The fallen and the captured don't come back: draw a bigger roster and leave them out.
  // Match without the rank: next quarter's roster may have promoted him.
  const bare = (name: string) => /(?:^|\s)(\p{Lu}\. .+)$/u.exec(name)?.[1] ?? name;
  const lost = new Set((pilot.lostMates ?? []).map(bare));
  // The surname pool holds about 28 names per nation; stay well inside it.
  const roster = squadronRoster(
    pilot.rngSeed,
    squadron.id,
    pilot.nation,
    ctx.date,
    pilot.difficulty,
    Math.min(8 + lost.size, 22),
    pilot.lastName,
  )
    .filter((r) => !lost.has(bare(r.name)))
    .slice(0, 8);
  const picks = ctx.rng.shuffle(roster).slice(0, mates - aces.length);
  for (const r of picks) {
    members.push({
      pilotName: r.name,
      skill: r.skill,
      livery: composeLivery({ ...colours, marking: markingFor(pilot.nation, members.length) }),
    });
  }
  return members;
}

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const SIGN_OFF: Record<Nation, string> = {
  germany: 'Hals- und Beinbruch!',
  britain: 'Good hunting, and good luck.',
  france: 'Bonne chasse !',
  usa: "Give 'em hell.",
};

function intelParagraph(ctx: GenCtx): string {
  const parts: string[] = [];
  const { squadron: sq, ace } = ctx.intel;
  if (sq)
    parts.push(
      `Intelligence reports the machines of ${sq.shortName} active in this sector${sq.motto && ctx.side === 'allied' && sq.nation === 'germany' ? ` - ${sq.motto.toLowerCase()}` : ''}.`,
    );
  if (ace && ctx.rng.chance(0.7))
    parts.push(
      `Be warned: ${aceNamesOn(ace, ctx.date).display}${ace.nickname ? `, "${ace.nickname}",` : ''} has been seen over this part of the front.`,
    );
  return parts.join(' ');
}

export function generateCareerMission(
  pilot: CareerPilot,
  aircraftChoice: AircraftId | undefined,
  options: GenerateOptions = {},
): MissionDefinition {
  const squadron = getSquadronInfo(pilot.squadronId);
  if (!squadron) throw new Error(`Unknown squadron ${pilot.squadronId}`);
  const date = pilot.date;
  const available = squadronAircraftOn(squadron, date);
  if (!available.length) throw new Error(`${squadron.shortName} has no aircraft on ${date}`);
  const aircraftId =
    aircraftChoice && available.includes(aircraftChoice)
      ? aircraftChoice
      : pilot.preferredAircraft && available.includes(pilot.preferredAircraft)
        ? pilot.preferredAircraft
        : available[0];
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
  const plan = planCareerMission(ctx, type, home, fp);

  const members = playerMembers(ctx, pilot, squadron);
  const parked = {
    startOnGround: true,
    start: home,
    altitude: terrainHeightAt(home.x, home.z),
    startHeading: (home.runwayHeadingDeg * Math.PI) / 180,
  };
  const player = playerFlight(ctx, { ...plan, ...(options.startOnGround ? parked : {}), squadronId: squadron.id, members });

  // Occasionally another friendly patrol shares the sky.
  if (yearOf(date) >= 1917 && ctx.rng.chance(0.25)) {
    const fs = pointOnSide(fp, ctx.side, 6000, date, ctx.rng.range(-10000, 10000));
    const fa = patrolAltitude(ctx);
    fighterFlight(ctx, {
      role: 'friendly',
      near: fs,
      count: ctx.rng.int(2, 4),
      start: fs,
      altitude: fa,
      waypoints: [
        wp(pointOnSide(fp, ctx.side, 1500, date, ctx.rng.range(-8000, 8000)), fa, 'patrol', { duration: 400 }),
        wp(fs, fa, 'fly'),
      ],
      task: 'fighter-sweep',
      spawnDelay: Math.round(ctx.rng.range(0, 200)),
      aceChance: 0.15,
    });
  }

  const timeOfDay = randomTimeOfDay(ctx.rng);
  const weather = seasonalWeather(date, ctx.rng);
  const lang = BRIEFING_LANG[pilot.nation];
  const rank = getRank(pilot.rankId);
  const wingmen = members.length - 1;
  const paragraphs = [
    `${squadron.name}, ${home.name}. ${formatLongDate(date, lang)}.`,
    ctx.event ? `${ctx.event.title}: ${ctx.event.briefing[ctx.side]}` : '',
    `${rank?.abbrev ?? ''} ${pilot.lastName}, ${lowerFirst(plan.orders)}${
      wingmen > 0
        ? ` You will lead a flight of ${wingmen + 1} ${AIRCRAFT[aircraftId].shortName}s${
            members.some((m) => m.aceId && !m.isPlayer)
              ? `, with ${members
                  .filter((m) => m.aceId && !m.isPlayer)
                  .map((m) => m.pilotName)
                  .join(' and ')} flying in your flight`
              : ''
          }.`
        : ` You will fly alone.`
    }`,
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
