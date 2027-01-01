/**
 * AIPilot: the per-aircraft AI controller (docs/ai.md "Inside a pilot").
 *
 *   mission layer  (waypoints, patrol, formation, escort, balloon/ground attack, RTB, landing)
 *        |  may be pre-empted by
 *   tactical layer (target selection, pursuit/gunnery, boom-and-zoom extend, defence)
 *        |  both emit a SteerCommand
 *   safety         (collision avoidance) -> Autopilot (stick/rudder/throttle, stall & ground protection)
 *   weapons        (burst discipline, jam clearing, gunners' targets, bomb release)
 */
import { Vector3 } from 'three';
import type { AIController, WingmanCommand, WorldQuery } from '../core/interfaces';
import type { AircraftEntity, Waypoint } from '../core/types';
import { Landing, Takeoff } from './airfield';
import { Autopilot, type SteerCommand } from './autopilot';
import { Formation } from './formation';
import { GoingHome, reasonToGoHome } from './goingHome';
import { GunnerTargets } from './gunnerTargets';
import { Guns } from './guns';
import { avoidCollisions, breakDirection, BREAK_LEAD_S } from './collisionAvoidance';
import { damageSum, fixedAmmoFraction } from './condition';
import { angleBetween, clamp, DEG, forwardOf, lerp, makeRng } from './math';
import { HumanAim } from './humanAim';
import { chooseDefensive, DefenceStreak, LOW_AGL, maneuverSteer, type DefenceMode, type Maneuver } from './maneuvers';
import {
  formationOffset,
  formationSteer,
  homeDirection,
  interceptSteer,
  levelOffAtDiveLimit,
  nearestFriendlyAerodrome,
  orbitSteer,
  toPointSteer,
  type LandingStage,
} from './navigation';
import { cloudHides, isAlive, isAttacking, likelySpottedBy, Perception, sunAngle, threatLevel } from './perception';
import {
  isVoluntaryRtb,
  pilotOf,
  registerPilot,
  type AIControllerOptions,
  type AIPhase,
  type AIStats,
  type Pilot,
  type PilotStatus,
  type RtbReason,
} from './pilot';
import { makeSkillProfile, skillValue, type SkillProfile } from './skill';
import { traitsFor, type AircraftTraits } from './traits';
import { TargetAttack } from './targetAttack';
import { aceTactics, attackSetupPoint, TACTICS_FLAGS, tacticsProfile, type TacticsProfile } from './tactics';
import { getCoefficients } from '../sim/coefficients';
import { blindSpot, canBomb, isBomber } from './bombing';
import { BombRun } from './bombRun';
import { BoomZoom } from './boomZoom';

/** Seconds of full-g break away from the merge before the extension. */
const BREAK_S = 0.8;
/** A bomber formation's leader flies at this fraction of his top speed (a lone machine cruises at 0.8). */
const BOMBER_FORMATION_SPEED = 0.72;

/** The escalation TACTICS_FLAGS selects (maneuvers.ts). */
function defenceMode(): DefenceMode {
  return TACTICS_FLAGS.defenceLadder ? 'ladder' : 'brake';
}

const _tmp = new Vector3();
const _tmp2 = new Vector3();
const _tmp3 = new Vector3();
const _rel = new Vector3();

export class AIPilot implements AIController, Pilot, PilotStatus {
  readonly entityId: number;
  debugState = 'init';
  phase: AIPhase = 'mission';
  readonly stats: AIStats = { gunsSolutionTime: 0, firingTime: 0, defendTime: 0, engageTime: 0, engageRecoverTime: 0, stalledTime: 0 };
  readonly traits: AircraftTraits;
  readonly profile: SkillProfile;
  readonly autopilot: Autopilot;
  readonly tactics: TacticsProfile;

  readonly opts: AIControllerOptions;
  readonly rng: () => number;
  now = 0;
  dt = 0;
  hitAt = -100;
  targetId: number | null = null;

  private readonly perception: Perception;
  private readonly guns: Guns;
  private readonly attack: TargetAttack;
  private readonly boomZoom: BoomZoom;
  private order: WingmanCommand | 'default' = 'default';
  private orderTargetId: number | null = null;

  private readonly formation = new Formation(this);
  /** Set if he started parked on a field. */
  private takeoff: Takeoff | null = null;
  private readonly landing = new Landing(this, this.formation);
  private wpIndex = 0;
  private patrolUntil = -1;
  private maneuver: Maneuver | null = null;
  private threatSince = -1;
  private threatId: number | null = null;
  private fixatedUntil = 0;
  private lastDamage = 0;
  private extendUntil = 0;
  private readonly goingHome = new GoingHome(this, this.landing);
  /** RTB reason to resume after fighting off an attacker on the way home. */
  private resumeRtb: RtbReason | null = null;
  private breakDir = new Vector3(0, 1, 0);
  private breakUntil = -1;
  private missionDone = false;
  /** Setting up an unseen attack on this target since this time. */
  private stalk: { targetId: number; since: number } | null = null;
  /** Defensive manoeuvres flown in a row against one attacker (escalation). */
  private readonly defenceStreak = new DefenceStreak();
  private loiter: Vector3 | null = null;
  private readonly bombRun = new BombRun(this, this.formation);
  /** Picks the gunners' targets; null without a flexible gun, or a sim to pass them to. */
  private readonly gunners: GunnerTargets | null;
  private readonly steer: SteerCommand = { dir: new Vector3(0, 0, -1), speed: Infinity };

