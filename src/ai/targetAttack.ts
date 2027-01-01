/**
 * Diving on a balloon or a ground target with the fixed guns (docs/ai.md "Inside a pilot"): passes
 * at an 'attack-balloon' or 'attack-ground' waypoint, each an approach, a run and a pull-out.
 */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, BalloonEntity, GroundTargetEntity, Waypoint } from '../core/types';
import type { SteerCommand } from './autopilot';
import { fixedAmmoFraction } from './condition';
import type { Guns } from './guns';
import { angleBetween, clamp, DEG, forwardOf, rightOf } from './math';
import { limitTurnDemand, toPointSteer } from './navigation';
import { isAlive } from './perception';
import type { Pilot } from './pilot';

/** What he dives on. */
export type StrafeTarget = BalloonEntity | GroundTargetEntity;

/** How a balloon and a ground target are attacked. Distances in m. */
interface Manner {
  passes: number;
  /** Leave once less of a full load than this is left. */
  ammoLeft: number;
  /** Height to start the dive from, above a balloon or above the ground at a ground target. */
  setupHeight: number;
  diveStart: number;
  /** Pull out at this range: at 60 m/s and 4 g the turn radius is ~90 m and a sideways break clears a balloon's envelope within ~60 m. */
  pullOutRange: number;
  /** Speeds, as multiples of the stall: on the way in, the least to climb at, and pulling out. */
  approachSpeed: number;
  climbSpeed: number;
  pullOutSpeed: number;
}

const BALLOON: Manner = {
  passes: 4,
  ammoLeft: 0.2,
  setupHeight: 350,
  diveStart: 1500,
  pullOutRange: 160,
  approachSpeed: 1.5,
  climbSpeed: 1.4,
  pullOutSpeed: 1.4,
};
const GROUND: Manner = {
  passes: 3,
  ammoLeft: 0.45,
  setupHeight: 250,
  diveStart: 1300,
  pullOutRange: 140,
  approachSpeed: 1.7,
  climbSpeed: 1.6,
  pullOutSpeed: 1.6,
};

const PULL_OUT_S = 5;
/** Give up on a waypoint after this long. */
const MAX_ATTACK_S = 300;

const _rel = new Vector3();
const _tmp = new Vector3();
const _tmp2 = new Vector3();

export class TargetAttack {
  private stage: 'approach' | 'run' | 'pullout' = 'approach';
  /** Passes made at the current attack waypoint. */
  private passes = 0;
  private since = -1;
  private pullOutUntil = 0;
  /** +1 / -1: which way he breaks on pulling out. */
  private breakSide = 1;
  private targetId: number | null = null;

  constructor(
    private readonly pilot: Pilot,
    private readonly guns: Guns,
  ) {}

  /** On to another waypoint. */
  leave(): void {
    this.stage = 'approach';
    this.passes = 0;
    this.since = -1;
    this.targetId = null;
  }

  /** Diving on the target, so only an enemy right on him should turn him away. */
  get committed(): boolean {
    return this.stage === 'run' && (this.pilot.phase === 'attack-balloon' || this.pilot.phase === 'attack-ground');
  }

  /** What he is diving on, for the guns. */
  divingOn(world: WorldQuery): StrafeTarget | undefined {
    const e = this.committed && this.targetId != null ? world.getEntity(this.targetId) : undefined;
    return e && e.kind !== 'aircraft' ? e : undefined;
  }

  /** One tick of the attack at `wp`. Returns false when he is done there. */
  steer(self: AircraftEntity, world: WorldQuery, wp: Waypoint, steer: SteerCommand): boolean {
    const { now, traits } = this.pilot;
    const balloon = wp.action === 'attack-balloon';
    const manner = balloon ? BALLOON : GROUND;
    if (this.since < 0) this.since = now;
    if (this.hasHadEnough(self, world, manner)) return false;
    const target = this.currentTarget(world) ?? this.pickTarget(self, world, wp, balloon);
    if (!target) return false;
    this.pilot.phase = balloon ? 'attack-balloon' : 'attack-ground';

    const s = self.state;
    _rel.copy(target.position).sub(s.position);
    steer.speed = Infinity;
    // Never pull harder than the wing can give at this speed (80% of the accelerated-stall
    // load, (V/Vs)^2): a strafer that stalls in the turn-in is a sitting duck.
    const gCap = clamp(0.8 * (s.airspeed / Math.max(1, traits.stallSpeed)) ** 2, 1.3, 4.5);
    steer.maxG = Math.min(3.5, gCap);
    if (this.stage === 'pullout') {
      if (now < this.pullOutUntil) {
        this.pullOut(balloon, gCap, steer);
        steer.minSpeed = traits.stallSpeed * manner.pullOutSpeed;
        return true;
      }
      this.stage = 'approach';
    }
    if (this.stage === 'approach') this.approach(self, world, target, manner, steer);
    else this.dive(self, world, target, manner, steer);
    return true;
  }

  private hasHadEnough(self: AircraftEntity, world: WorldQuery, manner: Manner): boolean {
    if (this.since > 0 && this.pilot.now - this.since > MAX_ATTACK_S) return true;
    // A few passes, then leave with ammunition for the fight home: strafers that shoot
    // themselves dry over the lines are helpless when the defending scouts arrive.
    if (this.passes >= manner.passes || fixedAmmoFraction(self) < manner.ammoLeft) return true;
    // Enemy scouts coming (between runs, with at least one pass made): leave for home at
    // speed rather than zoom up for another slow pass in front of them.
    if (this.stage === 'run' || this.passes === 0) return false;
    return world.aircraft.some(
      (e) => e.side !== self.side && isAlive(e) && e.spec.role === 'fighter' && e.state.position.distanceTo(self.state.position) < 3500,
    );
  }

