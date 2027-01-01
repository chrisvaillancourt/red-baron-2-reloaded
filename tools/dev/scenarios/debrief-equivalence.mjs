// Career debrief equivalence: whole careers of made-up results, comparing every report, the pilot's
// standing after it and the whole pilot at the end of the career. Run it against a baseline checkout before and after a change to src/campaign/debrief.ts
// that should change nothing. The debrief draws from one seeded stream, so a draw added, removed or
// moved shows up.
//
// Input: { careers?: number (default 24 per posting), seed?: number (default 12345) }.
// Coverage (F-115): each way a flight can end, and each thing a debrief can announce.
import { requireCoverage } from './coverage.mjs';

// The defaults fly 312 careers, 5,088 sorties in all (2026-12-31). Floors sit near half or below.
const MINIMUMS = {
  sorties: 2000,
  returned: 1000,
  wounded: 200,
  'landed-elsewhere': 100,
  killed: 40,
  captured: 40,
  aborted: 50,
  'landed-enemy': 15,
  confirmed: 1000,
  unconfirmed: 300,
  'ace-beaten': 40,
  'ace-lost': 40,
  'mate-lost': 200,
  promotion: 100,
  medal: 100,
  headline: 100,
  livery: 40,
  transfer: 3,
  moved: 20,
  news: 100,
  retired: 5,
  'war-over': 10,
};

const POSTINGS = [
  ['germany', '1915-10-01', 'ffa62'],
  ['germany', '1916-07-20', 'ffa62'], // Disbanded at the end of August, so its pilots are posted elsewhere.
  ['germany', '1917-04-15', 'jasta11'],
  ['germany', '1918-05-10', 'jasta2'],
  ['britain', '1916-07-10', 'rfc24'],
  ['britain', '1917-04-20', 'rfc60'],
  ['britain', '1917-10-01', 'rnas10'],
  ['britain', '1918-06-15', 'rfc48'],
  ['france', '1916-09-15', 'spa3'],
  ['france', '1918-04-01', 'spa103'],
  ['usa', '1918-08-15', 'us94'],
  ['usa', '1918-09-20', 'us148'],
  ['usa', '1918-10-20', 'us94'],
];
const DIFFICULTIES = ['recruit', 'pilot', 'ace'];
const SIDE = { germany: 'central', britain: 'allied', france: 'allied', usa: 'allied' };
const MAX_SORTIES = 60;
const FATES = [
  ['returned', 80],
  ['wounded', 9],
  ['landed-elsewhere', 6],
  ['killed', 2],
  ['captured', 2],
];

// A literal pilot: CareerService.createPilot reads Math.random and Date.now.
function pilot(nation, date, squadronId, difficulty, rankId, rngSeed) {
  return {
    id: 'probe',
    firstName: 'Probe',
    lastName: nation,
    nation,
    side: SIDE[nation],
    difficulty,
    squadronId,
    rankId,
    date,
    status: 'active',
    hospitalDays: 0,
    missionsFlown: 0,
    victories: [],
    unconfirmedClaims: 0,
    medals: [],
    log: [],
    fame: 0,
    rngSeed,
    createdAt: '',
    updatedAt: '',
  };
}

/** A result with a bit of everything in it, from a stream of its own. */
function inventResult(mission, rng, aces) {
  const own = mission.flights[0];
  const enemies = mission.flights.filter((f) => f.side !== own.side);
  const claims = [];
  for (let i = rng.int(0, 3); i > 0 && enemies.length; i--) {
    const f = rng.pick(enemies);
    const member = rng.pick(f.members);
    const ace = member.aceId ?? (rng.chance(0.06) ? rng.pick(aces.filter((a) => SIDE[a.nation] === f.side)).id : undefined);
    claims.push({
      time: 100 * i,
      victimAircraftId: f.aircraftId,
      victimName: member.pilotName ?? 'unknown',
      victimAceId: ace,
      victimSide: f.side,
      x: f.start.x + rng.range(-9000, 9000),
      z: f.start.z + rng.range(-9000, 9000),
      witnessed: rng.chance(0.5),
      shared: rng.chance(0.1),
    });
  }
  if (rng.chance(0.15)) {
    claims.push({
      time: 500,
      victimAircraftId: rng.chance(0.7) ? 'balloon' : 'supply-dump',
      victimName: 'Target',
      victimSide: enemies[0]?.side ?? 'central',
      x: own.start.x,
      z: own.start.z,
      witnessed: true,
      shared: false,
    });
  }
  const fate = () =>
    rng.weighted([
      ['killed', 4],
      ['captured', 2],
      ['wounded', 2],
      ['returned', 1],
    ]);
  const friendlyLosses = own.members
    .filter((m) => !m.isPlayer && rng.chance(0.12))
    .map((m) => ({ name: m.pilotName ?? 'a wingman', aceId: m.aceId, fate: fate() }));
  const acesDown = rng.chance(0.08)
    ? [rng.pick(aces), rng.pick(aces)].map((a) => ({ aceId: a.id, side: SIDE[a.nation], fate: fate() }))
    : undefined;
  const aborted = rng.chance(0.05);
  const playerFate = rng.weighted(FATES);
  return {
    missionId: mission.id,
    playerFate,
    playerOutcome: playerFate === 'returned' && rng.chance(0.01) ? 'landed-enemy' : 'landed-friendly',
    endedByPlayer: rng.chance(0.5),
    claims,
    objectives: [],
    missionSuccess: !aborted && rng.chance(0.6),
    friendlyLosses,
    enemyLosses: claims.length,
    flightTimeS: 1200,
    roundsFired: 300,
    hits: 20,
    wingmanClaims: [],
    aborted,
    acesDown,
  };
}

