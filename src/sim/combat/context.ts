/** What the parts of the combat system share: the event bus, the random source, the step's time and per-aircraft memory. */
import type { EventBus } from '../../core/interfaces';
import type { AircraftEntity, AircraftOutcome, AircraftSpec, CrewStation, RealismSettings } from '../../core/types';
import { crewStations } from '../../data/crew';
import type { Rng } from '../rng';

export interface CombatContext {
  readonly bus: EventBus;
  readonly rng: Rng;
  readonly realism: () => RealismSettings;
  /** Mission time of the current step, s. */
  now: number;
  /** What combat remembers about an aircraft, set up the first time it asks. */
  mem(ac: AircraftEntity): CombatMemory;
}

export interface CombatMemory {
  roundCount: number[];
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
  /** One entry per crew member after the pilot: an AI gunner if he has guns. */
  gunners: GunnerMem[];
  armedGunners: number;
  /** Last step's bomb-release inputs, for the rising edge. */
  prevReleaseControls: boolean;
  prevReleaseStation: boolean;
  flakTimer: number;
  groundFireTimer: number;
  outOfAmmoReported: boolean[];
}

/** One crew member at the flexible guns: his stations, target and burst rhythm. */
export interface GunnerMem {
  crewIndex: number;
  /**
   * His stations, each with its flexible guns (indices into `spec.guns`): the `armed` ones
   * first, then any without guns (a bombsight), where only the player puts him.
   */
  stations: { station: CrewStation; guns: number[] }[];
  armed: number;
  /** The station he is at now. */
  active: number;
  /** Seconds left moving between stations; he can't fire meanwhile. */
  switching: number;
  autoTarget: number | null;
  retarget: number;
  burst: number;
  pause: number;
}

/** One AI gunner per crew member who works flexible guns (not the pilot), from crewStations(). */
function buildGunners(spec: AircraftSpec): GunnerMem[] {
  const out: GunnerMem[] = [];
  for (const station of crewStations(spec)) {
    if (station.crewIndex === 0) continue;
    const guns = station.guns.filter((i) => spec.guns[i]?.mount === 'flexible');
    let g = out.find((x) => x.crewIndex === station.crewIndex);
    if (!g) out.push((g = { crewIndex: station.crewIndex, stations: [], armed: 0, active: 0, switching: 0, autoTarget: null, retarget: 0, burst: 0, pause: 0 }));
    // Armed stations first, so the man starts at a gun; gunless ones (a bombsight) after them.
    if (guns.length > 0) g.stations.splice(g.armed++, 0, { station, guns });
    else g.stations.push({ station, guns });
  }
  // A man with no gun at all (a dedicated bomb aimer) is still tracked, for his hit box.
  return out;
}

/** Still in the fight: a live pilot, not lost, landed or otherwise out of play. */
export function inFight(ac: AircraftEntity): boolean {
  return !ac.damage.destroyed && !ac.damage.pilotKilled && ac.outcome === null;
}

/** Can this crew member work his guns? Explicit stations: his `crewWounds`; else the `gunner` zone. */
export function gunnerFit(ac: AircraftEntity, m: CombatMemory, g: GunnerMem): boolean {
  const cw = ac.spec.crewStations ? ac.damage.crewWounds : undefined;
  if (cw) return (cw[g.crewIndex] ?? 0) < 1;
  return ac.spec.geometry.crew >= 2 && !m.gunnerKilled && ac.damage.zones.gunner < 1;
}

export function createCombatContext(bus: EventBus, realism: () => RealismSettings, rng: Rng): CombatContext {
  const memory = new WeakMap<AircraftEntity, CombatMemory>();

  function mem(ac: AircraftEntity): CombatMemory {
    let m = memory.get(ac);
    if (!m) {
      m = {
        roundCount: ac.spec.guns.map(() => 0),
        lastHitTime: -Infinity,
        reported: ac.damage.destroyed,
        prevOutcome: ac.outcome,
        prevEngineDead: ac.damage.engineDead,
        engineDamagedReported: false,
        impactReported: false,
        fireTime: 0,
        burnLimit: 8 + rng() * 12,
        gunnerKilled: false,
        gunners: [],
        armedGunners: 0,
        prevReleaseControls: false,
        prevReleaseStation: false,
        flakTimer: 2 + rng() * 4,
        groundFireTimer: 1,
        outOfAmmoReported: ac.spec.guns.map(() => false),
      };
      m.gunners = buildGunners(ac.spec);
      m.armedGunners = m.gunners.filter((g) => g.armed > 0).length;
      memory.set(ac, m);
      if (ac.spec.crewStations && !ac.damage.crewWounds) ac.damage.crewWounds = new Array(ac.spec.geometry.crew).fill(0);
      const engines = ac.spec.performance.engineCount ?? 1;
      if (engines > 1 && !ac.damage.engines) ac.damage.engines = new Array(engines).fill(ac.damage.zones.engine);
    }
    return m;
  }

  return { bus, rng, realism, now: 0, mem };
}
