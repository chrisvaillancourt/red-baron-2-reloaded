/**
 * Gunners at the flexible guns (docs/sim.md "Gunners"): their targets and field of fire, the AI
 * gunner's aim and bursts, and the player's gun when he works a station.
 */
import { Quaternion, Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, AircraftSpec, CrewStation, CrewStationId, FireArc, SkillLevel, StationInputs } from '../../core/types';
import { GUNS } from '../../data/aircraft';
import { crewStations, inFireArcs, stationForGun } from '../../data/crew';
import { G } from '../atmosphere';
import { mountWorldPosition } from './bullets';
import { gunnerFit, inFight, type CombatContext, type GunnerMem } from './context';
import type { Guns } from './guns';

interface GunnerAssignment {
  /** Every AI gunner's target, or null for each to pick his own. */
  all: number | null;
  /** Per-station overrides (setGunnerTarget's third argument). */
  stations: Map<CrewStationId, number>;
}

const gunnerTargets = new WeakMap<AircraftEntity, GunnerAssignment>();

/**
 * Assign the AI gunners' target (entity id), or null to let each gunner pick the
 * nearest threat automatically. Without `station` this assigns every gunner and clears
 * any per-station assignment; with it, only the gunner at that station (null clears the
 * override, so he follows the aircraft-wide target again). Gunners always hold fire at
 * friendlies.
 */
export function setGunnerTarget(ac: AircraftEntity, targetId: number | null, station?: CrewStationId): void {
  let a = gunnerTargets.get(ac);
  if (!a) gunnerTargets.set(ac, (a = { all: null, stations: new Map() }));
  if (station === undefined) {
    a.all = targetId;
    a.stations.clear();
  } else if (targetId === null) a.stations.delete(station);
  else a.stations.set(station, targetId);
}

/** The assigned target: the station's own when given and set, else the aircraft-wide one. Null means automatic. */
export function getGunnerTarget(ac: AircraftEntity, station?: CrewStationId): number | null {
  const a = gunnerTargets.get(ac);
  if (!a) return null;
  if (station !== undefined) return a.stations.get(station) ?? a.all;
  return a.all;
}

const stationAims = new WeakMap<AircraftEntity, Map<CrewStationId, Vector3>>();

/**
 * World direction (unit) the guns at `station` are laid on this step: the AI gunner's
 * firing solution while he has a target in his arcs, or the player's aim at his station.
 * Null while the station is idle. For the renderer's `setStationAim` and the HUD.
 */
export function getStationAim(ac: AircraftEntity, station: CrewStationId): Vector3 | null {
  return stationAims.get(ac)?.get(station) ?? null;
}

function setStationAim(ac: AircraftEntity, station: CrewStationId, dir: Vector3 | null) {
  let m = stationAims.get(ac);
  if (!dir) {
    m?.delete(station);
    return;
  }
  if (!m) stationAims.set(ac, (m = new Map()));
  const v = m.get(station);
  if (v) v.copy(dir);
  else m.set(station, dir.clone());
}

const _bodyDir = new Vector3();
const _toBody = new Quaternion();
const _muzzle = new Vector3();

const mountArcCache = new WeakMap<AircraftSpec, readonly (readonly FireArc[])[]>();

/** The field of fire of a gun: its station's arcs (none for a fixed gun). */
function mountArcs(spec: AircraftSpec, mountIndex: number): readonly FireArc[] {
  let c = mountArcCache.get(spec);
  if (!c) {
    c = spec.guns.map((_, i) => stationForGun(spec, i)?.arcs ?? []);
    mountArcCache.set(spec, c);
  }
  return c[mountIndex] ?? [];
}

/** Is a world direction inside the arcs, in the aircraft's body frame? */
function inArcsWorld(ac: AircraftEntity, arcs: readonly FireArc[], dirWorld: Vector3): boolean {
  if (arcs.length === 0) return false;
  _toBody.copy(ac.state.orientation).invert();
  const d = _bodyDir.copy(dirWorld).applyQuaternion(_toBody);
  return inFireArcs(arcs, d.x, d.y, d.z);
}

