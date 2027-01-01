/**
 * Mission debrief: turns a MissionResult into career consequences - claim
 * confirmation, victories, fame, promotion, medals, wounds, capture, death,
 * date advance, transfers - and a period-voice narrative.
 */
import type { CareerPilot, ConfirmedVictory, DebriefReport, LogbookEntry, SquadronInfo } from '../core/campaignTypes';
import type { AircraftId, MissionDefinition, MissionResult, PilotFate, VictoryClaim } from '../core/types';
import { NATION_SIDE } from '../core/types';
import { AIRCRAFT } from '../data/aircraft';
import { ACES, aceNamesOn, getAce } from '../data/aces';
import { getMedal } from '../data/medals';
import { BRIEFING_LANG } from '../data/nations';
import { getRank } from '../data/ranks';
import { getSquadronInfo } from '../data/squadrons';
import { composeLivery } from '../data/liveries';
import { sideOfFrontAt } from '../world/frontline';
import { confirmedVictories, checkMedals, checkPromotion } from './awards';
import { ARMISTICE, addDays, formatLongDate } from './dates';
import { describeLocation } from './placement';
import { Rng, seedFrom } from './rng';
import { squadronActiveOn, squadronBaseOn, successorSquadron } from './squadronUtil';
import { daysUntilNextSortie } from './weather';

const BASE_CONFIRM: Record<CareerPilot['difficulty'], number> = { recruit: 0.85, pilot: 0.7, ace: 0.55 };

const NEWSPAPER: Record<CareerPilot['nation'], string> = {
  germany: 'Berliner Tageblatt',
  britain: 'The Daily Mail',
  france: 'Le Petit Journal',
  usa: 'The Stars and Stripes',
};

function isAerialClaim(c: VictoryClaim): boolean {
  return c.victimAircraftId === 'balloon' || c.victimAircraftId in AIRCRAFT;
}

function victimLabel(c: VictoryClaim): string {
  if (c.victimAircraftId === 'balloon') return 'Observation balloon';
  return AIRCRAFT[c.victimAircraftId as AircraftId]?.name ?? c.victimName;
}

export function confirmationChance(p: CareerPilot, c: VictoryClaim, date: string): number {
  let pr = BASE_CONFIRM[p.difficulty];
  if (c.witnessed) pr += 0.15;
  // Wreckage on our side of the lines can be inspected; the Germans demanded it.
  if (sideOfFrontAt(c.x, c.z, date) === p.side) pr += 0.2;
  else if (p.nation === 'germany') pr -= 0.1;
  if (c.victimAircraftId === 'balloon') pr += 0.1; // a flaming balloon is seen for miles
  if (c.shared) pr -= 0.05;
  return Math.max(0.05, Math.min(0.98, pr));
}

function fameFor(c: VictoryClaim): number {
  return c.victimAceId ? 6 : c.victimAircraftId === 'balloon' ? 3 : 2;
}

function woundDays(rng: Rng): number {
  return rng.weighted([
    [rng.int(5, 12), 5],
    [rng.int(14, 35), 3],
    [rng.int(40, 90), 1],
  ] as const);
}

/** A debrief as it is worked out: what it starts from, and what it adds up to so far. */
interface Debrief {
  readonly p: CareerPilot;
  readonly result: MissionResult;
  readonly date: string;
  readonly squadron: SquadronInfo | undefined;
  /** One stream for the whole debrief, so the order of the steps in applyResult matters. */
  readonly rng: Rng;
  readonly narrative: string[];
  headline?: string;
  /** Earned today, added to the pilot's when his fate is settled. */
  fame: number;
  /** Until he flies again. */
  days: number;
}

type DebriefClaim = DebriefReport['claims'][number];

const isLost = (fate: PilotFate): fate is 'killed' | 'captured' => fate === 'killed' || fate === 'captured';

