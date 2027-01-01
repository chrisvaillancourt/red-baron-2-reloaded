// Whole-flight equivalence for refactor-only changes in src/sim, src/ai and src/game (docs/ai.md
// "Refactor equivalence"). ai-equivalence records a few fights in full; this one flies missions
// of every type through SimCore (take-off, balloon and strafing runs, bomb runs, escort,
// landing, a player working a gun) and keeps only a digest of every step, so long flights stay
// cheap to compare. A flight runs until its mission ends or its time is up.
//
// Input: { suite: 'default' | 'all' } or { cases: [id, ...] }, plus optional
//   { detail: { case: id, from: <s>, to: <s> } } to record that window in full once a digest
//   differs. Each case's digests are cumulative, one every CHECKPOINT_S, so the first
//   differing path names the case and the window to ask for.
// Coverage (F-115): each suite declares the mission types, AI phases, landing stages, events
// and outcomes its flights must reach between them.
import { createHash } from 'node:crypto';
import { requireCoverage } from './coverage.mjs';

const CHECKPOINT_S = 10;
const SEED = 7000;

const quick = (extra) => ({
  type: 'dogfight',
  playerAircraft: 'sopwith_camel',
  enemyAircraft: 'fokker_dvii',
  wingmen: 2,
  enemyCount: 3,
  wingmanSkill: 'regular',
  enemySkill: 'veteran',
  altitudeM: 2000,
  startPosition: 'head-on',
  timeOfDay: 'midday',
  cloudCover: 0.4,
  date: '1918-06-01',
  ...extra,
});

// Literal pilots, as in mission-equivalence: createPilot reads Math.random and Date.now.
const pilot = (nation, side, date, squadronId, missionsFlown) => ({
  id: 'probe',
  firstName: 'Probe',
  lastName: nation,
  nation,
  side,
  difficulty: 'pilot',
  squadronId,
  rankId: 'r',
  date,
  status: 'active',
  hospitalDays: 0,
  missionsFlown,
  victories: [],
  unconfirmedClaims: 0,
  medals: [],
  log: [],
  fame: 0,
  rngSeed: 12345 + missionsFlown,
  createdAt: '',
  updatedAt: '',
});