  constructor(ac: AircraftEntity, opts: AIControllerOptions) {
    this.entityId = ac.id;
    this.opts = opts;
    this.traits = traitsFor(ac.spec);
    this.profile = makeSkillProfile(skillValue(opts.skill, opts.role, opts.realism));
    this.perception = new Perception(this.profile, ac);
    this.tactics = tacticsProfile(this.profile.t, opts.tactics ?? aceTactics(opts.aceId));
    this.rng = makeRng(opts.seed ?? ac.id * 7919 + 13);
    // Its own stream, so the pilot's decisions draw the same numbers either way.
    const human = opts.human ? new HumanAim(opts.human, makeRng((opts.seed ?? ac.id * 7919 + 13) ^ 0x5eed)) : null;
    this.guns = new Guns(this, this.perception, human);
    this.attack = new TargetAttack(this, this.guns);
    this.boomZoom = new BoomZoom(this, this.guns);
    this.gunners = opts.setGunnerTarget && this.traits.hasFlexibleGun ? new GunnerTargets(opts.setGunnerTarget) : null;
    this.autopilot = new Autopilot(
      this.traits,
      this.profile.maxG,
      this.profile.groundMargin,
      ac.spec.performance.rollRate,
      ac.spec.performance.pitchRate,
      opts.controlLaw === 'generic' ? null : getCoefficients(ac.spec),
    );
    this.autopilot.diveCaution = this.profile.t;
    this.lastDamage = damageSum(ac);
    // Parked on a field at mission start: take off first.
    if (ac.state.onGround && ac.state.airspeed < 5) {
      this.phase = 'takeoff';
      this.takeoff = new Takeoff(this, this.formation, this.autopilot, ac);
    }
    registerPilot(ac, this);
  }

  command(cmd: WingmanCommand, targetId?: number): void {
    this.order = cmd;
    this.orderTargetId = targetId ?? null;
    if (cmd === 'attack-my-target' && targetId != null) this.targetId = targetId;
    if (cmd === 'form-up' || cmd === 'cover-me') this.targetId = null;
    if (cmd === 'return-home') this.startRtb('ordered home');
  }

  // =====================================================================
  update(self: AircraftEntity, world: WorldQuery, dt: number): void {
    this.now = world.time;
    this.dt = dt;
    const c = self.controls;
    if (!isAlive(self)) {
      this.phase = 'out';
      c.fireGuns = false;
      c.throttle = 0;
      c.pitch = c.roll = c.yaw = 0;
      this.debugState = 'out';
      return;
    }
    if (this.phase === 'landed') {
      c.fireGuns = false;
      c.throttle = 0;
      c.pitch = 0.3;
      c.roll = c.yaw = 0;
      this.debugState = 'landed';
      return;
    }
    // Ordered home before he is airborne, he is no longer in 'takeoff'.
    if (this.phase === 'takeoff' && this.takeoff) {
      this.perception.sweep(self, world, this.rng);
      if (this.takeoff.fly(self, world, this.steer)) {
        this.debugState = `takeoff${self.state.onGround ? ' roll' : ' climb'}`;
        return;
      }
      this.phase = 'mission';
    }

    this.perception.sweep(self, world, this.rng);
    this.checkDamage(self, world);
    this.checkDisengage(self, world);
    this.decide(self, world);

    const steer = this.steer;
    steer.aim = false;
    steer.maxG = undefined;
    steer.minAgl = undefined;
    steer.aggression = 1;
    steer.lowLevel = false;
    steer.minSpeed = undefined;
    steer.maxPerformance = false;
    steer.landing = false;
    steer.speed = Infinity;
    this.computeSteer(self, world, steer);
    // A bomber leading a formation flies slower than a lone machine, so his formation can keep station.
    if (this.opts.task === 'bomb' && this.phase !== 'landing' && this.phase !== 'defend' && this.formation.leads(self, world))
      steer.speed = Math.min(steer.speed, this.traits.maxSpeed * BOMBER_FORMATION_SPEED);
    if (this.opts.avoidCollisions !== false) avoidCollisions(this, self, world, steer);
    this.autopilot.fly(self, steer, world, dt);

    this.guns.work(self, world, this.targetId, this.attack.divingOn(world));
    this.gunners?.update(self, world);
    this.bombRun.release(self, world);
    if (this.phase === 'defend') this.stats.defendTime += dt;
    if (this.phase === 'engage' || this.phase === 'extend') {
      this.stats.engageTime += dt;
      if (this.autopilot.recovering) this.stats.engageRecoverTime += dt;
    }
    if (self.state.stalled) this.stats.stalledTime += dt;
    this.debugState = `${this.phase}${this.targetId != null ? ` #${this.targetId}` : ''}${this.maneuver ? ` ${this.maneuver.kind}` : ''}${this.autopilot.recovering ? ' recover' : ''}${this.autopilot.groundEmergency ? ' pull-up' : ''}`;
  }

  // =====================================================================
  // Perception-driven state
  // =====================================================================

  private checkDamage(self: AircraftEntity, world: WorldQuery): void {
    const d = damageSum(self);
    if (d > this.lastDamage + 1e-6) {
      this.hitAt = this.now;
      const att = self.damage.lastAttackerId;
      if (att != null) {
        const e = world.getEntity(att);
        this.perception.notice(att, this.now, e?.kind === 'aircraft' ? e : undefined);
        if (e && e.kind === 'aircraft') this.threatId = att;
      }
    }
    this.lastDamage = d;
  }

  private checkDisengage(self: AircraftEntity, world: WorldQuery): void {
    if (this.phase === 'rtb' || this.phase === 'landing') return;
    const reason = reasonToGoHome(this, self);
    if (!reason) return;
    // A bomber hurt but still flying keeps his place in the formation, which is his best
    // protection and goes home when the job is done; only a failing engine, fire or fuel sends him off alone.
    if ((reason === 'wounded' || reason === 'airframe damaged') && this.formation.holds(self, world)) return;
    this.startRtb(reason);
  }

