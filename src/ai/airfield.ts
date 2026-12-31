/** Flying at an aerodrome: the take-off run and climb-out, and the circuit, approach and landing. */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import type { AerodromeWorld } from '../data/aerodromes';
import { Autopilot, type SteerCommand } from './autopilot';
import type { Formation } from './formation';
import { clamp, DEG, forwardOf, headingOf, wrapPi } from './math';
import { planLanding, toPointSteer, type LandingPlan, type LandingStage } from './navigation';
import type { Pilot } from './pilot';

const _forward = new Vector3();
const _rel = new Vector3();

/**
 * Take-off from a grass field (src/sim ground model): full throttle, wings level, rudder
 * holds the runway heading, and the stick holds the fuselage level (tail up) until
 * 1.2 Vs, then rotates. Too much forward stick noses the aircraft over, so the pitch
 * loop targets a slightly nose-up attitude with rate damping. After lift-off it climbs
 * straight ahead at best-climb speed to ~120 m AGL. Wingmen wait a few seconds per slot
 * so the flight doesn't collide on the strip.
 */
export class Takeoff {
  private readonly heading: number;
  /** When this aircraft may start its roll; -1 until its slot is known. */
  private start = -1;

  /** `self` stands on the field, pointing down its runway. */
  constructor(
    private readonly pilot: Pilot,
    private readonly formation: Formation,
    private readonly autopilot: Autopilot,
    self: AircraftEntity,
  ) {
    this.heading = headingOf(forwardOf(self.state.orientation, _forward));
  }

  /**
   * Fly one tick of it. Returns false when it is complete, with the last of the climb-out left
   * in `steer`: a tick that only moves on to the next waypoint flies on with it.
   */
  fly(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): boolean {
    const { now, traits } = this.pilot;
    const s = self.state;
    const c = self.controls;
    c.fireGuns = false;
    c.clearJam = false;
    c.blip = false;
    if (this.start < 0) {
      const leader = this.formation.leader(self, world);
      const slot = leader ? this.formation.slot(self, world, leader) : 0;
      this.start = now + slot * 6;
    }
    if (now < this.start) {
      c.throttle = 0;
      c.pitch = 0.3;
      c.roll = c.yaw = 0;
      return true;
    }
    if (now - this.start > 150) return false; // give up managing it; the mission layer takes over
    const f = forwardOf(s.orientation, _forward);
    const hErr = wrapPi(this.heading - headingOf(f));
    const bank = Autopilot.bankAngle(self);
    const rollRate = -s.angularVelocity.z; // + = rolling right
    const yawRate = -s.angularVelocity.y; // + = yawing right
    const agl = s.heightAboveGround;
    c.throttle = 1;
    if (s.onGround || agl < 6) {
      c.roll = clamp(-bank * 2 - rollRate * 0.4, -1, 1);
      c.yaw = clamp(hErr * 3 - yawRate * 0.8, -1, 1);
      const pitchAng = Math.asin(clamp(f.y, -1, 1));
      c.pitch = s.airspeed < traits.stallSpeed * 1.2 ? clamp((0.02 - pitchAng) * 5 - s.angularVelocity.x, -1, 1) : 0.3;
      return true;
    }
    if (agl > 120) return false;
    steer.dir.set(Math.sin(this.heading), 0.15, -Math.cos(this.heading));
    steer.speed = traits.bestClimbSpeed * 1.1;
    steer.maxG = 2;
    steer.minAgl = 20;
    steer.lowLevel = true;
    steer.aggression = 1;
    this.autopilot.fly(self, steer, world, this.pilot.dt);
    return true;
  }
}

export class Landing {
  stage: LandingStage = 'approach';
  private plan: LandingPlan | null = null;

  constructor(
    private readonly pilot: Pilot,
    private readonly formation: Formation,
  ) {}

  /** Start the approach to `field`, in this pilot's lane, and steer the first of it. */
  begin(self: AircraftEntity, world: WorldQuery, field: AerodromeWorld, steer: SteerCommand): void {
    this.plan = planLanding(field, (x, z) => world.groundHeightAt(x, z), this.formation.landingLane(self, world));
    this.stage = 'approach';
    this.pilot.phase = 'landing';
    this.steer(self, world, steer);
  }