/**
 * Direction (world, unit) a flexible gun must point to hit a stationary point,
 * and whether that direction is inside the gun's field of fire (its crew station's
 * arcs, `crewStations(spec)`). For moving targets pass the lead-corrected intercept point.
 */
export function aimFlexibleGun(
  ac: AircraftEntity,
  mountIndex: number,
  targetWorldPos: Vector3,
  out = new Vector3(),
): { inArc: boolean; direction: Vector3 } {
  return { inArc: layFlexibleGun(ac, mountIndex, targetWorldPos, out), direction: out };
}

/** `aimFlexibleGun` without the result object: writes the direction to `out`, returns whether it is in the arcs. */
function layFlexibleGun(ac: AircraftEntity, mountIndex: number, targetWorldPos: Vector3, out: Vector3): boolean {
  const m = ac.spec.guns[mountIndex];
  out.copy(targetWorldPos).sub(mountWorldPosition(ac, m, _muzzle));
  const dist = out.length();
  // Compensate for drop over the flight time.
  const tFlight = dist / GUNS[m.type].muzzleVelocity;
  out.y += 0.5 * G * tFlight * tFlight;
  out.normalize();
  return inArcsWorld(ac, mountArcs(ac.spec, mountIndex), out);
}

// Flexible guns on a pitching, weaving two-seater: coarser than a pilot's fixed guns
// (DECISIONS.md "Rear gunners are less accurate").
const GUNNER_ERROR: Record<SkillLevel, number> = { novice: 0.045, regular: 0.03, veteran: 0.021, ace: 0.015 };
const GUNNER_RANGE: Record<SkillLevel, number> = { novice: 275, regular: 325, veteran: 375, ace: 425 };
/** Seconds a gunner takes to move between his stations (the Gotha's dorsal ring and tunnel gun). */
const GUNNER_SWITCH_S = 1.0;
/** The player aims a flexible gun himself: only the gun's own dispersion, as for fixed guns. */
const PLAYER_FLEX_DISPERSION = 0.0025;

/** A gunner's shot at a target from one of his stations, as `solve` worked it out. */
interface FiringSolution {
  /** The target's position and velocity relative to the gunner's aircraft. */
  readonly rel: Vector3;
  readonly relVel: Vector3;
  /** Length of `rel`, m. */
  dist: number;
  /** Where the gun must point, lead and drop included (world, unit). */
  readonly dir: Vector3;
}