  private startRtb(reason: RtbReason): void {
    if (this.phase === 'landing' || this.phase === 'landed') return;
    this.goingHome.reason = reason;
    this.phase = 'rtb';
    this.targetId = null;
  }

  private decide(self: AircraftEntity, world: WorldQuery): void {
    const known = this.perception.knownEnemies(world);
    const { attacker, threat } = this.worstThreat(self, world, known);
    const pressingOn = this.pressesOn(self, world, attacker);
    const steady = this.formation.holds(self, world);
    if (steady && this.phase === 'defend') {
      this.maneuver = null;
      this.phase = 'mission';
    }
    if (threat >= this.profile.defensiveThreshold && !pressingOn && !steady) {
      if (this.threatSince < 0) this.threatSince = this.now;
      if (this.now - this.threatSince >= this.profile.reactionDelay) {
        this.defend(self, world, attacker);
        return;
      }
    } else {
      this.threatSince = -1;
    }
    if (this.maneuver && this.now < this.maneuver.until && (this.phase === 'defend' || this.phase === 'rtb')) return;
    this.maneuver = null;
    if (this.phase === 'defend') {
      // Threat gone: counter-attack the attacker if we're a fighter, else resume.
      this.phase = 'mission';
      if (attacker && this.canEngage() && this.traits.hasFixedGuns) this.targetId = attacker.id;
    }

    if (this.phase === 'landing') return;
    if (this.phase === 'rtb') this.turnOnPursuer(self, world, known);
    else if (this.phase !== 'extend' || this.now >= this.extendUntil) this.engage(self, world, known);
  }

  /** The enemy who threatens him most. A man who has just hit him counts as the worst there is. */
  private worstThreat(self: AircraftEntity, world: WorldQuery, known: AircraftEntity[]): { attacker?: AircraftEntity; threat: number } {
    if (this.now - this.hitAt < 1.5 && this.threatId != null) {
      const e = world.getEntity(this.threatId);
      if (e?.kind === 'aircraft' && isAlive(e)) return { attacker: e, threat: 1 };
    }
    let threat = 0;
    let attacker: AircraftEntity | undefined;
    for (const e of known) {
      const t = threatLevel(self, e);
      if (t > threat) {
        threat = t;
        attacker = e;
      }
    }
    return { attacker, threat };
  }

  /** Does he carry on attacking with an enemy behind him? Not once he has been hit. */
  private pressesOn(self: AircraftEntity, world: WorldQuery, attacker: AircraftEntity | undefined): boolean {
    const p = this.profile;
    const engaged = this.phase === 'engage';
    const hit = this.now - this.hitAt <= 1.5;
    // Target fixation: novices sometimes ignore what's behind them while attacking.
    if (engaged && this.now >= this.fixatedUntil && this.rng() < p.fixation * 0.05) this.fixatedUntil = this.now + 2.5;
    if (hit) return false;
    if (this.now < this.fixatedUntil) return true;
    // Experienced pilots press home a good attack unless the threat is right on them.
    if (!engaged || this.targetId == null || !attacker || attacker.id === this.targetId) return false;
    const tgt = world.getEntity(this.targetId);
    if (tgt?.kind !== 'aircraft') return false;
    _rel.copy(tgt.state.position).sub(self.state.position);
    const onTarget = _rel.length() < 350 && angleBetween(forwardOf(self.state.orientation, _tmp), _rel) < 20 * DEG;
    return onTarget && attacker.state.position.distanceTo(self.state.position) > lerp(250, 450, 1 - p.t);
  }

  /** Under attack, and he has reacted: pick a manoeuvre, or keep flying the one he is in. */
  private defend(self: AircraftEntity, world: WorldQuery, attacker: AircraftEntity | undefined): void {
    const goingHome = this.phase === 'rtb';
    const expired = !this.maneuver || this.now >= this.maneuver.until;
    // A new manoeuvre when the last has run out, or at once on turning to defend. On the
    // way home the phase stays 'rtb', so there only an expired manoeuvre is replaced.
    if (!expired && (this.phase === 'defend' || goingHome)) return;
    // Aces reverse onto an attacker that has overshot.
    if (attacker && this.profile.t > 0.6 && this.phase === 'defend' && this.overshot(self, attacker)) {
      this.maneuver = null;
      this.threatSince = -1;
      this.targetId = attacker.id;
      this.phase = 'engage';
      return;
    }
    const agl = self.state.heightAboveGround;
    // Count manoeuvres in a row against the same attacker: one that is still behind us
    // after a break gets something else (TACTICS_FLAGS.escalateDefence).
    const st = this.defenceStreak;
    const level = st.level(attacker?.id, this.now);
    // Not on the way home: a hurt pilot's job is to get there (or into cloud), and an
    // escalated spiral would drop him out of the bottom of a refuge cloud.
    const escalation =
      TACTICS_FLAGS.escalateDefence && !goingHome
        ? { level, lastKind: st.lastKind, lastSide: st.lastSide, mode: defenceMode(), reversal: TACTICS_FLAGS.defenceReversal }
        : undefined;
    this.maneuver = chooseDefensive(
      self,
      attacker,
      this.traits,
      this.profile,
      agl,
      this.now,
      this.rng,
      agl < LOW_AGL ? homeDirection(self, world) : undefined,
      TACTICS_FLAGS.meetBounce,
      escalation,
    );
    st.started(attacker?.id, this.maneuver, level);
    if (!goingHome) this.phase = 'defend';
    this.threatId = attacker?.id ?? null;
  }