  /** Fly the approach; the phase becomes 'landed' once the aircraft has stopped. */
  steer(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
    const plan = this.plan;
    if (!plan) return;
    const s = self.state;
    const vs = this.pilot.traits.stallSpeed;
    steer.lowLevel = true;
    steer.landing = true;
    steer.maxG = 2;
    const along = _rel.copy(s.position).sub(plan.threshold).dot(plan.dir);
    const gy = world.groundHeightAt(s.position.x, s.position.z);
    const agl = s.position.y - gy;
    if (s.onGround) {
      this.stage = 'rollout';
      steer.dir.copy(plan.dir);
      steer.speed = 0;
      if (s.velocity.length() < 5) {
        this.stage = 'stopped';
        this.pilot.phase = 'landed';
      }
      return;
    }
    const ap = plan.approachPoint;
    // Horizontal alignment of our track with the runway direction.
    const hv = Math.hypot(s.velocity.x, s.velocity.z) || 1;
    const align = (s.velocity.x * plan.dir.x + s.velocity.z * plan.dir.z) / hv;
    if (this.stage === 'approach') {
      // Arriving from the far side of the field (or the gate's side, misaligned): fly a
      // base point well outside the approach gate first, so the turn onto final is made
      // with height and room instead of a low 180 at the gate.
      const alongGate = (s.position.x - ap.x) * plan.dir.x + (s.position.z - ap.z) * plan.dir.z;
      if (alongGate > -600 && align < 0.5) this.stage = 'pattern';
    }
    if (this.stage === 'pattern') {
      const side = 1; // right-hand pattern
      const bx = ap.x - plan.dir.x * 1600 + plan.dir.z * 900 * side;
      const bz = ap.z - plan.dir.z * 1600 - plan.dir.x * 900 * side;
      steer.dir.copy(toPointSteer(self, bx, ap.y + 60, bz));
      steer.speed = vs * 1.8;
      steer.minAgl = 150;
      if (Math.hypot(bx - s.position.x, bz - s.position.z) < 500) this.stage = 'approach';
      return;
    }
    if (this.stage === 'approach') {
      steer.dir.copy(toPointSteer(self, ap.x, ap.y, ap.z));
      steer.speed = vs * 1.7;
      steer.minAgl = 120;
      const d = Math.hypot(ap.x - s.position.x, ap.z - s.position.z);
      if (d < 500 && align > 0.75) this.stage = 'final';
      else if (d < 350) this.stage = 'pattern'; // reached the gate misaligned: go round
      return;
    }
    if (this.stage === 'final') {
      const ahead = along + 300;
      const aim = steer.dir.copy(plan.threshold).addScaledVector(plan.dir, ahead);
      aim.y = plan.threshold.y + Math.max(0, -ahead) * Math.tan(5 * DEG) + 1;
      aim.sub(s.position);
      steer.speed = agl > 60 ? vs * 1.35 : vs * 1.25;
      steer.minSpeed = vs * 1.2;
      steer.minAgl = 0;
      // Go around if badly misaligned or overshooting the field.
      const lateral = Math.abs(_rel.copy(s.position).sub(plan.threshold).cross(plan.dir).y);
      if (along > plan.aerodrome.runwayLength * 0.9 || lateral > 250) {
        this.stage = 'approach';
        return;
      }
      if (agl < 10) this.stage = 'flare';
      return;
    }
    // Flare: power off (the pilot blips/cuts the engine), hold a gentle sink and let the
    // speed bleed away onto the grass. Holding power here floats a light scout for miles.
    // Heavier types arrive fast: hold them level just off the grass until the speed has
    // decayed, or they touch down fast, bounce and drop a wing.
    steer.dir.copy(plan.dir);
    const fast = s.airspeed > vs * 1.2;
    steer.dir.y = fast ? clamp((2.5 - agl) * 0.01, -0.03, 0.01) : clamp(-0.02 - agl * 0.006, -0.06, -0.02);
    steer.speed = 0;
    steer.minSpeed = 0;
    steer.minAgl = 0;
  }
}
