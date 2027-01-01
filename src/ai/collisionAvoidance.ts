/**
 * Keeping clear of other aircraft, wrecks and balloons: the break out of a pass, and the
 * correction that has the last word on a pilot's steering before the autopilot flies it.
 */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import { getSimInternal } from '../sim/flightModel';
import type { SteerCommand } from './autopilot';
import { clamp, forwardOf, upOf } from './math';
import { isAlive } from './perception';
import { pilotOf, type PilotStatus } from './pilot';

/** Seconds of closure at which an attacker breaks off a head-on or overtaking pass. */
export const BREAK_LEAD_S = 1.8;
/**
 * Lift-axis acceleration (m/s^2) an extending pilot counts on when pulling across a
 * conflict, roll-in lag included. Fitted on head-on Camel-class grids (AI_SOAK=extendgrid).
 */
const CROSS_PULL_ACCEL = 12;

const _avoid = new Vector3();
const _rel = new Vector3();
const _relV = new Vector3();
const _cpa = new Vector3();
const _lift = new Vector3();
const _otherLift = new Vector3();
const _forward = new Vector3();

/**
 * Which way `self` splits from `other` when they close dead ahead: +1 up its lift line, -1
 * down. The two always split opposite ways. Every AI takes the up side against the player's
 * aircraft, assuming the human won't dodge; when an AI flies the player's aircraft (the
 * autoplayer, or the player at a gun) it takes the down side, so they don't both climb.
 */
export function splitSide(self: AircraftEntity, other: AircraftEntity): 1 | -1 {
  if (self.controller === 'player' && other.controller !== 'player') return -1;
  return other.controller === 'player' || self.id < other.id ? 1 : -1;
}

/**
 * Which way to break from `other`: away from where it will be at closest approach, or
 * straight up the lift line (no roll needed) when it is coming right at us. A pair both
 * flying straight at each other split by id, one up and one down.
 */
export function breakDirection(self: AircraftEntity, other: AircraftEntity, out: Vector3): Vector3 {
  const s = self.state;
  const rel = _rel.copy(other.state.position).sub(s.position);
  const relV = _relV.copy(other.state.velocity).sub(s.velocity);
  const vv = relV.lengthSq();
  const t = vv > 1e-3 ? clamp(-rel.dot(relV) / vv, 0, 4) : 0;
  const cpa = rel.addScaledVector(relV, t);
  const up = upOf(s.orientation, _lift);
  const fwd = forwardOf(s.orientation, _forward);
  cpa.addScaledVector(fwd, -cpa.dot(fwd));
  if (cpa.length() > 4) return out.copy(cpa).normalize().negate().addScaledVector(up, 0.5).normalize();
  return out.copy(up).multiplyScalar(splitSide(self, other));
}

/** Bend `steer` away from whatever `self`, flown by `pilot`, is about to hit. */
export function avoidCollisions(pilot: PilotStatus, self: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
  const s = self.state;
  let wsum = 0;
  const avoid = _avoid.set(0, 0, 0);
  for (const o of world.aircraft) {
    // Falling wrecks still collide in the sim: an attacker following its victim down
    // flies into the tumbling wreck unless it dodges those too.
    if (o === self || o.state.onGround || getSimInternal(o).impacted) continue;
    const rel = _rel.copy(o.state.position).sub(s.position);
    const r = rel.length();
    // Head-on closures run at 100+ m/s: look ~4 s ahead.
    if (r > 450) continue;
    const relV = _relV.copy(o.state.velocity).sub(s.velocity);
    const vv = relV.lengthSq();
    const tcpa = vv > 1e-3 ? clamp(-rel.dot(relV) / vv, 0, 4) : 0;
    const cpa = _cpa.copy(rel).addScaledVector(relV, tcpa);
    const dcpa = cpa.length();
    // Wider berth for wrecks, for the human player (who won't dodge for us) and for a
    // flight-mate chasing the same target: two pursuit curves converge on one tail.
    const sameTarget = o.side === self.side && pilot.targetId != null && pilotOf(o)?.targetId === pilot.targetId;
    const radius = !isAlive(o) ? 40 : o.controller === 'player' || sameTarget ? 45 : 32;
    if (dcpa >= radius) continue;
    const w = (1 - dcpa / radius) * (1 - tcpa / 4.2);
    const lift = upOf(s.orientation, _lift);
    // Dead ahead: retain the coordinated up/down split (splitSide).
    if (dcpa < 1) cpa.copy(lift).multiplyScalar(-splitSide(self, o));
    // During a late extension escape, avoid a roll through the opposite lift
    // direction. Reflect only that component, retaining lateral separation.
    // Two extending AIs that each see the other on their lift side choose together.
    // Both pulling across must cover both lift-side offsets with two pulls; both escaping
    // away keeps them. One pulling and one escaping is never better than both of those,
    // so both pull only when the summed offset is under two pulls (2 * 0.5*a*t^2). The
    // other computes exactly the same sum from its side (its cpa is exactly -cpa, and
    // x - y equals -y + x in IEEE arithmetic), so the pair can't split on the threshold.
    else if (pilot.phase === 'extend' && tcpa > 0 && tcpa < BREAK_LEAD_S) {
      const towardLift = cpa.dot(lift);
      const otherTowardLift = extendingLift(o, cpa);
      const pairEscapesAway = otherTowardLift < 0 && towardLift - otherTowardLift > CROSS_PULL_ACCEL * tcpa * tcpa;
      if (towardLift > 0 && !pairEscapesAway) cpa.addScaledVector(lift, -2 * towardLift);
    }
    avoid.addScaledVector(cpa.normalize(), -w);
    wsum += w;
  }
  // Balloon envelopes (static): look further ahead, they are big and don't dodge.
  for (const b of world.balloons) {
    if (b.destroyed) continue;
    const rel = _rel.copy(b.position).sub(s.position);
    const r = rel.length();
    if (r > 300) continue;
    const vv = s.velocity.lengthSq();
    const tcpa = vv > 1e-3 ? clamp(rel.dot(s.velocity) / vv, 0, 4) : 0;
    const cpa = _cpa.copy(rel).addScaledVector(s.velocity, -tcpa);
    const dcpa = cpa.length();
    const radius = 45;
    if (dcpa >= radius) continue;
    const w = 1.5 * (1 - dcpa / radius) * (1 - tcpa / 4.2);
    if (dcpa < 1) cpa.copy(upOf(s.orientation, _lift)).negate();
    avoid.addScaledVector(cpa.normalize(), -w);
    wsum += w;
  }
  if (wsum > 0.05) {
    steer.dir
      .normalize()
      .addScaledVector(avoid.normalize(), clamp(wsum * 3, 0, 3))
      .normalize();
    steer.aim = false;
    // A real conflict overrides the manoeuvre's g cap (formation, extension: 3 g).
    if (wsum > 0.25) steer.maxG = undefined;
  }
}

/**
 * How far along `o`'s lift line our closest approach lies if `o` faces the same choice as
 * us, an AI in `extend`; 0 if it doesn't. Seen from its side the approach is `-cpa`, so a
 * negative value is on its lift side. It reads o's current phase, so a pair whose phases
 * change on the same AI tick can disagree for one tick.
 */
function extendingLift(o: AircraftEntity, cpa: Vector3): number {
  if (pilotOf(o)?.phase !== 'extend') return 0;
  return cpa.dot(upOf(o.state.orientation, _otherLift));
}