  /**
   * Going home because the job is done (or ordered home) is no reason not to fight back: a
   * healthy fighter with ammunition turns on a scout that is attacking it or its flight,
   * instead of being shot in the back all the way to the lines.
   */
  private turnOnPursuer(self: AircraftEntity, world: WorldQuery, known: AircraftEntity[]): void {
    if (!isVoluntaryRtb(this.goingHome.reason) || !this.canFightBack(self)) return;
    const leader = this.formation.leader(self, world);
    const threat = known.find(
      (e) =>
        e.spec.role === 'fighter' &&
        e.state.position.distanceTo(self.state.position) < 1200 &&
        (isAttacking(e, self, 1000) || (leader !== null && isAttacking(e, leader, 1000))),
    );
    if (!threat) return;
    this.resumeRtb = this.goingHome.reason;
    this.goingHome.reason = null;
    this.targetId = threat.id;
    this.phase = 'engage';
  }

  /** Take on the best target there is, or go back to what he was doing. */
  private engage(self: AircraftEntity, world: WorldQuery, known: AircraftEntity[]): void {
    const target = this.chooseTarget(self, world, known);
    this.targetId = target?.id ?? null;
    if (target) {
      this.phase = 'engage';
      return;
    }
    if (this.phase !== 'engage' && this.phase !== 'extend') return;
    this.phase = 'mission';
    // Fought off an attacker on the way home: carry on home.
    if (this.resumeRtb !== null) {
      const reason = this.resumeRtb;
      this.resumeRtb = null;
      this.startRtb(reason);
    }
  }

  /** Fit to turn and fight: ammunition, airframe and pilot in reasonable shape. */
  private canFightBack(self: AircraftEntity): boolean {
    if (!this.canEngage()) return false;
    if (self.damage.pilotWounded || self.damage.smoking || self.damage.onFire) return false;
    return fixedAmmoFraction(self) > 0.2 && damageSum(self) < 0.6;
  }

  private canEngage(): boolean {
    const task = this.opts.task;
    if (task === 'recon' || task === 'bomb') return false;
    if (!this.traits.hasFixedGuns) return false;
    return this.order !== 'form-up';
  }

  private overshot(self: AircraftEntity, attacker: AircraftEntity): boolean {
    _rel.copy(attacker.state.position).sub(self.state.position);
    const f = forwardOf(self.state.orientation, _tmp);
    return _rel.length() < 600 && angleBetween(f, _rel) < 70 * DEG;
  }

  private chooseTarget(self: AircraftEntity, world: WorldQuery, known: AircraftEntity[]): AircraftEntity | null {
    if (!this.canEngage()) return null;
    const leader = this.formation.leader(self, world);
    const ordered = this.orderedTarget(world);
    if (ordered) return ordered;
    if (known.length === 0 || this.keepsToHisRun(self, known)) return null;

    const beat = this.beat(self, world, leader);
    let best: AircraftEntity | null = null;
    let bestScore = -Infinity;
    for (const e of known) {
      if (!this.isOurs(self, e, leader, beat)) continue;
      const s = this.targetScore(self, world, e, leader, beat.escortees);
      if (s > bestScore) {
        bestScore = s;
        best = e;
      }
    }
    return best;
  }

  private orderedTarget(world: WorldQuery): AircraftEntity | null {
    if (this.order !== 'attack-my-target' || this.orderTargetId == null) return null;
    const e = world.getEntity(this.orderTargetId);
    if (e?.kind === 'aircraft' && isAlive(e)) {
      this.perception.notice(e.id, this.now, e);
      return e;
    }
    this.order = 'engage-at-will';
    return null;
  }

  /**
   * Balloon/ground-attack flights ignore distant scouts, but break off a low-level run to fight
   * any that close in: strafing with a scout on your tail is how balloon-busters died.
   */
  private keepsToHisRun(self: AircraftEntity, known: AircraftEntity[]): boolean {
    const task = this.opts.task;
    if ((task !== 'balloon-attack' && task !== 'ground-attack') || this.phase === 'engage') return false;
    return !known.some((e) => {
      const r = e.state.position.distanceTo(self.state.position);
      // Nearly there: press it home unless someone is right on us.
      if (this.attack.committed) return r < 500 && isAttacking(e, self, 600);
      return (e.spec.role === 'fighter' && r < 1500) || (r < 1000 && isAttacking(e, self, 1000));
    });
  }

  /** Where he looks for a fight, and whom he guards: by his task, his orders and what his leader does. */
  private beat(self: AircraftEntity, world: WorldQuery, leader: AircraftEntity | null): Beat {
    const escortees = this.opts.task === 'escort' ? this.escortees(self, world) : [];
    const follows = leader !== null && this.order === 'default';
    // Wingmen join in when the leader engages or enemies close on the flight.
    const waits = follows && pilotOf(leader)?.phase !== 'engage';
    return {
      anchor: follows ? leader.state.position : self.state.position,
      radius: waits || escortees.length ? 1800 : this.profile.spotRange,
      escortees,
      guardsBombers: escortees.length > 0 && world.getFlight(escortees[0].flightId)?.task === 'bomb',
    };
  }

  /** Is `e` his to fight, going by his beat? */
  private isOurs(self: AircraftEntity, e: AircraftEntity, leader: AircraftEntity | null, beat: Beat): boolean {
    const { escortees, radius } = beat;
    const at = e.state.position;
    const r = at.distanceTo(self.state.position);
    if (this.order === 'cover-me' && leader) return isAttacking(e, leader, 1000) || (r < 500 && isAttacking(e, self, 600));
    // Bombers' escorts stay with them (docs/ai.md "Bombers"): they go for a scout coming at
    // the bombers or at themselves, and let one that runs off, or only shadows, go.
    if (beat.guardsBombers)
      return (
        escortees.some((m) => isAttacking(e, m, 1500) || (e.id === this.targetId && m.state.position.distanceTo(at) < 1200)) ||
        (r < 700 && isAttacking(e, self, 700))
      );
    if (escortees.length) return r < 700 || escortees.some((m) => m.state.position.distanceTo(at) < radius);
    return r < 900 || at.distanceTo(beat.anchor) < radius;
  }