export function applyResult(p: CareerPilot, mission: MissionDefinition, result: MissionResult): DebriefReport {
  const d: Debrief = {
    p,
    result,
    date: mission.date,
    squadron: getSquadronInfo(p.squadronId),
    rng: new Rng(seedFrom(p.rngSeed, p.missionsFlown, p.date, 'debrief')),
    narrative: [],
    fame: 0,
    days: 0,
  };
  // Coming down alive in enemy territory means a prison camp.
  const fate = result.playerOutcome === 'landed-enemy' && result.playerFate !== 'killed' ? 'captured' : result.playerFate;

  const victoriesBefore = confirmedVictories(p);
  const claims = judgeClaims(d);
  loseAces(d);
  tellClaims(d, claims, victoriesBefore);
  if (!isLost(fate)) d.narrative.unshift(remarkOfCO(d));
  if (result.missionSuccess) d.fame += 1;
  loseMates(d);

  p.missionsFlown += 1;
  d.days = daysUntilNextSortie(d.date, d.rng);
  let careerEnded = meetFate(d, fate);
  p.fame = Math.max(0, Math.min(100, p.fame + d.fame));
  const { promotion, medals } = isLost(fate) ? { promotion: null, medals: [] } : honour(d, fate === 'wounded');

  passTime(d);
  let transferToSquadronId: string | undefined;
  if (!careerEnded && p.date >= ARMISTICE) {
    careerEnded = true;
    surviveTheWar(d);
  } else if (!careerEnded) transferToSquadronId = followSquadron(d);

  if (d.headline) d.narrative.push(`${NEWSPAPER[p.nation]}: "${d.headline}"`);
  p.log.push(logEntry(d, mission, fate, claims));
  p.updatedAt = new Date().toISOString();

  return {
    missionTitle: mission.title,
    pilotFate: fate,
    missionSuccess: result.missionSuccess,
    claims,
    promotion,
    medals,
    narrative: d.narrative,
    newspaperHeadline: d.headline,
    daysElapsed: d.days,
    transferToSquadronId,
    careerEnded,
  };
}

/** The ace is out of the war in this career, whatever history says. */
function alterAce(d: Debrief, aceId: string, fate: 'killed' | 'captured'): void {
  d.p.alteredAces = { ...(d.p.alteredAces ?? {}), [aceId]: { fate, date: d.date } };
}

/** Which of today's claims are confirmed, and what those bring: victories, fame and beaten aces. */
function judgeClaims(d: Debrief): DebriefClaim[] {
  const { p, date, rng } = d;
  const claims = d.result.claims.filter(isAerialClaim).map((c) => ({ ...c, confirmed: rng.chance(confirmationChance(p, c, date)) }));
  for (const c of claims) {
    if (!c.confirmed) {
      p.unconfirmedClaims += 1;
      continue;
    }
    const v: ConfirmedVictory = {
      number: confirmedVictories(p) + 1,
      date,
      victim: victimLabel(c),
      location: describeLocation(c),
      confirmed: true,
    };
    if (c.victimAceId) v.victimAceId = c.victimAceId;
    p.victories.push(v);
    d.fame += fameFor(c);
    if (c.victimAceId) beatAce(d, c, c.victimAceId);
  }
  return claims;
}

function beatAce(d: Debrief, c: VictoryClaim, aceId: string): void {
  const captured = sideOfFrontAt(c.x, c.z, d.date) === d.p.side && d.rng.chance(0.35);
  alterAce(d, aceId, captured ? 'captured' : 'killed');
  const ace = getAce(aceId);
  if (!ace) return;
  const { display } = aceNamesOn(ace, d.date);
  d.narrative.push(
    captured
      ? `Your victim came down alive on our side of the lines. He was ${display} - and he is now a prisoner of war.`
      : `Word came through tonight from across the lines: the pilot you brought down was ${display}. He did not survive.`,
  );
  d.headline = `${(ace.nickname || ace.lastName).toUpperCase()} ${captured ? 'TAKEN PRISONER' : 'FALLS'} - ${d.p.lastName.toUpperCase()} VICTORIOUS`;
}

/** Aces lost in the fight but not to the player change history too. */
function loseAces(d: Debrief): void {
  const { p, date, result, narrative } = d;
  for (const { aceId, fate } of result.friendlyLosses) {
    if (!aceId || !isLost(fate)) continue;
    alterAce(d, aceId, fate);
    const ace = getAce(aceId);
    if (ace) narrative.push(`${aceNamesOn(ace, date).display} failed to return from the patrol. The whole squadron feels his loss.`);
  }
  // Brought down by a wingman, a gunner or flak, on either side.
  for (const { aceId, side, fate } of result.acesDown ?? []) {
    if (!isLost(fate) || p.alteredAces?.[aceId]) continue;
    alterAce(d, aceId, fate);
    const ace = getAce(aceId);
    if (!ace) continue;
    const { display } = aceNamesOn(ace, date);
    if (side === p.side) narrative.push(`${display} was lost in the fighting today.`);
    else if (fate === 'captured') narrative.push(`${display} came down on our side of the lines today and is now a prisoner.`);
    else narrative.push(`The squadron is saying that ${display} fell in today's fight.`);
  }
}