  private currentTarget(world: WorldQuery): StrafeTarget | undefined {
    const e = this.targetId != null ? world.getEntity(this.targetId) : undefined;
    return e && e.kind !== 'aircraft' && isStanding(e) ? e : undefined;
  }

  /** The nearest to the waypoint, and a fresh approach to it. */
  private pickTarget(self: AircraftEntity, world: WorldQuery, wp: Waypoint, balloon: boolean): StrafeTarget | undefined {
    let best: StrafeTarget | undefined;
    let nearest = 9000;
    for (const o of balloon ? world.balloons : world.groundTargets) {
      if (o.side === self.side || !isStanding(o)) continue;
      // Flak positions are there to defend the target, not to be the target: strafe them
      // only when nothing else is left (they are never a mission objective).
      const d = Math.hypot(o.position.x - wp.x, o.position.z - wp.z) + (o.kind === 'ground' && o.type === 'aa-gun' ? 4000 : 0);
      if (d < nearest) {
        nearest = d;
        best = o;
      }
    }
    this.targetId = best?.id ?? null;
    this.stage = 'approach';
    return best;
  }

  private pullOut(balloon: boolean, gCap: number, steer: SteerCommand): void {
    const side = this.breakSide;
    const across = _tmp2.set(-_rel.z * side, 0, _rel.x * side).normalize();
    if (balloon) {
      // Break sideways and up past the envelope (turning back into it is what kills).
      // A level-ish break keeps the speed: a steep zoom at 4 g stalls and leaves the
      // aircraft hanging helpless over the balloon's guns.
      steer.dir.copy(across).add(new Vector3(0, 0.15, 0));
      steer.maxG = Math.min(3.8, gCap);
    } else {
      // Climbing turn away, but not so steep that the aircraft hangs stalled over the guns.
      // Keep fighting speed between passes: the defending scouts arrive mid-attack.
      steer.dir.set(-_rel.x, 0, -_rel.z).normalize();
      steer.dir
        .add(across)
        .normalize()
        .add(new Vector3(0, 0.25, 0));
    }
    steer.lowLevel = true;
  }

  /**
   * Re-position for the next run without bleeding off speed: a low, slow strafer is the
   * easiest kill there is. Climb only as steeply as the airspeed margin allows.
   */
  private approach(self: AircraftEntity, world: WorldQuery, target: StrafeTarget, manner: Manner, steer: SteerCommand): void {
    const s = self.state;
    const tp = target.position;
    const stall = this.pilot.traits.stallSpeed;
    const horiz = Math.hypot(_rel.x, _rel.z);
    const setupAlt = (target.kind === 'balloon' ? tp.y : world.groundHeightAt(tp.x, tp.z)) + manner.setupHeight;
    steer.minSpeed = stall * manner.approachSpeed;
    // Low-level terrain rules, as in the run: the normal ground margin (90-160 m) would force
    // a steep climb out of every pull-out and stall the aircraft.
    steer.lowLevel = true;
    steer.minAgl = 50;
    const maxClimb = 0.02 + 0.16 * clamp((s.airspeed - stall * manner.climbSpeed) / (stall * 0.6), 0, 1);
    if (horiz < manner.diveStart * 0.8) {
      // Too close to start a run: open the distance.
      steer.dir.set(-_rel.x, 0, -_rel.z).normalize();
      steer.dir.y = clamp((setupAlt - s.position.y) / 400, -0.3, maxClimb);
      return;
    }
    steer.dir.copy(toPointSteer(self, tp.x, setupAlt, tp.z));
    // Reverse back onto the target with a banked turn, not a loop: asked to fly straight
    // behind itself, the autopilot pulls through the vertical and stalls at the top.
    limitTurnDemand(self, steer.dir, 40 * DEG);
    const h = Math.hypot(steer.dir.x, steer.dir.z);
    if (h > 1e-6 && steer.dir.y > maxClimb * h) steer.dir.y = maxClimb * h;
    const facing = angleBetween(forwardOf(s.orientation, _tmp), _tmp2.set(_rel.x, 0, _rel.z));
    if (horiz < manner.diveStart && facing < 25 * DEG) this.stage = 'run';
  }

  /** The attack run: dive on the target, with the guns' solution for one that stays still. */
  private dive(self: AircraftEntity, world: WorldQuery, target: StrafeTarget, manner: Manner, steer: SteerCommand): void {
    const s = self.state;
    const r = _rel.length();
    this.guns.aimAtStill(self, target.id, target.position, steer.dir);
    steer.aim = r < 700;
    steer.lowLevel = true;
    steer.minAgl = 30;
    const agl = s.position.y - world.groundHeightAt(s.position.x, s.position.z);
    // Break off with room to turn.
    if (r >= manner.pullOutRange && agl >= 45 && _rel.dot(forwardOf(s.orientation, _tmp)) >= 0) return;
    this.stage = 'pullout';
    this.pullOutUntil = this.pilot.now + PULL_OUT_S;
    this.passes++;
    // Pull out toward whichever side the nose already points, so the turn starts at once.
    const right = rightOf(s.orientation, _tmp);
    this.breakSide = right.x * _rel.x + right.z * _rel.z > 0 ? -1 : 1;
  }
}

function isStanding(o: StrafeTarget): boolean {
  return !o.destroyed && !(o.kind === 'balloon' && o.burning);
}