  /** How good a target `e` is: near, a danger to us or ours, hurt, to his taste, and not already taken. */
  private targetScore(
    self: AircraftEntity,
    world: WorldQuery,
    e: AircraftEntity,
    leader: AircraftEntity | null,
    escortees: AircraftEntity[],
  ): number {
    const attacksLeader = leader !== null && isAttacking(e, leader);
    const attacksMe = isAttacking(e, self);
    let s = 1 / (1 + e.state.position.distanceTo(self.state.position) / 800);
    if (attacksLeader) s += 0.6;
    for (const m of escortees) if (isAttacking(e, m, 900)) s += 0.7;
    if (attacksMe) s += 0.4;
    if (damageSum(e) > 0.3 || e.damage.smoking) s += 0.25;
    if (this.opts.task === 'defend') {
      if (e.spec.role !== 'fighter') s += isBomber(e) ? 0.9 : 0.5;
      // Interceptors are sent for the bombers: their escort, if it isn't attacking us or ours, can wait.
      else if (!attacksMe && !attacksLeader && this.escortsBombers(e, world) && !attacksFlightOf(self, e, world)) s -= 0.3;
    }
    if (this.traits.style === 'energy' && e.state.position.y > self.state.position.y + 500) s -= 0.2;
    // Signatures: stragglers (nobody of his own within 800 m) and two-seaters.
    const { twoSeaterBias, stragglerBias } = this.tactics;
    if (twoSeaterBias && e.spec.geometry.crew >= 2) s += twoSeaterBias;
    if (stragglerBias && isAlone(e, world)) s += stragglerBias;
    // Spread targets across the flight. Strongly prefer an unengaged enemy: a whole flight
    // piling onto the leader is how a patrol leader dies in the first minute.
    for (const a of world.aircraft) if (a !== self && a.side === self.side && pilotOf(a)?.targetId === e.id) s -= 0.35;
    return e.id === this.targetId ? s * 1.4 : s;
  }

  /** Is `e` flying escort to a bomber flight? */
  private escortsBombers(e: AircraftEntity, world: WorldQuery): boolean {
    const f = world.getFlight(e.flightId);
    return f?.task === 'escort' && !!f.escortFlightId && world.getFlight(f.escortFlightId)?.task === 'bomb';
  }

  private escortees(self: AircraftEntity, world: WorldQuery): AircraftEntity[] {
    const f = world.getFlight(self.flightId);
    const id = f?.escortFlightId;
    if (!id) return [];
    return world.aircraft.filter((a) => a.flightId === id && isAlive(a));
  }

  // =====================================================================
  // Steering
  // =====================================================================

  private computeSteer(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
    switch (this.phase) {
      case 'defend': {
        const att = this.threatId != null ? (world.getEntity(this.threatId) as AircraftEntity | undefined) : undefined;
        if (this.maneuver) maneuverSteer(this.maneuver, self, att?.kind === 'aircraft' ? att : undefined, this.now, this.rng, steer);
        return;
      }
      case 'engage':
      case 'extend':
        if (this.steerAttack(self, world, steer)) return;
        this.phase = 'mission';
        break;
      case 'rtb':
        if (this.maneuver && this.now < this.maneuver.until) {
          const att = this.threatId != null ? (world.getEntity(this.threatId) as AircraftEntity | undefined) : undefined;
          maneuverSteer(this.maneuver, self, att?.kind === 'aircraft' ? att : undefined, this.now, this.rng, steer);
          return;
        }
        this.goingHome.steer(self, world, steer);
        return;
      case 'landing':
        this.landing.steer(self, world, steer);
        return;
      default:
        break;
    }
    this.steerMission(self, world, steer);
  }

