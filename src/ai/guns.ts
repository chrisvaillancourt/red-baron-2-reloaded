/**
 * A pilot's fixed guns (docs/ai.md "Inside a pilot"): where he points the nose to hit, how far he
 * misjudges it, when he pulls the trigger and how he clears a jam.
 */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, BalloonEntity, GroundTargetEntity } from '../core/types';
import { angularRadius, leadSolution, type LeadSolution } from './gunnery';
import type { HumanAim } from './humanAim';
import { angleBetween, DEG, forwardOf, rightOf, upOf } from './math';
import { cloudHides, isAlive, type Perception } from './perception';
import type { Pilot } from './pilot';

const STILL: Readonly<Vector3> = new Vector3();

const _right = new Vector3();
const _acc = new Vector3();
const _friend = new Vector3();

export class Guns {
  /** How he judges the lead: 1 is right, less is behind the target. Drawn anew for each target and burst. */
  private leadScale = 1;
  /** His aim wanders off the solution by this much, rad right and up. */
  private readonly wander = new Vector3();
  private watchedId: number | null = null;
  private readonly watchedVel = new Vector3();
  private readonly watchedAcc = new Vector3();
  private burstUntil = 0;
  private burstNext = 0;
  private nextJamPress = 0;
  private readonly muzzleVelocity: number;
  private readonly lead: LeadSolution = { dir: new Vector3(), tof: 0, point: new Vector3() };
  private readonly trueLead: LeadSolution = { dir: new Vector3(), tof: 0, point: new Vector3() };

  constructor(
    private readonly pilot: Pilot,
    private readonly perception: Perception,
    /** Human-like aim (opts.human), else null. */
    private readonly human: HumanAim | null,
  ) {
    this.muzzleVelocity = pilot.traits.fixedMuzzleVelocity || 800;
  }

  /** Follow how `tgt` turns, for the lead on him. A new target is misjudged afresh. */
  watch(tgt: AircraftEntity): void {
    const { dt, profile, rng } = this.pilot;
    const vel = tgt.state.velocity;
    if (this.watchedId !== tgt.id) {
      this.watchedId = tgt.id;
      this.watchedVel.copy(vel);
      this.watchedAcc.set(0, 0, 0);
      this.leadScale = 1 - profile.leadError * (0.5 + rng());
      return;
    }
    // Better pilots read the target's turn; novices ignore it.
    if (dt > 0) this.watchedAcc.lerp(_acc.copy(vel).sub(this.watchedVel).divideScalar(dt), 0.3);
    this.watchedVel.copy(vel);
    if (profile.t < 0.3) this.watchedAcc.multiplyScalar(0.3);
  }

  /** Nose direction for a pass on the watched target: the skill's lead and aim wander, or the human's aim. */
  aimAt(self: AircraftEntity, tgt: AircraftEntity, out: Vector3): void {
    const s = self.state;
    const t = tgt.state;
    if (this.human) {
      this.human.track(self, tgt.id, t.position, t.velocity, this.muzzleVelocity, this.pilot.now, this.pilot.dt, out);
      return;
    }
    leadSolution(s.position, s.velocity, t.position, t.velocity, this.watchedAcc, this.muzzleVelocity, this.leadScale, this.lead);
    out.copy(this.lead.dir);
    this.letAimWander(self, out);
  }

  /** Nose direction for a pass on something that stays where it is. */
  aimAtStill(self: AircraftEntity, id: number, position: Vector3, out: Vector3): void {
    if (this.human) this.human.track(self, id, position, STILL, this.muzzleVelocity, this.pilot.now, this.pilot.dt, out);
    else out.copy(this.leadOnStill(self, position).dir);
  }

  private leadOnStill(self: AircraftEntity, position: Vector3): LeadSolution {
    const s = self.state;
    return leadSolution(s.position, s.velocity, position, STILL, null, this.muzzleVelocity, 1, this.lead);
  }

  /** Ornstein-Uhlenbeck aim wander, rotating dir by small angles. */
  private letAimWander(self: AircraftEntity, dir: Vector3): void {
    const { dt, profile, rng } = this.pilot;
    // A wounded pilot's aim wanders more.
    const sigma = profile.aimNoiseRad * (1 + 1.5 * self.damage.zones.pilot);
    const theta = 0.5;
    const k = Math.sqrt(2 * theta * dt) * sigma;
    this.wander.x += -theta * this.wander.x * dt + k * gauss(rng);
    this.wander.y += -theta * this.wander.y * dt + k * gauss(rng);
    const r = rightOf(self.state.orientation, _right);
    const u = upOf(self.state.orientation, new Vector3());
    const len = dir.length();
    dir.normalize().addScaledVector(r, this.wander.x).addScaledVector(u, this.wander.y).normalize().multiplyScalar(len);
  }

  /**
   * Work the guns for one tick: fire at his target, at any enemy who crosses the sights, or at
   * the balloon or ground target he is diving on (`strafing`).
   */
  work(self: AircraftEntity, world: WorldQuery, targetId: number | null, strafing: BalloonEntity | GroundTargetEntity | undefined): void {
    const c = self.controls;
    c.fireGuns = false;
    c.clearJam = false;
    if (!this.pilot.traits.hasFixedGuns) return;
    const guns = self.guns.filter((g) => self.spec.guns[g.mountIndex]?.mount !== 'flexible');
    if (guns.some((g) => g.jammed)) this.hammerAtJam(self);
    if (!guns.some((g) => !g.jammed && (g.roundsLeft > 0 || g.sparesLeft > 0))) return;
    const nose = forwardOf(self.state.orientation, new Vector3());
    const shot = this.hasShot(self, world, nose, targetId) || (strafing !== undefined && this.hasStillShot(self, nose, strafing));
    if (!shot || !lineOfFireClear(self, world, nose)) return;
    c.fireGuns = this.pullTrigger();
    if (c.fireGuns) this.pilot.stats.firingTime += this.pilot.dt;
  }