const CASES = [
  { id: 'quick/dogfight/camel-dvii', quick: quick({ wingmen: 3, enemyCount: 8 }), seconds: 240 },
  {
    id: 'quick/dogfight/dr1-spad/dawn',
    quick: quick({ playerAircraft: 'fokker_dri', enemyAircraft: 'spad_xiii', timeOfDay: 'dawn', cloudCover: 0.7, enemySkill: 'ace' }),
    seconds: 240,
  },
  { id: 'quick/dogfight/bristol', quick: quick({ playerAircraft: 'bristol_f2b', enemyAircraft: 'albatros_dv' }), seconds: 180 },
  { id: 'quick/dogfight/human', quick: quick({ playerAircraft: 'se5a', enemyAircraft: 'fokker_dvii' }), human: true, seconds: 180 },
  // A hurt pilot makes for a cloud from 244 s; none of these flights gets inside one, so the
  // circle flown there (steerRefuge) is covered only by the unit tests.
  { id: 'quick/dogfight/refuge', quick: quick({ wingmen: 3, enemyCount: 4, cloudCover: 0.7 }), seed: 11, seconds: 330 },
  { id: 'quick/balloon', quick: quick({ type: 'balloon-attack' }), seconds: 420 },
  { id: 'quick/ground', quick: quick({ type: 'ground-attack' }), seconds: 420 },
  { id: 'quick/escort', quick: quick({ type: 'escort' }), seconds: 300 },
  { id: 'quick/intercept', quick: quick({ type: 'intercept', enemyAircraft: 'dh4', playerAircraft: 'fokker_dvii' }), seconds: 300 },
  { id: 'quick/bombing/dh4', quick: quick({ type: 'bombing', playerAircraft: 'dh4', escortCount: 2 }), seconds: 420 },
  {
    id: 'quick/bombing/gotha',
    quick: quick({ type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'se5a', escortCount: 1 }),
    seconds: 420,
  },
  {
    id: 'quick/bombing/gotha-gunner',
    quick: quick({ type: 'bombing', playerAircraft: 'gotha_gv', enemyAircraft: 'se5a' }),
    gunner: true,
    seconds: 180,
  },
  { id: 'career/rfc60/ground-start', pilot: pilot('britain', 'allied', '1917-04-20', 'rfc60', 2), onGround: true, seconds: 1500 },
  { id: 'career/jasta11/ground-start', pilot: pilot('germany', 'central', '1917-04-15', 'jasta11', 5), onGround: true, seconds: 1500 },
  // The mission types quick missions don't have; all but the patrol fly to the end of the mission.
  { id: 'career/jasta11/balloon-defence', pilot: pilot('germany', 'central', '1917-04-15', 'jasta11', 6), seconds: 1200 },
  { id: 'career/rfc60/patrol', pilot: pilot('britain', 'allied', '1917-04-20', 'rfc60', 0), seconds: 1200 },
  { id: 'career/rfc60/free-hunt', pilot: pilot('britain', 'allied', '1917-04-20', 'rfc60', 3), seconds: 900 },
  { id: 'career/spa103/airfield', pilot: pilot('france', 'allied', '1918-04-01', 'spa103', 10), seconds: 900 },
  // Heavier check before merging a large refactor; not part of the default suite.
  ...[1, 2, 3].flatMap((k) => [
    {
      id: `quick/dogfight/long/${k}`,
      quick: quick({ wingmen: 3, enemyCount: 6, enemySkill: k === 3 ? 'novice' : 'ace', cloudCover: 0.25 * k }),
      seed: SEED + k,
      seconds: 600,
      long: true,
    },
    {
      id: `quick/balloon/long/${k}`,
      quick: quick({ type: 'balloon-attack', startPosition: 'random' }),
      seed: SEED + k,
      seconds: 900,
      long: true,
    },
    {
      id: `quick/ground/long/${k}`,
      quick: quick({ type: 'ground-attack', startPosition: 'random' }),
      seed: SEED + k,
      seconds: 900,
      long: true,
    },
    {
      id: `quick/bombing/hp/${k}`,
      quick: quick({ type: 'bombing', playerAircraft: 'handley_page_o400', enemyCount: 4, escortCount: 2 }),
      seed: SEED + k,
      seconds: 900,
      long: true,
    },
    { id: `career/spa3/${k}`, pilot: pilot('france', 'allied', '1916-09-15', 'spa3', k), seconds: 1800, long: true },
    { id: `career/us94/${k}`, pilot: pilot('usa', 'allied', '1918-08-15', 'us94', k), seconds: 1800, long: true },
    { id: `career/ffa62/${k}`, pilot: pilot('germany', 'central', '1915-10-01', 'ffa62', k), onGround: true, seconds: 1800, long: true },
  ]),
];

/** The cases `input` asks for. It must ask for some: an accidental run takes minutes. */
function selectCases(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Input must select suite or cases');
  if (Object.keys(input).some((k) => !['suite', 'cases', 'detail'].includes(k)))
    throw new Error('Only suite, cases and detail are supported');
  if ((input.suite === undefined) === (input.cases === undefined)) throw new Error('Select suite OR cases');
  if (input.suite !== undefined && !['default', 'all'].includes(input.suite)) throw new Error('suite must be default or all');
  if (input.cases && input.cases.some((id) => !CASES.some((c) => c.id === id))) throw new Error('Unknown case');
  const selected = CASES.filter((c) => (input.cases ? input.cases.includes(c.id) : input.suite === 'all' || !c.long));
  if (!selected.length) throw new Error('Selection contains no cases');
  return selected;
}