  private steerMission(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
    const leader = this.formation.leader(self, world);
    const maxSpd = this.traits.maxSpeed * 1.05;
    steer.maxG = Math.min(this.profile.maxG, 2.5);
    if (leader) {
      // Follow the leader, whatever he is doing (unless he's gone home without us).
      const slot = this.formation.slot(self, world, leader);
      const fs = formationSteer(self, leader, formationOffset(slot), maxSpd);
      steer.dir.copy(fs.dir);
      steer.speed = fs.speed;
      steer.maxG = fs.distance > 400 ? Math.min(this.profile.maxG, 3.5) : 3;
      this.phase = 'formation';
      if (this.opts.task === 'bomb') this.bombRun.steadyBehind(self, leader, steer);
      // A bomber keeps his place on the route, so if he has to lead he goes on from there.
      const lc = this.opts.task === 'bomb' ? pilotOf(leader) : undefined;
      if (lc && lc.waypoint > this.wpIndex) {
        this.wpIndex = lc.waypoint - 1;
        this.nextWaypoint();
      }
      return;
    }
    // Leader: escort station, else waypoints.
    if (this.opts.task === 'escort') {
      const es = this.escortees(self, world);
      // Job done once the charges are back over our lines and their leader is heading in to land
      // (his wingmen stay in formation on him until he's down).
      const chargesHome =
        es.length > 0 &&
        es.every((e) => world.sideOfFrontAt(e.state.position.x, e.state.position.z) === self.side) &&
        es.some((e) => {
          const ph = pilotOf(e)?.phase;
          return ph === 'rtb' || ph === 'landing' || ph === 'landed';
        });
      if (chargesHome) {
        this.startRtb('escort complete');
        return;
      }
      if (es.length) {
        const lead = es.reduce((a, b) => (a.id < b.id ? a : b));
        const fs = formationSteer(self, lead, new Vector3(0, 300, 250), maxSpd);
        steer.dir.copy(fs.dir);
        steer.speed = Math.max(fs.speed, this.traits.stallSpeed * 1.6);
        this.phase = 'escort';
        return;
      }
    }
    const flight = world.getFlight(self.flightId);
    const wps = flight?.waypoints ?? [];
    if (this.missionDone || this.wpIndex >= wps.length) {
      this.missionDone = true;
      if (wps.length === 0 && !this.opts.homeAerodromeId) {
        // No route: loiter where we are (quick-combat furballs).
        if (!this.loiter) this.loiter = self.state.position.clone().add(new Vector3(1200, 0, 0));
        steer.dir.copy(orbitSteer(self, this.loiter.x, this.loiter.z, this.loiter.y, 1200));
        steer.speed = this.traits.cruiseSpeed;
        this.phase = 'patrol';
        return;
      }
      this.startRtb('mission complete');
      this.goingHome.steer(self, world, steer);
      return;
    }
    const wp = wps[this.wpIndex];
    // Reset before waypoint dispatch: bombRun.overTarget, not phase, identifies a just-ended bomb run.
    this.phase = 'mission';
    if (this.bombRun.hold(self, world, steer)) return;
    const p = self.state.position;
    const dist = Math.hypot(wp.x - p.x, wp.z - p.z);
    switch (wp.action) {
      case 'patrol':
        if (this.orbitWaypoint(self, wp, dist, 1800, 240, 1500, steer)) return;
        break;
      case 'rendezvous':
        if (this.orbitWaypoint(self, wp, dist, 1500, 60, 1200, steer)) return;
        break;
      case 'attack-balloon':
      case 'attack-ground':
        if (dist < 5000) {
          if (!this.attack.steer(self, world, wp, steer)) return this.nextWaypoint();
          this.targetId = null;
          return;
        }
        break;
      case 'bomb':
        // Nothing (more) to drop, or nobody left to drop it: fly over it like a 'fly' waypoint.
        if (!canBomb(self)) {
          // His stick has just gone (or his bomb aimer with it): the run is over.
          if (dist < 700 || this.bombRun.overTarget) return this.nextWaypoint();
          break;
        }
        if (this.bombRun.steerRun(self, world, wp, steer)) return;
        return this.nextWaypoint();
      case 'land': {
        const a = nearestFriendlyAerodrome(self.side, wp.x, wp.z, world.date);
        if (a && dist < 5000) {
          this.landing.begin(self, world, a, steer);
          return;
        }
        break;
      }
      default:
        if (dist < 700) return this.nextWaypoint();
    }
    steer.dir.copy(toPointSteer(self, wp.x, wp.altitude, wp.z));
    steer.speed = this.traits.cruiseSpeed;
  }

  /**
   * Circle `wp` for its duration (or `seconds`) once within `reachM` of it, then go on to the
   * next. Returns false while still on the way there.
   */
  private orbitWaypoint(
    self: AircraftEntity,
    wp: Waypoint,
    dist: number,
    reachM: number,
    seconds: number,
    radiusM: number,
    steer: SteerCommand,
  ): boolean {
    if (dist >= reachM && this.patrolUntil <= 0) return false;
    if (this.patrolUntil < 0) this.patrolUntil = this.now + (wp.duration ?? seconds);
    if (this.now >= this.patrolUntil) {
      this.nextWaypoint();
      return true;
    }
    steer.dir.copy(orbitSteer(self, wp.x, wp.z, wp.altitude, radiusM));
    steer.speed = this.traits.cruiseSpeed;
    this.phase = 'patrol';
    return true;
  }

  private nextWaypoint(): void {
    this.wpIndex++;
    this.bombRun.leave();
    this.patrolUntil = -1;
    this.attack.leave();
  }