export function createGunners(ctx: CombatContext, { tryFire }: Guns) {
  const { rng, mem } = ctx;

  /** The player works the guns at his station: his aim, his trigger, the station's arcs. */
  function playerGunner(ac: AircraftEntity, g: GunnerMem, station: CrewStation, si: StationInputs) {
    for (const st of g.stations) if (st.station !== station) setStationAim(ac, st.station.id, null);
    const k = g.stations.findIndex((st) => st.station === station);
    if (k < 0) return;
    g.active = k;
    g.switching = 0;
    setStationAim(ac, station.id, si.aim);
    if (!si.fire || !inArcsWorld(ac, station.arcs, si.aim)) return;
    for (const gi of g.stations[k].guns) {
      const rpm = GUNS[ac.spec.guns[gi].type].rpmFree;
      let guard = 0;
      while (guard++ < 4 && tryFire(ac, gi, si.aim, PLAYER_FLEX_DISPERSION, rpm)) {
        if (ac.guns[gi].cooldown > 0) break;
      }
    }
  }

  const sight = new Vector3();
  const muzzle = new Vector3();
  /** Does any of the gunner's stations bear on the aircraft (no lead)? */
  function bearsOn(ac: AircraftEntity, g: GunnerMem, o: AircraftEntity): boolean {
    for (let k = 0; k < g.armed; k++) {
      const st = g.stations[k];
      sight.copy(o.state.position).sub(mountWorldPosition(ac, ac.spec.guns[st.guns[0]], muzzle));
      if (inArcsWorld(ac, st.station.arcs, sight)) return true;
    }
    return false;
  }

  /** Nearest live enemy within 1.3x range; with `bearing`, only those his stations bear on. */
  function pickTarget(ac: AircraftEntity, world: WorldQuery, range: number, bearing: GunnerMem | null): number | null {
    let best: AircraftEntity | null = null;
    let bestD = range * 1.3;
    for (const o of world.aircraft) {
      if (o.side === ac.side || o.damage.destroyed || o.outcome !== null) continue;
      const d = o.state.position.distanceTo(ac.state.position);
      if (d >= bestD) continue;
      if (bearing && !bearsOn(ac, bearing, o)) continue;
      bestD = d;
      best = o;
    }
    return best?.id ?? null;
  }

  function liveEnemy(ac: AircraftEntity, world: WorldQuery, id: number | null): AircraftEntity | null {
    if (id === null) return null;
    const t = world.getEntity(id);
    if (!t || t.kind !== 'aircraft' || t.damage.destroyed || t.side === ac.side) return null;
    return t;
  }

  const aimPoint = new Vector3();
  /** Work out the shot at `target` from station `k` of the gunner into `out` (`rel` and `dist` alone when out of range). */
  function solve(ac: AircraftEntity, g: GunnerMem, k: number, target: AircraftEntity, range: number, out: FiringSolution): 'out-of-range' | 'out-of-arc' | 'bears' {
    const rel = out.rel.copy(target.state.position).sub(ac.state.position);
    out.dist = rel.length();
    if (out.dist > range) return 'out-of-range';
    const gi = g.stations[k].guns[0];
    // Lead: bullets inherit our velocity, so aim with relative velocity.
    const mv = GUNS[ac.spec.guns[gi].type].muzzleVelocity;
    const relVel = out.relVel.copy(target.state.velocity).sub(ac.state.velocity);
    let t = out.dist / mv;
    for (let i = 0; i < 2; i++) t = aimPoint.copy(rel).addScaledVector(relVel, t).length() / mv;
    aimPoint.copy(target.state.position).addScaledVector(relVel, t);
    return layFlexibleGun(ac, gi, aimPoint, out.dir) ? 'bears' : 'out-of-arc';
  }

  /**
   * Bring a gun to bear on `target`: from the station the gunner is at if it bears, else from
   * the one with the most guns that does, which he then moves to (GUNNER_SWITCH_S). 'ready'
   * when he can shoot now from his active station, with the shot in `out`.
   */
  function bringToBear(ac: AircraftEntity, g: GunnerMem, target: AircraftEntity, range: number, out: FiringSolution): 'no-shot' | 'moving' | 'ready' {
    // Left at a gunless station (the player just gave up the bombsight): he must move to a gun.
    const atGun = g.active < g.armed;
    const here = atGun ? solve(ac, g, g.active, target, range, out) : 'out-of-arc';
    if (here === 'bears') return 'ready';
    if (here === 'out-of-range' || (atGun && g.armed === 1)) return 'no-shot';
    let best = -1;
    for (let k = 0; k < g.armed; k++) {
      if (k === g.active || solve(ac, g, k, target, range, out) !== 'bears') continue;
      if (best < 0 || g.stations[k].guns.length > g.stations[best].guns.length) best = k;
    }
    if (best < 0) return 'no-shot';
    g.active = best;
    g.switching = GUNNER_SWITCH_S;
    return 'moving';
  }

  /** The target assigned to one of the gunner's own stations, or null. */
  function ownAssignment(asg: GunnerAssignment, g: GunnerMem): number | null {
    for (const st of g.stations) {
      const id = asg.stations.get(st.station.id);
      if (id !== undefined) return id;
    }
    return null;
  }

  /** Choose this step's target and lay the guns on it: true when he has a shot, which is then in `out`. */
  function engage(ac: AircraftEntity, world: WorldQuery, dt: number, g: GunnerMem, multi: boolean, out: FiringSolution): boolean {
    const range = GUNNER_RANGE[ac.skill];
    const asg = gunnerTargets.get(ac);
    const own = asg ? ownAssignment(asg, g) : null;
    const assigned = own ?? asg?.all ?? null;
    // One gunner aboard (every two-seater) looks for the nearest threat only when he has no
    // assigned target. Several: each keeps his own watch for the nearest his guns bear on.
    if (multi || assigned === null) {
      g.retarget -= dt;
      if (g.retarget <= 0) {
        g.retarget = 0.5;
        g.autoTarget = pickTarget(ac, world, range, multi ? g : null);
      }
    }
    let target = liveEnemy(ac, world, assigned ?? g.autoTarget);
    let shot = target ? bringToBear(ac, g, target, range, out) : 'no-shot';
    // One of several falls back to his own watch when the aircraft-wide target is out of his arcs.
    if (shot === 'no-shot' && multi && own === null && assigned !== null && g.autoTarget !== assigned) {
      target = liveEnemy(ac, world, g.autoTarget);
      shot = target ? bringToBear(ac, g, target, range, out) : 'no-shot';
    }
    return shot === 'ready';
  }

  /** Bursts with pauses: is he firing this step? */
  function inBurst(g: GunnerMem, dt: number): boolean {
    if (g.pause > 0) {
      g.pause -= dt;
      return false;
    }
    g.burst += dt;
    if (g.burst > 1.5 + rng() * 1.0) {
      g.burst = 0;
      g.pause = 0.8 + rng() * 1.4;
      return false;
    }
    return true;
  }

  const crossing = new Vector3();
  /** Aim error, rad: harder to hold on target when our own machine is manoeuvring or the target is crossing fast. */
  function aimError(ac: AircraftEntity, g: GunnerMem, { rel, relVel, dist }: FiringSolution): number {
    const ownRate = ac.state.angularVelocity.length();
    const crossRate = crossing.copy(relVel).addScaledVector(rel, -relVel.dot(rel) / Math.max(1, dist * dist)).length() / Math.max(1, dist);
    const cw = ac.spec.crewStations ? ac.damage.crewWounds : undefined;
    const ownWound = cw ? (cw[g.crewIndex] ?? 0) : 0;
    return GUNNER_ERROR[ac.skill] * (1 + (ac.damage.pilotWounded ? 0.5 : 0)) * (1 + ownWound) * (1 + ownRate + 3 * crossRate);
  }

  const shot: FiringSolution = { rel: new Vector3(), relVel: new Vector3(), dist: 0, dir: new Vector3() };
  function updateGunner(ac: AircraftEntity, world: WorldQuery, dt: number, g: GunnerMem, multi: boolean) {
    for (const st of g.stations) setStationAim(ac, st.station.id, null);
    if (g.armed === 0) return;
    if (g.switching > 0) {
      g.switching -= dt;
      return;
    }
    if (!engage(ac, world, dt, g, multi, shot)) return;
    const { station, guns } = g.stations[g.active];
    setStationAim(ac, station.id, shot.dir);
    if (!inBurst(g, dt)) return;
    const err = aimError(ac, g, shot);
    for (const gi of guns) tryFire(ac, gi, shot.dir, err, GUNS[ac.spec.guns[gi].type].rpmFree);
  }

  /** One step of every gunner aboard: the player at his station, the AI at the others. */
  function updateGunners(ac: AircraftEntity, world: WorldQuery, dt: number) {
    if (!inFight(ac)) {
      stationAims.delete(ac);
      return;
    }
    const m = mem(ac);
    const si = ac.stationInputs;
    const playerStation = si && si.station !== 'pilot' ? crewStations(ac.spec).find((st) => st.id === si.station) : undefined;
    const multi = m.armedGunners > 1;
    for (const g of m.gunners) {
      if (!gunnerFit(ac, m, g)) {
        for (const st of g.stations) setStationAim(ac, st.station.id, null);
        continue;
      }
      if (playerStation && playerStation.crewIndex === g.crewIndex) playerGunner(ac, g, playerStation, si!);
      else updateGunner(ac, world, dt, g, multi);
    }
  }

  return { updateGunners };
}
