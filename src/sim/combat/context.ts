/** What the parts of the combat system share: the event bus, the random source, the step's time and a record per aircraft. */
import type { EventBus } from '../../core/interfaces';
import type { AircraftEntity, AircraftOutcome, RealismSettings } from '../../core/types';
import type { Rng } from '../rng';
import { getCombatProfile, type CombatProfile, type CrewPost } from './profile';

export interface CombatContext {
  readonly bus: EventBus;
  readonly rng: Rng;
  readonly realism: () => RealismSettings;
  /** Mission time of the current step, s. */
  now: number;
  /**
   * The aircraft's combat record. The first call for an aircraft sets it up and draws from
   * `rng`, so when that happens is part of a flight's outcome.
   */
  combatant(ac: AircraftEntity): Combatant;
}

/** An aircraft and what combat remembers about it from step to step. */
export interface Combatant {
  readonly ac: AircraftEntity;
  /** Of `ac.spec`, which never changes once the aircraft flies. */
  readonly profile: CombatProfile;
  roundCount: number[];
  outOfAmmoReported: boolean[];
  lastHitTime: number;
  reported: boolean; // aircraft-destroyed emitted
  prevOutcome: AircraftOutcome | null;
  prevEngineDead: boolean;
  engineDamagedReported: boolean;
  impactReported: boolean;
  fireTime: number;
  burnLimit: number;
  /** The rear crew of a type without explicit stations is dead (its `gunner` zone). */
  gunnerKilled: boolean;
  /** One per `profile.crew` member: an AI gunner if he has guns. */
  readonly gunners: Gunner[];
  /** Last step's bomb-release inputs, for the rising edge. */
  prevReleaseControls: boolean;
  prevReleaseStation: boolean;
  flakTimer: number;
  groundFireTimer: number;
}

/** One crew member at the flexible guns: where he is, his target and his burst rhythm. */
export interface Gunner {
  readonly post: CrewPost;
  /** The station he is at now (index into `post.stations`). */
  active: number;
  /** Seconds left moving between stations; he can't fire meanwhile. */
  switching: number;
  autoTarget: number | null;
  retarget: number;
  burst: number;
  pause: number;
}

/** Still in the fight: a live pilot, not lost, landed or otherwise out of play. */
export function inFight(ac: AircraftEntity): boolean {
  return !ac.damage.destroyed && !ac.damage.pilotKilled && ac.outcome === null;
}

/** Can this crew member work his guns? Explicit stations: his `crewWounds`; else the `gunner` zone. */
export function gunnerFit(c: Combatant, g: Gunner): boolean {
  const { spec, damage } = c.ac;
  const cw = spec.crewStations ? damage.crewWounds : undefined;
  if (cw) return (cw[g.post.crewIndex] ?? 0) < 1;
  return spec.geometry.crew >= 2 && !c.gunnerKilled && damage.zones.gunner < 1;
}

export function createCombatContext(bus: EventBus, realism: () => RealismSettings, rng: Rng): CombatContext {
  const combatants = new WeakMap<AircraftEntity, Combatant>();

  function combatant(ac: AircraftEntity): Combatant {
    let c = combatants.get(ac);
    if (!c) {
      const { spec, damage } = ac;
      const profile = getCombatProfile(spec);
      c = {
        ac,
        profile,
        roundCount: spec.guns.map(() => 0),
        outOfAmmoReported: spec.guns.map(() => false),
        lastHitTime: -Infinity,
        reported: damage.destroyed,
        prevOutcome: ac.outcome,
        prevEngineDead: damage.engineDead,
        engineDamagedReported: false,
        impactReported: false,
        fireTime: 0,
        burnLimit: 8 + rng() * 12,
        gunnerKilled: false,
        gunners: profile.crew.map((post) => ({ post, active: 0, switching: 0, autoTarget: null, retarget: 0, burst: 0, pause: 0 })),
        prevReleaseControls: false,
        prevReleaseStation: false,
        flakTimer: 2 + rng() * 4,
        groundFireTimer: 1,
      };
      combatants.set(ac, c);
      if (spec.crewStations && !damage.crewWounds) damage.crewWounds = new Array(spec.geometry.crew).fill(0);
      const engines = spec.performance.engineCount ?? 1;
      if (engines > 1 && !damage.engines) damage.engines = new Array(engines).fill(damage.zones.engine);
    }
    return c;
  }

  return { bus, rng, realism, now: 0, combatant };
}