  /** Pursuit & gunnery against the current air target. Returns false if no target. */
  private steerAttack(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): boolean {
    const tgt = this.targetId != null ? world.getEntity(this.targetId) : undefined;
    if (!tgt || tgt.kind !== 'aircraft' || !isAlive(tgt)) {
      this.targetId = null;
      return false;
    }
    const s = self.state;
    const ts = tgt.state;
    this.guns.watch(tgt);
    _rel.copy(ts.position).sub(s.position);
    const r = _rel.length();
    const f = forwardOf(s.orientation, _tmp);
    const p = this.profile;
    steer.speed = Infinity;
    steer.maxG = p.maxG;
    steer.aggression = 1.2 + 0.4 * p.t;

    // Boom-and-zoom extension after a firing pass.
    if (this.phase === 'extend') {
      if (this.now < this.extendUntil) {
        this.extendAway(f, steer);
        return true;
      }
      this.phase = 'engage';
    }

    const tSpeed = ts.velocity.length();
    const closure = -_rel.dot(_tmp2.copy(ts.velocity).sub(s.velocity)) / Math.max(r, 1);
    const angleOff = angleBetween(ts.velocity, s.velocity);
    const passed = _rel.dot(f) < 0 && r < 300;

    // Too close: break off to avoid a collision. Head-on the two close at 100+ m/s, so the
    // break comes about two seconds out, not at 55 m (half a second, too late to dodge a
    // pilot who holds his line - as a human player shooting head-on does).
    if (closure > 3 && r < Math.max(55, closure * BREAK_LEAD_S)) {
      this.startExtend(2.5);
      this.startBreak(self, tgt, BREAK_S);
      steer.dir.copy(this.breakDir).addScaledVector(f, 0.35);
      return true;
    }
    if (this.followMemory(self, tgt, world, steer)) return true;
    if (this.boomZoom.suits(self, tgt)) {
      this.boomZoom.steer(self, tgt, world, steer);
      return true;
    }
    this.boomZoom.stop();
    // Energy fighters extend after a pass instead of turning.
    if (this.traits.style === 'energy' && p.t > 0.3 && passed && s.velocity.length() > tSpeed + 5 && angleOff > 60 * DEG) {
      this.startExtend(5 + 3 * this.rng());
      return true;
    }

    if (this.steerBlindSpot(self, tgt, world, steer, r)) return true;
    if (this.steerStalk(self, tgt, world, steer, r)) return true;
    // Aces gain height before engaging a distant enemy (and approach two-seaters from below).
    if (r > 1500 && p.energyTactics > 0.5 && s.position.y < ts.position.y + 250 && this.now - this.hitAt > 5) {
      const back = _tmp2.copy(ts.velocity).setY(0);
      if (back.lengthSq() > 1) back.normalize();
      const aim = ts.position
        .clone()
        .addScaledVector(back, -350)
        .add(new Vector3(0, 350, 0))
        .sub(s.position);
      steer.dir.copy(aim);
      steer.maxG = 3;
      return true;
    }

    if (r < 800) {
      this.guns.aimAt(self, tgt, steer.dir);
      steer.aim = true;
      // Overshoot guard: lag pursuit and throttle back when closing fast at high angle-off.
      // The lag point is a fraction of the range behind the target, so the nose stays on
      // the inside of its turn (a fixed 120 m would point outside it at longer range).
      if (r < 220 && closure > 18 && angleOff > 45 * DEG) {
        const behind = ts.position
          .clone()
          .addScaledVector(_tmp2.copy(ts.velocity).normalize(), -Math.min(60, 0.25 * r))
          .sub(s.position);
        steer.dir.copy(behind);
        steer.aim = false;
      }
      // Range hold on the six: close to ~110 m and stay there rather than overshooting.
      if (r < 450 && angleOff < 70 * DEG) steer.speed = Math.max(tSpeed + clamp((r - 110) * 0.2, -15, 40), this.traits.stallSpeed * 1.45);
      // Rear gunner caution: approach two-seaters from below.
      if (tgt.spec.geometry.crew >= 2 && r > 250 && p.t > 0.5) steer.dir.y -= 0.06;
    } else interceptSteer(self, tgt, steer.dir);
    levelOffAtDiveLimit(self, this.traits.maxSafeDiveSpeed, steer.dir);
    steer.minAgl = p.groundMargin * 0.6;
    return true;
  }

  /** First the break away from the merge, at full g; then extend level-ish. */
  private extendAway(f: Vector3, steer: SteerCommand): void {
    if (this.now < this.breakUntil) {
      steer.dir.copy(this.breakDir).addScaledVector(f, 0.35);
      return;
    }
    steer.dir
      .set(f.x, 0, f.z)
      .normalize()
      .add(new Vector3(0, 0.35, 0));
    steer.maxG = 3;
  }

  /**
   * Lost him at a distance (cloud, glare): fly to where he was heading, not where he is.
   * Close in, a pilot who loses sight under the nose or behind the wing still knows where
   * a man he was just fighting is, so the ordinary pursuit (and its collision care) runs,
   * unless it is cloud that hides him: then there is nothing to follow even at 100 m. The
   * head-on break above still uses the true geometry, so this can't fly him into a ram.
   */
  private followMemory(self: AircraftEntity, tgt: AircraftEntity, world: WorldQuery, steer: SteerCommand): boolean {
    const seen = this.perception.contact(tgt.id);
    if (!TACTICS_FLAGS.memoryPursuit || !seen || seen.visible || this.now - this.hitAt <= 1.5) return false;
    const from = self.state.position;
    if (seen.position.distanceTo(from) <= 350 && !cloudHides(from, tgt.state.position, world)) return false;
    const age = Math.min(this.now - seen.lastSeen, 8);
    steer.dir.copy(seen.position).addScaledVector(seen.velocity, age).sub(from);
    steer.maxG = Math.min(this.profile.maxG, 3.5);
    steer.minAgl = this.profile.groundMargin * 0.6;
    return true;
  }