function tally(counts, report, pilotNow, before, result) {
  const add = (key, n = 1) => (counts[key] = (counts[key] ?? 0) + n);
  const says = (text) => report.narrative.some((line) => line.includes(text));
  add('sorties');
  add(report.pilotFate);
  if (result.aborted) add('aborted');
  if (result.playerOutcome === 'landed-enemy') add('landed-enemy');
  for (const c of report.claims) add(c.confirmed ? 'confirmed' : 'unconfirmed');
  if (report.claims.some((c) => c.confirmed && c.victimAceId)) add('ace-beaten');
  if (result.friendlyLosses.some((l) => l.aceId) || result.acesDown) add('ace-lost');
  if (result.friendlyLosses.some((l) => !l.aceId)) add('mate-lost');
  if (report.promotion) add('promotion');
  add('medal', report.medals.length);
  if (report.newspaperHeadline) add('headline');
  if (pilotNow.personalLivery && !before.livery) add('livery');
  if (report.transferToSquadronId) add('transfer');
  if (says('new aerodrome')) add('moved');
  if (says('News ')) add('news');
  if (pilotNow.status === 'retired' || pilotNow.status === 'war-over') add(pilotNow.status);
}

// The probe rejects undefined as lossy JSON.
const encode = (v) => JSON.parse(JSON.stringify(v, (_, x) => (x === undefined ? { $undefined: true } : x)));

export default async function debriefEquivalence({ load, input }) {
  const { careers = 24, seed = 12345 } = input ?? {};
  const { applyResult } = await load('src/campaign/debrief.ts');
  const { generateCareerMission } = await load('src/campaign/missionGen.ts');
  const { Rng, seedFrom } = await load('src/campaign/rng.ts');
  const { startRank } = await load('src/data/ranks.ts');
  const { ACES } = await load('src/data/aces.ts');
  const counts = {};
  const cases = [];
  for (const [nation, date, squadronId] of POSTINGS) {
    for (let i = 0; i < careers; i++) {
      const difficulty = DIFFICULTIES[i % DIFFICULTIES.length];
      const p = pilot(nation, date, squadronId, difficulty, startRank(nation).id, seedFrom(seed, nation, date, i));
      const rng = new Rng(seedFrom(seed, 'results', nation, date, i));
      const sorties = [];
      while (sorties.length < MAX_SORTIES) {
        if (p.status === 'hospital') {
          p.status = 'active';
          p.hospitalDays = 0;
        }
        if (p.status !== 'active') break;
        const mission = generateCareerMission(p);
        const result = inventResult(mission, rng, ACES);
        const before = { livery: p.personalLivery };
        const report = applyResult(p, mission, result);
        p.updatedAt = '';
        tally(counts, report, p, before, result);
        const { fame, status, hospitalDays, rankId } = p;
        sorties.push(encode({ report, fame, status, hospitalDays, rankId, date: p.date, squadronId: p.squadronId }));
      }
      cases.push({ id: `${nation}/${date}/${squadronId}/${i}`, sorties, pilot: encode(p) });
    }
  }
  return { cases, tally: requireCoverage('debrief-equivalence', { careers: { counts, minimums: MINIMUMS } }) };
}
