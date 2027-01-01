/** Which enemy each of an aircraft's gunners fires at. src/sim aims and fires the guns. */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, CrewStation, CrewStationId } from '../core/types';
import { gunnerFacesForward } from '../sim/hitboxes';
import { bodyDirection, crewAlive, gunnersOf, stationBearing } from './bombing';
import { angleBetween, DEG, forwardOf } from './math';
import { isAlive, isAttacking } from './perception';
import type { AIControllerOptions } from './pilot';

/** Gunners look for targets inside this range, m. */
const GUNNER_RANGE_M = 650;

type SetGunnerTarget = NonNullable<AIControllerOptions['setGunnerTarget']>;

const _rel = new Vector3();
const _dir = new Vector3();

export class GunnerTargets {
  /** A lone gunner's target. */
  private targetId: number | null = null;
  /** Several gunners aboard: each man's target and the station it was set on. */
  private readonly manTargets = new Map<number, { id: number; station: CrewStationId }>();

  constructor(private readonly setTarget: SetGunnerTarget) {}

  update(self: AircraftEntity, world: WorldQuery): void {
    const gunners = gunnersOf(self);
    if (gunners.size >= 2) {
      this.updateStations(self, world, gunners);
      return;
    }
    const pick = loneGunnerTarget(self, world);
    if (pick !== this.targetId) {
      this.targetId = pick;
      this.setTarget(self, pick);
    }
  }

  /**
   * Several gunners aboard (the Gotha, the O/400): each live man takes the enemy his own
   * stations bear on, nearest first, one attacking us counting as half the range and one
   * attacking a formation-mate within 400 m as 0.7 of it, and gets it through
   * `setGunnerTarget(ac, id, station)` at the station that bears. With nothing in his arcs his
   * override is cleared and the sim's own choice (the nearest enemy his arcs bear on) stands.
   * A man killed (`crewWounds`) gets nothing.
   */
  private updateStations(self: AircraftEntity, world: WorldQuery, gunners: Map<number, CrewStation[]>): void {
    const mates = world.aircraft.filter(
      (a) => a !== self && a.side === self.side && isAlive(a) && a.state.position.distanceToSquared(self.state.position) < 400 * 400,
    );
    for (const [crew, stations] of gunners) {
      let pick: number | null = null;
      let at: CrewStationId | undefined;
      if (crewAlive(self, crew)) {
        let best = Infinity;
        for (const e of world.aircraft) {
          if (e.side === self.side || !isAlive(e)) continue;
          const r = e.state.position.distanceTo(self.state.position);
          if (r > GUNNER_RANGE_M) continue;
          const st = stationBearing(stations, bodyDirection(self, e.state.position, _dir));
          if (!st) continue;
          let score = r;
          if (isAttacking(e, self)) score *= 0.5;
          else if (mates.some((m) => isAttacking(e, m))) score *= 0.7;
          if (score < best) {
            best = score;
            pick = e.id;
            at = st.id;
          }
        }
      }
      const prev = this.manTargets.get(crew);
      if (prev && prev.id === pick && prev.station === at) continue;
      if (prev) this.setTarget(self, null, prev.station);
      if (pick !== null && at) {
        this.setTarget(self, pick, at);
        this.manTargets.set(crew, { id: pick, station: at });
      } else this.manTargets.delete(crew);
    }
  }
}

/** Rear gunners watch the tail; a pusher's nose gunner watches ahead. */
function loneGunnerTarget(self: AircraftEntity, world: WorldQuery): number | null {
  if (self.damage.zones.gunner >= 1) return null;
  const watched = forwardOf(self.state.orientation, _dir);
  if (!gunnerFacesForward(self.spec)) watched.negate();
  let pick: number | null = null;
  let best = Infinity;
  for (const e of world.aircraft) {
    if (e.side === self.side || !isAlive(e)) continue;
    const rel = _rel.copy(e.state.position).sub(self.state.position);
    const r = rel.length();
    if (r > GUNNER_RANGE_M) continue;
    if (angleBetween(watched, rel) > 115 * DEG) continue;
    const score = r * (isAttacking(e, self) ? 0.5 : 1);
    if (score < best) {
      best = score;
      pick = e.id;
    }
  }
  return pick;
}