export default async function flightEquivalence({ load, input }) {
  const { SimCore } = await load('src/game/simCore.ts');
  const { headlessModules } = await load('src/game/autoplay.ts');
  const { buildQuickMission } = await load('src/campaign/quickMission.ts');
  const { generateCareerMission } = await load('src/campaign/missionGen.ts');
  const { DEFAULT_SETTINGS } = await load('src/core/settings.ts');
  const { HUMAN_PILOT } = await load('src/ai/humanAim.ts');
  const { getAIPilot } = await load('src/ai/index.ts');
  const { getStationAim, SIM_DT } = await load('src/sim/index.ts');
  const { crewStations } = await load('src/data/crew.ts');

  const selected = selectCases(input);
  const reached = {};
  const count = (key) => {
    reached[key] = (reached[key] ?? 0) + 1;
  };

  /** Everything a refactor could disturb in one aircraft, as numbers and words. */
  function observe(ac, ctl) {
    const s = ac.state;
    const c = ac.controls;
    const d = ac.damage;
    const numbers = [
      ac.id,
      ...s.position,
      ...s.velocity,
      ...s.orientation,
      ...s.angularVelocity,
      s.airspeed,
      s.altitude,
      s.heightAboveGround,
      s.aoa,
      s.sideslip,
      s.gLoad,
      s.engineRpm,
      s.fuelL,
      +s.onGround,
      +s.stalled,
      c.pitch,
      c.roll,
      c.yaw,
      c.throttle,
      +c.blip,
      +c.fireGuns,
      +c.clearJam,
      +!!c.releaseBomb,
      ...Object.values(d.zones),
      +d.onFire,
      +d.smoking,
      +d.fuelLeak,
      +d.engineDead,
      +d.pilotWounded,
      +d.pilotKilled,
      +d.structuralFailure,
      +d.destroyed,
      d.lastAttackerId ?? -1,
      ...(d.crewWounds ?? []),
      ...(d.engines ?? []),
      ...(ac.bombs ?? []),
      ...ac.guns.flatMap((g) => [g.roundsLeft, g.sparesLeft, +g.jammed, g.jamClearProgress, g.heat, g.cooldown, g.reloading]),
    ];
    for (const st of crewStations(ac.spec)) {
      const aim = getStationAim(ac, st.id);
      if (aim) numbers.push(...aim);
    }
    if (ctl) numbers.push(ctl.targetId ?? -1, ...Object.values(ctl.stats ?? {}));
    return { numbers, words: `${ac.outcome}|${ctl?.debugState ?? ''}|${ctl?.landingStage ?? ''}|${ctl?.homeReason ?? ''}` };
  }

  /** Balloons and ground targets: what guns, bombs and flak do to them. */
  function observeTargets({ balloons, groundTargets }) {
    return [
      ...balloons.flatMap((b) => [b.id, ...b.position, b.health, +b.burning, +b.destroyed, +b.observerBailed]),
      ...groundTargets.flatMap((g) => [g.id, ...g.position, g.health, +g.destroyed]),
    ];
  }

  function plainEvent(e) {
    return JSON.stringify(e, (_k, v) => (v === undefined ? null : v?.isVector3 ? [v.x, v.y, v.z] : v));
  }

  const flights = [];
  let detail = null;
  for (const c of selected) {
    const mission = c.quick
      ? buildQuickMission(c.quick, c.seed ?? SEED)
      : generateCareerMission(c.pilot, undefined, { startOnGround: !!c.onGround });
    count(`mission:${mission.type}`);
    const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism, {
      aiPlayer: !c.gunner,
      ...(c.human ? { humanPlayer: HUMAN_PILOT } : {}),
    });
    const window = input.detail?.case === c.id ? input.detail : null;
    const seen = window ? [] : null;
    const hash = createHash('sha256');
    const events = [];
    const unsubscribe = core.bus.onAny((e) => {
      events.push(plainEvent(e));
      count(e.type);
      if (e.type === 'gun-fired' && c.gunner && e.shooterId === core.world.player?.id) count('player-gun');
      if (e.type === 'aircraft-destroyed') count(`outcome:${e.outcome}`);
    });
    if (c.gunner && !core.setPlayerStation(mission.flights.flatMap((f) => f.members).find((m) => m.isPlayer)?.station ?? 'dorsal')) {
      throw new Error(`${c.id}: the player's type has no such station`);
    }
    /** By time, zero-padded: flights that end apart still name the first window that differs. */
    const checkpoints = {};
    const phases = new Map();
    const stages = new Map();
    const steps = Math.round(c.seconds / SIM_DT);
    const perCheckpoint = Math.round(CHECKPOINT_S / SIM_DT);
    let step = 0;
    try {
      while (step < steps && !core.director.ended) {
        const si = core.world.player?.stationInputs;
        if (si) {
          // A steady sweep astern with the trigger held in bursts: the player's gun, his arcs and the AI at the others.
          const t = step * SIM_DT;
          si.aim
            .set(Math.sin(t * 0.7) * 0.5, 0.15 * Math.sin(t * 0.31), 1)
            .normalize()
            .applyQuaternion(core.world.player.state.orientation);
          si.fire = step % 240 < 120;
          si.releaseBomb = step % 1200 === 0;
        }
        core.step(SIM_DT);
        step++;
        const now = [];
        for (const ac of core.world.aircraft) {
          const ctl = getAIPilot(ac);
          const o = observe(ac, ctl);
          hash.update(new Float64Array(o.numbers));
          hash.update(o.words);
          if (ctl && phases.get(ac.id) !== ctl.phase) {
            phases.set(ac.id, ctl.phase);
            count(`phase:${ctl.phase}`);
          }
          if (ctl?.landingStage && stages.get(ac.id) !== ctl.landingStage) {
            stages.set(ac.id, ctl.landingStage);
            count(`landing:${ctl.landingStage}`);
          }
          if (ctl && ctl.debugState.includes('recover')) reached['recovering-ticks'] = (reached['recovering-ticks'] ?? 0) + 1;
          if (seen) now.push([ac.id, o.words, ...o.numbers]);
        }
        const bullets = new Float64Array(core.combat.bullets.flatMap((b) => [...b.position, ...b.velocity]));
        hash.update(bullets);
        hash.update(new Float64Array((core.combat.bombs ?? []).flatMap((b) => [...b.position, ...b.velocity])));
        const targets = new Float64Array(observeTargets(core.world));
        hash.update(targets);
        for (const e of events) hash.update(e);
        if (seen && step * SIM_DT >= window.from && step * SIM_DT <= window.to)
          seen.push({ step, aircraft: now, bullets: [...bullets], targets: [...targets], events: [...events] });
        events.length = 0;
        if (step % perCheckpoint === 0)
          checkpoints[String(Math.round(step * SIM_DT)).padStart(4, '0')] = hash.copy().digest('hex').slice(0, 16);
      }
      count('flights');
      if (core.director.ended) count('ended');
      const result = plainEvent(core.director.buildResult());
      hash.update(result);
      flights.push({ id: c.id, checkpoints, steps: step, ended: core.director.ended, digest: hash.digest('hex'), result });
      if (seen) detail = { case: c.id, steps: seen };
    } finally {
      unsubscribe();
      core.dispose();
    }
  }

  // Floors near half the counts of 2026-12-30 or below; a hand-picked case list covers only itself.
  const minimums = input.cases
    ? { flights: selected.length }
    : {
        ...Object.fromEntries(
          [
            'dogfight',
            'patrol',
            'free-hunt',
            'escort',
            'intercept',
            'balloon-attack',
            'balloon-defense',
            'ground-attack',
            'airfield-attack',
            'bombing',
          ].map((t) => [`mission:${t}`, 1]),
        ),
        ended: 3,
        'objective-complete': 3,
        'player-gun': 200,
        'outcome:shot-down': 4,
        'outcome:crashed': 2,
        'landing:pattern': 4,
        'landing:final': 4,
        'landing:flare': 2,
        'landing:rollout': 2,
        'landing:stopped': 2,
        'phase:takeoff': 4,
        'phase:mission': 20,
        'phase:formation': 20,
        'phase:patrol': 4,
        'phase:engage': 100,
        'phase:extend': 40,
        'phase:defend': 60,
        'phase:escort': 1,
        'phase:attack-balloon': 1,
        'phase:attack-ground': 1,
        'phase:bomb-run': 2,
        'phase:rtb': 8,
        'phase:landing': 2,
        'phase:landed': 1,
        'recovering-ticks': 500,
        'gun-fired': 2000,
        'bullet-hit': 100,
        'aircraft-destroyed': 8,
        'balloon-destroyed': 1,
        'ground-destroyed': 1,
        'bomb-exploded': 8,
        'flak-burst': 30,
        'fire-started': 1,
        'gun-jammed': 2,
      };
  return {
    schema: 'flight-equivalence/1',
    flights,
    ...(detail ? { detail } : {}),
    tally: requireCoverage('flight-equivalence', { flights: { counts: reached, minimums } }),
  };
}