function tellClaims(d: Debrief, claims: readonly DebriefClaim[], victoriesBefore: number): void {
  const { p } = d;
  const total = confirmedVictories(p);
  const confirmed = claims.filter((c) => c.confirmed).length;
  if (confirmed) d.narrative.push(`${confirmedClaims(claims.length, confirmed)}. That brings your tally to ${total}.`);
  else if (claims.length === 1) d.narrative.push('Your claim could not be confirmed - no witnesses, and no wreckage found.');
  else if (claims.length)
    d.narrative.push(`None of your ${claims.length} claims could be confirmed - no witnesses, and no wreckage found.`);
  // A beaten ace is the bigger news.
  const milestone = [5, 10, 20, 30, 40, 50, 60, 70, 80].find((m) => victoriesBefore < m && total >= m);
  if (!milestone || d.headline) return;
  const surname = p.lastName.toUpperCase();
  d.headline =
    milestone === 5
      ? `NEW ACE: ${getRank(p.rankId)?.abbrev ?? ''} ${surname} SCORES FIFTH VICTORY`
      : `${surname} DOWNS HIS ${milestone}TH ENEMY`;
}

function confirmedClaims(claims: number, confirmed: number): string {
  if (claims === 1) return 'Your claim has been confirmed';
  if (confirmed === claims) return `All ${claims} of your claims have been confirmed`;
  const others = claims - confirmed === 1 ? 'the other' : 'the rest';
  return `${confirmed} of your ${claims} claims ${confirmed === 1 ? 'has' : 'have'} been confirmed; ${others} could not be verified`;
}

function remarkOfCO({ result, rng }: Debrief): string {
  if (result.aborted)
    return rng.pick([
      'You broke off and came home before the job was done. The CO wants a written explanation.',
      'The patrol was abandoned. There will be questions from Wing.',
    ]);
  if (result.missionSuccess)
    return rng.pick([
      "The CO was pleased with the day's work.",
      'A good show, the CO said - the mission was carried out as ordered.',
      'Headquarters has signalled its satisfaction with the patrol.',
    ]);
  return rng.pick([
    'The mission was not accomplished. The CO said little, which was worse than a dressing-down.',
    'The objective was not achieved; we shall have to go again.',
    'A bad day. The squadron failed in its task.',
  ]);
}

function loseMates({ p, result, narrative }: Debrief): void {
  for (const { name, aceId, fate } of result.friendlyLosses) {
    if (aceId) continue;
    if (isLost(fate)) p.lostMates = [...(p.lostMates ?? []), name].slice(-80);
    if (fate === 'killed') narrative.push(`${name} was killed. We drank to him in the mess tonight.`);
    else if (fate === 'captured') narrative.push(`${name} was seen to land behind the enemy lines - a prisoner, we hope.`);
    else if (fate === 'wounded') narrative.push(`${name} came back wounded and has gone to hospital.`);
  }
}

/** What becomes of the pilot himself. Returns whether his career is over. */
function meetFate(d: Debrief, fate: PilotFate): boolean {
  const { p, narrative } = d;
  const name = `${p.firstName} ${p.lastName}`;
  const famous = p.fame >= 30;
  switch (fate) {
    case 'killed': {
      p.status = 'killed';
      const total = confirmedVictories(p);
      const day = formatLongDate(d.date, BRIEFING_LANG[p.nation]);
      const unit = d.squadron ? `, flying with ${d.squadron.name}` : '';
      const score = total ? `He had ${total} confirmed victor${total === 1 ? 'y' : 'ies'}.` : '';
      narrative.push(`${getRank(p.rankId)?.title ?? ''} ${name} was killed in action on ${day}${unit}. ${score}`.trim());
      if (famous) d.headline = `${p.lastName.toUpperCase()} KILLED IN ACTION`;
      return true;
    }
    case 'captured':
      p.status = 'captured';
      narrative.push(`Forced down behind the enemy lines, ${name} was taken prisoner. For him, the war is over.`);
      if (famous) d.headline = `${p.lastName.toUpperCase()} MISSING - BELIEVED PRISONER`;
      return true;
    case 'wounded':
      d.fame += 1;
      return goToHospital(d);
    case 'landed-elsewhere':
      narrative.push('You put down at another aerodrome and were returned to the squadron by tender the next morning.');
      return false;
    default:
      return false;
  }
}

/** Returns whether the wound ends his career. */
function goToHospital(d: Debrief): boolean {
  const { p, narrative } = d;
  const wounds = p.log.filter((l) => l.outcome === 'wounded').length + 1;
  const days = woundDays(d.rng);
  if (wounds >= 4 && days > 30) {
    p.status = 'retired';
    narrative.push('The doctors have spoken: your wounds will not allow you to fly again. You are invalided out of the service.');
    return true;
  }
  p.status = 'hospital';
  p.hospitalDays = days;
  d.days += days;
  narrative.push(
    days < 14
      ? `A flesh wound - ${days} days in hospital, then back to the squadron.`
      : `You were badly hurt and spend ${days} days in hospital before returning to duty.`,
  );
  return false;
}