  private hammerAtJam(self: AircraftEntity): void {
    const { now, profile } = this.pilot;
    if (now < this.nextJamPress) return;
    self.controls.clearJam = true;
    this.nextJamPress = now + 1 / profile.jamClearRate;
  }

  /** Is an enemy in the sights: his target, or anyone he knows of who crosses them? */
  private hasShot(self: AircraftEntity, world: WorldQuery, nose: Vector3, targetId: number | null): boolean {
    const current = targetId != null ? aircraftAlive(world, targetId) : undefined;
    if (current && this.hasShotAt(self, world, nose, current, true)) return true;
    for (const id of this.perception.contacts.keys()) {
      const e = id === targetId ? undefined : aircraftAlive(world, id);
      if (e && this.hasShotAt(self, world, nose, e, false)) return true;
    }
    return false;
  }

  private hasShotAt(self: AircraftEntity, world: WorldQuery, nose: Vector3, e: AircraftEntity, current: boolean): boolean {
    const { now, dt, profile, tactics, rng, stats } = this.pilot;
    const s = self.state;
    const t = e.state;
    const r = t.position.distanceTo(s.position);
    if (r > 600) return false;
    // No shooting at a remembered target that cloud hides (glare alone doesn't stop a
    // burst at a man he was just fighting: D-074 "Not kept").
    if (!this.perception.contact(e.id)?.visible && cloudHides(s.position, t.position, world)) return false;
    const acc = current ? this.watchedAcc : null;
    const size = angularRadius(Math.max(3, e.spec.geometry.span * 0.4), r);
    leadSolution(s.position, s.velocity, t.position, t.velocity, acc, this.muzzleVelocity, 1, this.trueLead);
    if (current && r < 400 && angleBetween(nose, this.trueLead.dir) < size + 0.5 * DEG) stats.gunsSolutionTime += dt;
    // A human shoots at the man he is tracking, where he believes the lead is.
    if (this.human) return current && this.human.wantsFire(this.human.believedError(nose, e.id, now), size, r, now);
    // Perceived error: the pilot's own (imperfect) solution.
    leadSolution(s.position, s.velocity, t.position, t.velocity, acc, this.muzzleVelocity, this.leadScale, this.lead);
    const err = angleBetween(nose, this.lead.dir) + Math.abs(gauss(rng)) * profile.aimNoiseRad * 0.5;
    const range = (current ? profile.fireRange : profile.fireRange * 0.7) * tactics.fireRangeScale;
    const cone = profile.fireConeRad;
    if ((r < range && err < size + cone) || (r < range * 1.6 && err < size + cone * 0.3)) return true;
    // Burst in progress: keep firing while roughly on target.
    return now < this.burstUntil && r < range * 1.3 && err < size + cone * 2.5;
  }

  private hasStillShot(self: AircraftEntity, nose: Vector3, o: BalloonEntity | GroundTargetEntity): boolean {
    const r = o.position.distanceTo(self.state.position);
    const size = angularRadius(o.kind === 'balloon' ? 9 : 4, r);
    const range = o.kind === 'balloon' ? 480 : 450;
    const { now, profile } = this.pilot;
    if (this.human) return this.human.wantsFire(this.human.believedError(nose, o.id, now), size, r, now, range);
    return r < range && angleBetween(nose, this.leadOnStill(self, o.position).dir) < size + profile.fireConeRad;
  }

  /** With a shot on: he fires in bursts, and judges the lead afresh for each. Returns whether the guns fire. */
  private pullTrigger(): boolean {
    const { now, profile, tactics, rng } = this.pilot;
    if (this.human) {
      this.human.pull(now);
      return true;
    }
    if (now >= this.burstUntil && now >= this.burstNext) {
      this.burstUntil = now + profile.burstLength * tactics.burstScale * (0.7 + 0.6 * rng());
      this.burstNext = this.burstUntil + profile.burstPause * (0.7 + 0.6 * rng());
      this.leadScale = 1 - profile.leadError * (0.5 + rng());
    }
    return now < this.burstUntil;
  }
}

function aircraftAlive(world: WorldQuery, id: number): AircraftEntity | undefined {
  const e = world.getEntity(id);
  return e?.kind === 'aircraft' && isAlive(e) ? e : undefined;
}

/** No friend close to the line of fire. */
function lineOfFireClear(self: AircraftEntity, world: WorldQuery, nose: Vector3): boolean {
  for (const a of world.aircraft) {
    if (a === self || a.side !== self.side || !isAlive(a)) continue;
    const rel = _friend.copy(a.state.position).sub(self.state.position);
    const r = rel.length();
    if (r > 700) continue;
    if (angleBetween(nose, rel) < angularRadius(12, r) + 2 * DEG) return false;
  }
  return true;
}

function gauss(rng: () => number): number {
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