  /**
   * Stalking (DECISIONS "Stalking and ace signatures"): a patient pilot who has seen his
   * target without being seen climbs to a setup point above it and, if he uses the sun,
   * round to where the target must look into it, then attacks from there. He goes in at
   * once if he is spotted, and when his patience runs out.
   */
  private steerStalk(self: AircraftEntity, tgt: AircraftEntity, world: WorldQuery, steer: SteerCommand, r: number): boolean {
    const tp = this.tactics;
    // The setup point itself is ~600-1,600 m out along the sun line, so only a target this
    // close ends the stalk.
    if (!TACTICS_FLAGS.stalk || tp.patience <= 0 || r < 500 || this.now - this.hitAt < 5) {
      if (r < 500) this.stalk = null;
      return false;
    }
    if (!this.stalk || this.stalk.targetId !== tgt.id) this.stalk = { targetId: tgt.id, since: this.now };
    if (this.now - this.stalk.since > tp.patience || likelySpottedBy(self, tgt, world)) return false;
    const s = self.state;
    const dh = s.position.y - tgt.state.position.y;
    const sun = world.sunDirection;
    const useSun = tp.sunUse >= 0.3 && sun !== undefined && sun.y > 0.05;
    if (!useSun) {
      if (dh >= tp.heightAdv * 0.8) return false;
      attackSetupPoint(tgt, world, tp.heightAdv + 60, 0, steer.dir).sub(s.position);
    } else {
      // Work round to the sun's bearing at a distance (beyond his spotting range), then run
      // in down the sun line: inside ~5-15° of the sun he is blind to us (perception glare).
      const sa = sunAngle(tgt.state.position, s.position, world);
      if (sa < 12 * DEG) {
        if (r < 650) return false;
        // In the glare: come down the sun line at him. The line moves with the target, so
        // fly a constant-bearing course along it: his velocity plus a closing speed c
        // toward him along the line (|v_t − c·sun| = our speed), plus a correction back
        // onto the line. Steering for a point on the line lags a crossing target and drifts
        // out of the glare (the attacker ended 30°+ off the sun at 600 m).
        // Solve with the speed of a powered dive, not the current one: a stalker slower
        // than a crossing target would otherwise find no closing speed and just fly
        // alongside him, sliding off the line.
        const vt = tgt.state.velocity;
        const S = Math.max(s.velocity.length(), this.traits.maxSpeed * 0.9);
        const vs = vt.dot(sun);
        const c = vs + Math.sqrt(Math.max(0, vs * vs - vt.lengthSq() + S * S));
        const off = _tmp2.copy(s.position).sub(tgt.state.position);
        off.addScaledVector(sun, -off.dot(sun)); // offset from the line, perpendicular to it
        // Below the line, climb back only gently: the 5° glare core is 100-200 m wide at
        // these ranges, and a speed-bleeding climb loses the run.
        if (off.y < 0) off.y *= 0.25;
        steer.dir.copy(vt).addScaledVector(sun, -Math.max(c, 10)).addScaledVector(off, -0.15);
        this.stalk.since = Math.max(this.stalk.since, this.now - tp.patience + 5);
        steer.speed = Infinity;
        steer.maxG = 3;
        steer.minAgl = this.profile.groundMargin;
        return true;
      }
      const rel = _tmp2.copy(s.position).sub(tgt.state.position).setY(0);
      const onBearing = rel.lengthSq() > 1 && rel.angleTo(new Vector3(sun.x, 0, sun.z)) < 15 * DEG;
      if (onBearing && dh >= tp.heightAdv * 0.8) {
        // On his sun bearing with the height: close in level until inside the glare.
        steer.dir.copy(tgt.state.position).sub(s.position);
        steer.dir.y = tgt.state.position.y + tp.heightAdv - s.position.y;
        steer.speed = Infinity;
        steer.maxG = 3;
        steer.minAgl = this.profile.groundMargin;
        return true;
      }
      attackSetupPoint(tgt, world, tp.heightAdv + 60, 1, steer.dir, clamp(r * 0.85, 1500, 3000)).sub(s.position);
    }
    const hd = Math.hypot(steer.dir.x, steer.dir.z);
    if (steer.dir.y > hd * 0.35) steer.dir.y = hd * 0.35;
    // Climb while short of the height; with it in hand, close at speed round into the sun.
    steer.speed = dh < tp.heightAdv * 0.8 ? Math.max(this.traits.bestClimbSpeed * 1.2, this.traits.cruiseSpeed * 0.8) : Infinity;
    steer.maxG = 3;
    steer.minAgl = this.profile.groundMargin;
    return true;
  }

  /**
   * Against a bomber (docs/ai.md "Bombers"): a pilot above novice works round to where the
   * fewest of its live gunners can bear, below and behind for most types (bombing.ts
   * blindSpot, from the station arcs), 300-600 m out, before he closes in to fire. Inside
   * 250 m, or once in that cone, the ordinary pursuit takes over.
   */
  private steerBlindSpot(self: AircraftEntity, tgt: AircraftEntity, world: WorldQuery, steer: SteerCommand, r: number): boolean {
    if (!TACTICS_FLAGS.blindSpot || this.profile.t < 0.3 || r < 250 || r > 1800 || !isBomber(tgt)) return false;
    const s = self.state;
    const ts = tgt.state;
    const spot = blindSpot(tgt, s.position, _tmp2);
    const from = _tmp3.copy(s.position).sub(ts.position);
    if (from.angleTo(spot.dir) < 25 * DEG) return false;
    const standoff = clamp(r * 0.7, 300, 600);
    const p = from.copy(ts.position).addScaledVector(spot.dir, standoff).addScaledVector(ts.velocity, 2);
    // Never below the ground margin: the spot under a low bomber is the ground.
    p.y = Math.max(p.y, world.groundHeightAt(p.x, p.z) + this.profile.groundMargin + 50);
    steer.dir.copy(p).sub(s.position);
    steer.speed = Infinity;
    steer.maxG = Math.min(this.profile.maxG, 4);
    steer.minAgl = this.profile.groundMargin * 0.6;
    return true;
  }

  private startExtend(seconds: number): void {
    this.phase = 'extend';
    this.extendUntil = this.now + seconds;
  }

  /** Commit to a break away from `other` (collisionAvoidance.ts). */
  private startBreak(self: AircraftEntity, other: AircraftEntity, seconds: number): void {
    breakDirection(self, other, this.breakDir);
    this.breakUntil = this.now + seconds;
  }

  get homeReason(): RtbReason | null {
    return this.goingHome.reason;
  }

  get landingStage(): LandingStage {
    return this.landing.stage;
  }

  get waypoint(): number {
    return this.wpIndex;
  }
}

/** Where a pilot looks for a fight, and the aircraft he guards. */
interface Beat {
  anchor: Vector3;
  radius: number;
  escortees: AircraftEntity[];
  guardsBombers: boolean;
}

function attacksFlightOf(self: AircraftEntity, e: AircraftEntity, world: WorldQuery): boolean {
  return world.aircraft.some((m) => m !== self && m.side === self.side && m.flightId === self.flightId && isAttacking(e, m));
}

/** Nobody of his own side within 800 m. */
function isAlone(e: AircraftEntity, world: WorldQuery): boolean {
  return !world.aircraft.some(
    (o) => o !== e && o.side === e.side && isAlive(o) && o.state.position.distanceToSquared(e.state.position) < 800 * 800,
  );
}

export function createAIController(ac: AircraftEntity, opts: AIControllerOptions): AIPilot {
  return new AIPilot(ac, opts);
}