/** Promotion, medals and his own colours, for a pilot who is still with us. */
function honour(d: Debrief, wounded: boolean): Pick<DebriefReport, 'promotion' | 'medals'> {
  const { p, narrative } = d;
  const promotion = checkPromotion(p);
  if (promotion) {
    p.rankId = promotion.toRankId;
    narrative.push(`You have been promoted to the rank of ${getRank(promotion.toRankId)?.title}.`);
  }
  const medals = checkMedals(p, d.date, wounded);
  for (const m of medals) {
    p.medals.push(m);
    p.fame = Math.min(100, p.fame + 3);
    const def = getMedal(m.medalId);
    narrative.push(`You have been awarded the ${def?.name}. ${m.citation}`);
    if (def && def.precedence >= 60) d.headline = `${def.name.toUpperCase()} FOR ${p.lastName.toUpperCase()}`;
  }
  // German pilots painted their machines freely; Allied aces less often.
  const threshold = p.nation === 'germany' ? 5 : 10;
  if (!p.personalLivery && confirmedVictories(p) >= threshold) {
    p.personalLivery = personalLivery(p, d.rng);
    narrative.push(
      p.nation === 'germany'
        ? 'The Staffelführer has given you leave to paint your machine in your own colours.'
        : "The CO turns a blind eye to the new paint on your machine's nose.",
    );
  }
  return { promotion, medals };
}

/** On to his next sortie, hearing of up to two aces history took meanwhile. */
function passTime({ p, date, days, narrative }: Debrief): void {
  const before = p.date;
  const next = addDays(date, days);
  p.date = next > ARMISTICE ? ARMISTICE : next;
  let heard = 0;
  for (const ace of ACES) {
    const { date: lostOn, kind, note } = ace.fate;
    if (!lostOn || lostOn <= before || lostOn > p.date || (kind !== 'killed' && kind !== 'captured')) continue;
    if (p.alteredAces?.[ace.id]) continue;
    if (++heard > 2) break;
    const source = NATION_SIDE[ace.nation] === p.side ? 'reached the mess' : 'came from across the lines';
    narrative.push(`News ${source}: ${aceNamesOn(ace, date).display} has been ${kind === 'killed' ? 'killed' : 'taken prisoner'}. ${note}`);
  }
}

function surviveTheWar(d: Debrief): void {
  d.p.status = 'war-over';
  d.narrative.push(
    "At eleven o'clock on the morning of 11 November 1918, the guns fell silent. The war is over - and you have survived it.",
  );
  d.headline ??= 'ARMISTICE SIGNED - THE WAR IS OVER';
}

/** His squadron may have moved, or been disbanded and he posted to another: returns that one's id. */
function followSquadron({ p, date, squadron, narrative }: Debrief): string | undefined {
  if (!squadron) return undefined;
  if (squadronActiveOn(squadron, p.date)) {
    const after = squadronBaseOn(squadron, p.date);
    if (squadronBaseOn(squadron, date).id !== after.id) narrative.push(`The squadron has moved to a new aerodrome at ${after.name}.`);
    return undefined;
  }
  const next = successorSquadron(squadron, p.date);
  if (!next) return undefined;
  p.squadronId = next.id;
  narrative.push(`${squadron.shortName} has been disbanded. You are posted to ${next.name} at ${squadronBaseOn(next, p.date).name}.`);
  return next.id;
}

function logEntry(
  { p, date, result }: Debrief,
  mission: MissionDefinition,
  fate: PilotFate,
  claims: readonly DebriefClaim[],
): LogbookEntry {
  const losses = result.friendlyLosses.length;
  const notes = [result.missionSuccess ? 'Mission successful.' : 'Mission failed.'];
  if (losses) notes.push(`${losses} squadron loss${losses > 1 ? 'es' : ''}.`);
  return {
    date,
    missionType: mission.type,
    missionTitle: mission.title,
    aircraftId: mission.flights.find((f) => f.role === 'player-flight')?.aircraftId ?? p.preferredAircraft ?? 'sopwith_camel',
    outcome: fate,
    claims: claims.length,
    confirmed: claims.filter((c) => c.confirmed).length,
    notes: notes.join(' '),
  };
}

function personalLivery(p: CareerPilot, rng: Rng): NonNullable<CareerPilot['personalLivery']> {
  const palette = ['#b01e1e', '#e3bf1c', '#1f3a8a', '#2e7d32', '#f2f2f2', '#161616', '#8a3fa0', '#e07b1a'];
  const c = rng.pick(palette);
  const aircraftId = p.preferredAircraft ?? p.log[p.log.length - 1]?.aircraftId ?? 'albatros_dv';
  const base = composeLivery({ aircraftId, nation: p.nation, date: p.date, squadronId: p.squadronId });
  // Only fuselage/tail/cowling/accent/marking are treated as personal (see missionGen personalOverrides).
  return p.nation === 'germany'
    ? { ...base, fuselage: c, tail: rng.chance(0.5) ? c : base.tail, marking: p.lastName[0] }
    : { ...base, cowling: c, accent: c, marking: p.lastName[0] };
}
