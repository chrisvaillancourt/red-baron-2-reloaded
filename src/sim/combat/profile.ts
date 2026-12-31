/** What combat works out once per aircraft type: its guns, its crew's posts and its hit boxes. */
import { Vector3 } from 'three';
import type { AircraftSpec, CrewStation, GunMount, GunSpec } from '../../core/types';
import { GUNS } from '../../data/aircraft';
import { crewStations } from '../../data/crew';
import { G } from '../atmosphere';
import { getHitModel, type AircraftHitModel } from '../hitboxes';

export interface CombatProfile {
  readonly hit: AircraftHitModel;
  /** One per gun of the spec. */
  readonly guns: readonly GunProfile[];
  /** One per crew member after the pilot, whether or not he has a gun. */
  readonly crew: readonly CrewPost[];
  /** How many of them have one. */
  readonly armedCrew: number;
  /** The station with the bombsight, if any. */
  readonly bombStation: CrewStation | undefined;
}

export interface GunProfile {
  readonly mount: GunMount;
  readonly gun: GunSpec;
  /** Seconds between rounds. */
  readonly interval: number;
  /** A fixed gun's line of fire (body frame, unit); null for a flexible gun. */
  readonly line: Vector3 | null;
}

/** One crew member's stations. Those that share a crew index are one man's. */
export interface CrewPost {
  readonly crewIndex: number;
  /**
   * Each with its flexible guns (indices into `spec.guns`): the `armed` stations first, so he
   * starts at a gun, then any without guns (a bombsight), where only the player puts him.
   */
  readonly stations: readonly { readonly station: CrewStation; readonly guns: readonly number[] }[];
  readonly armed: number;
}

const CONVERGENCE = 150;

const cache = new WeakMap<AircraftSpec, CombatProfile>();

/** Cached by spec identity, like the hit model; treat the result as immutable. */
export function getCombatProfile(spec: AircraftSpec): CombatProfile {
  let p = cache.get(spec);
  if (!p) {
    const crew = crewPosts(spec);
    p = {
      hit: getHitModel(spec),
      guns: spec.guns.map(gunProfile),
      crew,
      armedCrew: crew.filter((m) => m.armed > 0).length,
      bombStation: crewStations(spec).find((st) => st.bombAimer),
    };
    cache.set(spec, p);
  }
  return p;
}

function gunProfile(mount: GunMount): GunProfile {
  const gun = GUNS[mount.type];
  const rpm = mount.mount === 'fixed-synchronized' ? gun.rpmSynchronized : gun.rpmFree;
  return { mount, gun, interval: 60 / rpm, line: mount.mount === 'flexible' ? null : fixedLine(mount, gun) };
}

/** Converge on the sight line (eye ~0.8 m above CG) at CONVERGENCE metres, with drop allowance. */
function fixedLine(mount: GunMount, gun: GunSpec): Vector3 {
  const [x, y, z] = mount.position;
  const drop = 0.5 * G * (CONVERGENCE / gun.muzzleVelocity) ** 2;
  return new Vector3(-x, 0.8 + drop - y, -CONVERGENCE - z).normalize();
}

function crewPosts(spec: AircraftSpec): CrewPost[] {
  const byMan = new Map<number, { armed: CrewPost['stations'][number][]; gunless: CrewPost['stations'][number][] }>();
  for (const station of crewStations(spec)) {
    if (station.crewIndex === 0) continue;
    let man = byMan.get(station.crewIndex);
    if (!man) byMan.set(station.crewIndex, (man = { armed: [], gunless: [] }));
    const guns = station.guns.filter((i) => spec.guns[i]?.mount === 'flexible');
    (guns.length > 0 ? man.armed : man.gunless).push({ station, guns });
  }
  return [...byMan].map(([crewIndex, { armed, gunless }]) => ({ crewIndex, stations: [...armed, ...gunless], armed: armed.length }));
}
