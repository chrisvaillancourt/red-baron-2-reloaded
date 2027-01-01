/** Going home: when a pilot has to, the way there, and hiding in a cloud when he is hurt and followed. */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import { getAerodrome } from '../data/aerodromes';
import type { Landing } from './airfield';
import type { SteerCommand } from './autopilot';
import { damageSum, fixedAmmo } from './condition';
import { clamp, WORLD_UP } from './math';
import { homeDirection, nearestFriendlyAerodrome, toPointSteer } from './navigation';
import { isAlive } from './perception';
import { isVoluntaryRtb, type Pilot, type RtbReason } from './pilot';
import { TACTICS_FLAGS } from './tactics';

/** Shortest stay inside a refuge cloud, s (plus up to 15 s). */
const REFUGE_MIN_S = 25;
/** Largest circle flown round a refuge cloud's core, m (an overcast deck has no edge). */
const REFUGE_ORBIT_MAX_M = 250;

const _out = new Vector3();
const _side = new Vector3();

/** The damage, fuel or ammunition state that sends a pilot home, if any does. */
export function reasonToGoHome(pilot: Pilot, self: AircraftEntity): RtbReason | null {
  const { profile, tactics, traits, opts } = pilot;
  const dm = self.damage;
  const z = dm.zones;
  if (dm.engineDead) return 'engine dead';
  if (dm.onFire) return 'on fire';
  if (z.engine > 0.5) return 'engine damaged';
  if (z.leftWing > 0.5 || z.rightWing > 0.5 || z.tail > 0.5 || z.controls > 0.6) return 'airframe damaged';
  if (dm.pilotWounded && (profile.t < 0.7 || z.pilot > 0.5)) return 'wounded';
  if (damageSum(self) > tactics.disengageDamage) return 'airframe damaged';
  if (self.state.fuelL < 0.12 * self.spec.performance.fuelCapacityL) return 'low fuel';
  if (traits.hasFixedGuns && opts.task !== 'recon' && opts.task !== 'bomb' && fixedAmmo(self) === 0) return 'out of ammunition';
  return null;
}

export class GoingHome {
  /** Why he is heading home, if he is. */
  reason: RtbReason | null = null;
  /** A cloud to hide in on the way home (damaged, pursued), and until when to stay in it. */
  private refuge: { pos: Vector3; radius: number; until: number; turn: number } | null = null;
  private refugeCheck = 0;

  constructor(
    private readonly pilot: Pilot,
    private readonly landing: Landing,
  ) {}

  /** The way home, and into the approach once he is near the field and nobody is after him. */
  steer(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
    const { opts, traits, now, hitAt } = this.pilot;
    this.pilot.phase = 'rtb';
    const s = self.state;
    const home =
      (opts.homeAerodromeId ? getAerodrome(opts.homeAerodromeId) : undefined) ??
      nearestFriendlyAerodrome(self.side, s.position.x, s.position.z, world.date);
    const gy = world.groundHeightAt(s.position.x, s.position.z);
    const threatened = now - hitAt < 10;
    if (self.damage.engineDead) {
      // Glide for friendly lines at best glide speed; force-land when low.
      const dir = home ? toPointSteer(self, home.x, gy, home.z) : homeDirection(self, world);
      dir.y = -0.13;
      steer.dir.copy(dir);
      steer.speed = traits.stallSpeed * 1.5;
      steer.minSpeed = traits.stallSpeed * 1.3;
      steer.lowLevel = true;
      steer.minAgl = 15;
      if (s.position.y - gy < 20) steer.dir.y = -0.02;
      return;
    }
    if (this.steerRefuge(self, world, steer)) return;
    if (home) {
      const d = Math.hypot(home.x - s.position.x, home.z - s.position.z);
      if (d < 4500 && !threatened) {
        this.landing.begin(self, world, home, steer);
        return;
      }
      const cruiseAlt = Math.max(gy + 600, Math.min(s.position.y, gy + 1500));
      steer.dir.copy(toPointSteer(self, home.x, threatened ? s.position.y - 300 : cruiseAlt, home.z));
    } else {
      steer.dir.copy(homeDirection(self, world));
    }
    steer.speed = threatened || world.sideOfFrontAt(s.position.x, s.position.z) !== self.side ? Infinity : traits.cruiseSpeed;
    steer.maxG = 3;
  }

  /**
   * Cloud refuge (DECISIONS "Stalking and ace signatures"): a pilot heading home hurt, with
   * an enemy close, makes for a nearby cloud and circles its core for 25-40 s before carrying
   * on, so a pursuer loses sight of him and gives up (DECISIONS "Cloud blinds at close range").
   * Only clouds the renderer draws count (world.nearestCloud).
   */
  private steerRefuge(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): boolean {
    if (!TACTICS_FLAGS.cloudEscape || !world.nearestCloud || isVoluntaryRtb(this.reason)) return false;
    const { now, rng, profile } = this.pilot;
    const s = self.state;
    if (!this.refuge && now >= this.refugeCheck) {
      this.refugeCheck = now + 2;
      const pursuer = world.aircraft.some(
        (e) =>
          e.side !== self.side && isAlive(e) && e.spec.role === 'fighter' && e.state.position.distanceToSquared(s.position) < 1800 * 1800,
      );
      if (pursuer) {
        const c = world.nearestCloud(s.position, 3000);
        // Don't climb into it slowly with a scout on us: only clouds at or below our height, or a short climb.
        if (c && c.position.y < s.position.y + 250) this.refuge = { pos: c.position.clone(), radius: c.radius, until: Infinity, turn: 0 };
      }
    }
    const rf = this.refuge;
    if (!rf) return false;
    const inside = (world.cloudDensityAt?.(s.position.x, s.position.y, s.position.z) ?? 0) > 0.3;
    // Long enough for a pursuer to lose him and give up (memory is 3-12 s): 25-40 s inside.
    if (inside && rf.until === Infinity) rf.until = now + REFUGE_MIN_S + 15 * rng();
    if (now > rf.until || (rf.until === Infinity && s.position.distanceTo(rf.pos) > 5000)) {
      this.refuge = null;
      this.refugeCheck = now + 30;
      return false;
    }
    // Refresh the drifting cloud's centre, then fly into it (and wander inside it).
    const c = world.nearestCloud(rf.pos, 600);
    if (c) {
      rf.pos.copy(c.position);
      rf.radius = c.radius;
    }
    // Into its flank at our own height (a climb for its core would hand him the shot).
    steer.dir.copy(rf.pos).sub(s.position);
    steer.dir.y = Math.min(steer.dir.y, 40);
    if (rf.until !== Infinity) {
      // Circle the core at his own height instead of flying out of the far side: a
      // hideable cumulus is only ~350 m across its core, 8 s at a wounded D.V's speed.
      const orbitR = Math.min(REFUGE_ORBIT_MAX_M, rf.radius * 0.45);
      const out = _out.copy(s.position).sub(rf.pos).setY(0);
      const d = out.length();
      if (d > 1) out.divideScalar(d);
      else out.set(1, 0, 0);
      // Keep turning the way he entered (the side his velocity already carries him round).
      if (!rf.turn) rf.turn = WORLD_UP.dot(_side.copy(out).cross(s.velocity)) >= 0 ? 1 : -1;
      steer.dir
        .copy(out)
        .cross(WORLD_UP)
        .multiplyScalar(-rf.turn)
        .addScaledVector(out, clamp((orbitR - d) / orbitR, -1.5, 1));
      steer.dir.y = 0;
    }
    steer.speed = Infinity;
    steer.maxG = 3;
    steer.minAgl = profile.groundMargin;
    return true;
  }
}
