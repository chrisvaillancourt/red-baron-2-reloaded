/**
 * Scripted defensive manoeuvres. Each produces a desired flight-path
 * direction relative to the current attitude, so a "break" keeps turning
 * hard for its duration rather than aiming at a fixed point.
 *
 * Below LOW_AGL there is no height to trade: breaks are flown level (the
 * autopilot's own ground layer still decides whether over-banking is safe),
 * jinks keep their vertical wander small, there is no climbing turn, and an
 * energy fighter with a lead extends along the deck toward friendly lines,
 * where archie and small arms discourage a pursuer. (Flat scissors were
 * tried and measured worse: reversing at low speed hands a better-turning
 * attacker the shot; see DECISIONS "Low-level defence".)
 *
 * Escalation (TACTICS_FLAGS.escalateDefence, D-085): every turning manoeuvre turns toward
 * the attacker, so repeating them chains into a circle he can sit in. Measured against the
 * veteran autoplayer and a human-like pursuer, the hard break, the spiral and the brake
 * turn get a defender hit least (jinks, climbs, straight dives and scissors against a
 * better turner all get him hit more), so once a manoeuvre has not shaken the same attacker
 * he keeps turning: a veteran or ace closed on fast from close behind flies a brake turn
 * (above 500 m, throttled back to make the attacker overshoot); a pilot two manoeuvres in
 * reverses his turn while the attacker is lagging (TACTICS_FLAGS.defenceReversal), which
 * breaks up the circle at no measured cost; otherwise a spiral with plenty of height to
 * spare (never two running), else the break. Pilots above novice don't jink with a man
 * close behind. None of this applies on the way home: a hurt pilot's job is to get there,
 * or into cloud. TACTICS_FLAGS.defenceLadder swaps in the brief's ladder (scissors, dive
 * and zoom, climbing spiral, split-S by airframe) for A/B runs; it measured worst.
 */
import { Vector3 } from 'three';
import type { AircraftEntity } from '../core/types';
import { dirFromHeading, forwardOf, headingOf } from './math';
import type { SkillProfile } from './skill';
import { traitsFor, type AircraftTraits } from './traits';
import type { SteerCommand } from './autopilot';

export type ManeuverKind =
  | 'break'
  | 'climbing-turn'
  | 'split-s'
  | 'spiral'
  | 'jink'
  | 'extend'
  | 'brake-turn'
  | 'scissors'
  | 'dive-zoom'
  | 'reversal';

/** Height above ground below which defensive manoeuvres stay level. */
export const LOW_AGL = 350;

export interface Maneuver {
  kind: ManeuverKind;
  /** +1 = turn right, -1 = turn left. */
  side: 1 | -1;
  start: number;
  until: number;
  /** Heading at the start (split-S / extend reference). */
  heading0: number;
  nextReverse: number;
  /** Flown near the ground: keep it level. */
  low: boolean;
  /** Horizontal direction toward friendly lines (low-level extend). */
  homeDir?: Vector3;
  /** Brake turn: target airspeed, m/s (the autopilot's speed floor still applies). */
  brakeSpeed?: number;
  /** Dive-and-zoom: pull out and zoom once this airspeed (m/s) is reached. */
  zoomAt?: number;
  /** Dive-and-zoom: mission time the zoom began. */
  zoomSince?: number;
}

/**
 * Which escalation (TACTICS_FLAGS): `brake` keeps turning (brake turn, spiral, break);
 * `ladder` changes direction or plane by airframe (scissors, dive and zoom, climbing spiral,
 * split-S; the wave-9 brief's ladder, kept for A/B runs).
 */
export type DefenceMode = 'brake' | 'ladder';

/** A new defensive manoeuvre within this many seconds of the end of the last, against the same attacker, escalates. */
export const DEFENCE_STREAK_S = 8;

/**
 * Defensive manoeuvres flown in a row against one attacker, for the escalation. A manoeuvre
 * continues the streak when it starts within DEFENCE_STREAK_S of the end of the last one
 * (an 8 s extension still counts), and the last manoeuvre's kind and final turn direction
 * are kept after the controller has let it go.
 */
export class DefenceStreak {
  private attackerId = -1;
  private n = 0;
  private last: Maneuver | null = null;

  /** Escalation level of a manoeuvre starting now against `attackerId`: 0 = a fresh threat. */
  level(attackerId: number | undefined, now: number): number {
    if (attackerId == null || attackerId !== this.attackerId || !this.last) return 0;
    return now - this.last.until < DEFENCE_STREAK_S ? this.n + 1 : 0;
  }

  /** A manoeuvre has started against `attackerId` at `level`. */
  started(attackerId: number | undefined, m: Maneuver, level: number): void {
    this.attackerId = attackerId ?? -1;
    this.n = level;
    this.last = m;
  }

  get lastKind(): ManeuverKind | undefined {
    return this.last?.kind;
  }

  /** The way the last manoeuvre was turning when it ended (a jink or scissors changes side). */
  get lastSide(): 1 | -1 | undefined {
    return this.last?.side;
  }
}

/**
 * Escalating defence is on (TACTICS_FLAGS.escalateDefence). `level` counts manoeuvres flown
 * in a row against the same attacker: 0 = a fresh threat, 1 = the last one didn't shake him.
 */
export interface Escalation {
  level: number;
  /** The manoeuvre he just flew, if any, and the way it was turning when it ended. */
  lastKind?: ManeuverKind;
  lastSide?: 1 | -1;
  /** Default `brake`. */
  mode?: DefenceMode;
  /**
   * Brake mode: a pilot still not free after REVERSAL_LEVEL manoeuvres reverses his turn
   * when the attacker's nose has dropped behind him.
   */
  reversal?: boolean;
}

/** Brake turn: skill above this (veterans, aces), attacker inside this range (m), closing faster than this (m/s). */
const BRAKE_T = 0.45;
const BRAKE_RANGE_M = 300;
const BRAKE_CLOSING_MS = 2;
/** No brake turn below this height above ground (m): measured worse than the break low down. */
const BRAKE_AGL = 500;
/**
 * Escalation.reversal: after this many manoeuvres in a row that haven't shaken him, and only
 * while the attacker is lagging (his nose behind us, no shot), break the other way. Reversing
 * whenever a third manoeuvre came up got a defender hit twice as often per second of
 * tail-hold against the human-like pursuer; gated on lag it costs nothing measurable and
 * still breaks up the circle (docs/ai.md "Wave 9: defence").
 */
const REVERSAL_LEVEL = 2;
/** The attacker counts as lagging with his nose this far off us, rad (and behind us). */
const LAG_RAD = (10 * Math.PI) / 180;
/**
 * Escalate to a descending spiral only above this height above ground (m), and never twice
 * running: chained spirals took escalated fights down ~2.6 km a run and dragged pursuers
 * into the ground and the flak (docs/ai.md "Wave 9: defence").
 */
const SPIRAL_AGL = 1500;
/** With an enemy this close behind (m), pilots above novice don't jink (measured the worst defence). */
const NO_JINK_RANGE_M = 400;
/** Ladder: height above ground (m) for a dive and zoom, a split-S; no scissors below SCISSORS_AGL (D-060). */
const DIVE_AGL = 800;
const SPLIT_S_AGL = 1000;
const SCISSORS_AGL = 500;
/** Ladder: a dive only opens a gap he hasn't closed, from this range (m) out. */
const DIVE_GAP_M = 300;
/** Ladder: out-dives him by this much safe dive speed (m/s; the D.V does not, D-075); out-climbs by this many minutes to 3,000 m. */
const OUT_DIVE_MS = 4;
const OUT_CLIMB_MIN = 1;

const _f = new Vector3();
const _r = new Vector3();
const _rel = new Vector3();
const _v = new Vector3();

/** How long a manoeuvre is flown, s. The others last 3 to 5. */
const DURATION_S: Partial<Record<ManeuverKind, number>> = {
  'split-s': 6,
  extend: 8,
  jink: 5,
  'brake-turn': 4,
  scissors: 6,
  'dive-zoom': 12,
  reversal: 2.5,
};

const opposite = (side: 1 | -1): 1 | -1 => (side === 1 ? -1 : 1);

export function chooseDefensive(
  self: AircraftEntity,
  attacker: AircraftEntity | undefined,
  traits: AircraftTraits,
  profile: SkillProfile,
  agl: number,
  now: number,
  rng: () => number,
  homeDir?: Vector3,
  /** Experienced pilots turn up into an attacker diving from above. */
  meetBounce = false,
  /** Set when the same attacker survived the last manoeuvre and escalation is on. */
  escalation?: Escalation,
): Maneuver {
  const f = forwardOf(self.state.orientation, _f);
  let side: 1 | -1 = rng() < 0.5 ? 1 : -1;
  let range = Infinity;
  if (attacker) {
    _rel.copy(attacker.state.position).sub(self.state.position);
    range = _rel.length();
    // Turn toward the attacker's side to maximise angle-off and force an overshoot.
    side = _rel.dot(_r.set(-f.z, 0, f.x).normalize()) >= 0 ? 1 : -1;
  }
  // Camel/Dr.I-style torque: rotary types break right more readily.
  if (self.spec.performance.engineType === 'rotary' && rng() < 0.3) side = 1;
  const roll = rng();
  const skilled = !!escalation && profile.t >= 0.25 && !traits.isTwoSeater && !!attacker;
  const ladder = skilled && escalation.mode === 'ladder';
  let kind: ManeuverKind;
  if (!skilled || escalation.level < 1) {
    kind = firstManeuver(self, attacker, traits, profile.t, agl, range, roll, homeDir !== undefined, meetBounce);
  } else if (ladder) {
    kind = ladderStep(self, attacker, traits, profile, agl, range, homeDir);
    // A reversal is the point of the ladder: turn away from the attacker's side.
    if (kind === 'scissors') side = opposite(side);
  } else {
    // Closing speed of the attacker (m/s, positive = closing).
    const closing = -_rel.dot(_v.copy(attacker.state.velocity).sub(self.state.velocity)) / Math.max(range, 1);
    kind = escalate(profile, agl, range, closing, escalation, lagging(self, attacker));
    // Reverse the turn he was in, so the attacker's lead is suddenly wrong (after the rotary
    // torque bias above, which must not turn a reversal back into the same break).
    if (kind === 'reversal') side = opposite(escalation.lastSide ?? side);
  }
  // A jink with a man close behind keeps the aircraft nearly straight: the worst defence
  // measured. Pilots above novice turn instead when escalation is on.
  if (skilled && !ladder && kind === 'jink' && range < NO_JINK_RANGE_M) kind = agl > SPIRAL_AGL ? 'spiral' : 'break';
  return {
    kind,
    side,
    start: now,
    until: now + (DURATION_S[kind] ?? 3 + 2 * rng()),
    heading0: headingOf(f),
    nextReverse: now + 1 + rng(),
    low: agl < LOW_AGL,
    homeDir: homeDir ? homeDir.clone().setY(0).normalize() : undefined,
    ...(kind === 'brake-turn' ? { brakeSpeed: traits.stallSpeed * 1.45 } : {}),
    ...(kind === 'dive-zoom' ? { zoomAt: Math.min(traits.maxSafeDiveSpeed * 0.95, self.state.airspeed + 25) } : {}),
  };
}

/** His answer to an attacker he hasn't tried to shake yet, by skill `t`, height, airframe and a `roll` of the dice. */
function firstManeuver(
  self: AircraftEntity,
  attacker: AircraftEntity | undefined,
  traits: AircraftTraits,
  t: number,
  agl: number,
  range: number,
  roll: number,
  knowsHome: boolean,
  meetBounce: boolean,
): ManeuverKind {
  const energy = traits.style === 'energy';
  if (agl < LOW_AGL) {
    // Extending only works with a lead: a pursuer inside ~450 m just follows and shoots.
    const faster = !attacker || self.state.airspeed >= attacker.state.airspeed - 2;
    const canExtend = knowsHome && faster && range > 450;
    if (traits.isTwoSeater) return canExtend && roll < 0.4 ? 'extend' : roll < 0.7 ? 'jink' : 'break';
    if (t < 0.25) return roll < 0.6 ? 'break' : 'jink';
    return canExtend && energy && roll < 0.45 ? 'extend' : 'break';
  }
  if (traits.isTwoSeater) return roll < 0.6 ? 'jink' : 'break';
  // Dicta Boelcke: "if your opponent dives on you, do not try to evade his onslaught,
  // but fly to meet it": a climbing turn into a bounce from above (often out of the sun).
  const bounced = attacker && range < 1000 && attacker.state.position.y > self.state.position.y + 150;
  if (meetBounce && bounced && t > 0.6) return 'climbing-turn';
  if (t < 0.25) return roll < 0.45 ? 'break' : roll < 0.75 ? 'jink' : 'extend';
  if (energy && agl > 700 && roll < 0.45) return 'spiral';
  if (agl > 1000 && t > 0.6 && roll < 0.2) return 'split-s';
  return roll < 0.65 ? 'break' : roll < 0.85 ? 'climbing-turn' : 'jink';
}

/** Is `attacker` in lag, his nose pointing more than LAG_RAD behind us (no shot)? */
function lagging(self: AircraftEntity, attacker: AircraftEntity): boolean {
  const af = forwardOf(attacker.state.orientation, _v);
  const toUs = _rel.copy(self.state.position).sub(attacker.state.position).normalize();
  const off = Math.acos(Math.max(-1, Math.min(1, af.dot(toUs))));
  if (off < LAG_RAD) return false;
  // Pointing behind us: his nose's miss lies against our direction of flight.
  const v = self.state.velocity;
  return af.dot(v) - toUs.dot(v) * af.dot(toUs) < 0;
}

/**
 * The ladder (DefenceMode `ladder`): change direction or plane by airframe once a manoeuvre
 * hasn't shaken him. Scissors when he is close and we roll and turn about as well as he does,
 * a dive and zoom when we out-dive him and have a gap, a climbing spiral when we out-climb
 * him, a split-S with height to spare (veterans and aces), else a weave. Below 500 m (D-060:
 * no scissors low down) climb out, extend along the deck, or weave.
 */
function ladderStep(
  self: AircraftEntity,
  attacker: AircraftEntity,
  traits: AircraftTraits,
  profile: SkillProfile,
  agl: number,
  range: number,
  homeDir?: Vector3,
): ManeuverKind {
  const me = self.spec.performance;
  const him = attacker.spec.performance;
  const his = traitsFor(attacker.spec);
  const outClimbs = me.climbTo3000mMin <= him.climbTo3000mMin - OUT_CLIMB_MIN;
  const outDives = traits.maxSafeDiveSpeed >= his.maxSafeDiveSpeed + OUT_DIVE_MS;
  const faster = traits.maxSpeed >= his.maxSpeed + 2;
  if (agl < SCISSORS_AGL) {
    if (outClimbs && self.state.airspeed > traits.bestClimbSpeed + 6) return 'climbing-turn';
    if (agl < LOW_AGL && faster && homeDir) return 'extend';
    return 'jink';
  }
  // Scissors favour the pilot who rolls as fast and can fly slower (lighter wing loading).
  const scissorsOk = me.rollRate >= 0.8 * him.rollRate && me.massLoaded / me.wingArea <= (him.massLoaded / him.wingArea) * 1.1;
  if (range < DIVE_GAP_M && scissorsOk) return 'scissors';
  if (outDives && agl > DIVE_AGL && range >= DIVE_GAP_M) return 'dive-zoom';
  if (outClimbs) return 'climbing-turn';
  if (profile.t > 0.6 && agl > SPLIT_S_AGL) return 'split-s';
  return scissorsOk ? 'scissors' : 'jink';
}

/**
 * The escalated manoeuvre for a pilot the same attacker is still sitting behind. Measured
 * (docs/ai.md "Wave 9: defence"): the hard break and the descending spiral are the turns
 * that get a defender hit least, so he keeps turning, and a veteran or ace closed on fast
 * from close behind throttles back in the turn to make the attacker overshoot.
 */
function escalate(profile: SkillProfile, agl: number, range: number, closing: number, e: Escalation, lag: boolean): ManeuverKind {
  if (profile.t > BRAKE_T && agl > BRAKE_AGL && range < BRAKE_RANGE_M && closing > BRAKE_CLOSING_MS) return 'brake-turn';
  if (e.reversal && e.level >= REVERSAL_LEVEL && lag && e.lastKind !== 'reversal') return 'reversal';
  return agl > SPIRAL_AGL && e.lastKind !== 'spiral' ? 'spiral' : 'break';
}

/** Fill `out` with the steering for the manoeuvre at time `now`. */
export function maneuverSteer(
  m: Maneuver,
  self: AircraftEntity,
  attacker: AircraftEntity | undefined,
  now: number,
  rng: () => number,
  out: SteerCommand,
): void {
  const v = self.state.velocity;
  const fh = new Vector3(v.x, 0, v.z);
  if (fh.lengthSq() < 1) forwardOf(self.state.orientation, fh).setY(0);
  if (fh.lengthSq() < 1e-6) fh.set(0, 0, -1);
  fh.normalize();
  // Right of the horizontal track (not of the wing, which flips past 90 deg of bank).
  const rh = new Vector3(-fh.z, 0, fh.x);
  out.speed = Infinity;
  out.aim = false;
  out.aggression = 1.5;
  out.maxG = undefined;
  // Over-banking is gated by the autopilot on height above ground (sinkOk).
  out.maxPerformance = m.kind === 'break' || m.kind === 'reversal' || m.kind === 'spiral' || m.kind === 'split-s';
  switch (m.kind) {
    case 'break':
    case 'reversal':
      // Level (a touch nose-high) near the ground; slightly descending otherwise.
      out.dir
        .copy(rh)
        .multiplyScalar(m.side)
        .addScaledVector(fh, m.low ? 0.25 : 0.15)
        .add(new Vector3(0, m.low ? 0.03 : -0.08, 0));
      break;
    case 'climbing-turn':
      out.dir
        .copy(rh)
        .multiplyScalar(m.side * 0.8)
        .addScaledVector(fh, 0.4)
        .add(new Vector3(0, 0.45, 0));
      break;
    case 'spiral':
      out.dir
        .copy(rh)
        .multiplyScalar(m.side * 0.7)
        .addScaledVector(fh, 0.4)
        .add(new Vector3(0, -0.65, 0));
      break;
    case 'split-s': {
      const elapsed = now - m.start;
      if (elapsed < 3.5) {
        // Half-roll and pull through: aim down and back along the start heading.
        out.dir
          .copy(dirFromHeading(m.heading0))
          .multiplyScalar(-0.5)
          .add(new Vector3(0, -1, 0));
      } else {
        out.dir.copy(dirFromHeading(m.heading0 + Math.PI));
      }
      break;
    }
    case 'jink':
      if (now > m.nextReverse) {
        m.side = m.side === 1 ? -1 : 1;
        m.nextReverse = now + 0.9 + 0.8 * rng();
      }
      out.dir
        .copy(rh)
        .multiplyScalar(m.side)
        .addScaledVector(fh, 0.45)
        .add(new Vector3(0, (rng() - 0.5) * (m.low ? 0.08 : 0.3), 0));
      out.aggression = 1.5;
      break;
    case 'brake-turn':
      // The break, throttled back and a touch nose-high: he closes too fast to hold the
      // turn inside us and slides past, and we reverse onto him.
      out.dir
        .copy(rh)
        .multiplyScalar(m.side)
        .addScaledVector(fh, 0.15)
        .add(new Vector3(0, m.low ? 0.03 : 0.04, 0));
      out.speed = m.brakeSpeed ?? Infinity;
      out.maxPerformance = true;
      break;
    case 'scissors': {
      // Hard reversals every ~2 s, nose a touch high to bleed speed and make him overshoot.
      if (now > m.nextReverse) {
        m.side = m.side === 1 ? -1 : 1;
        m.nextReverse = now + 1.8 + 0.6 * rng();
      }
      out.dir
        .copy(rh)
        .multiplyScalar(m.side)
        .addScaledVector(fh, 0.2)
        .add(new Vector3(0, 0.08, 0));
      out.maxPerformance = true;
      break;
    }
    case 'dive-zoom': {
      // Push over into a steep dive off his line, then zoom once fast: a heavier, cleaner
      // airframe gains on him going down and keeps it coming up.
      const away = attacker ? _rel.copy(self.state.position).sub(attacker.state.position).setY(0).normalize() : fh.clone();
      if (m.zoomSince == null && self.state.airspeed >= (m.zoomAt ?? Infinity)) m.zoomSince = now;
      if (m.zoomSince == null) {
        out.dir
          .copy(fh)
          .multiplyScalar(0.6)
          .addScaledVector(away, 0.4)
          .normalize()
          .add(new Vector3(0, -0.75, 0));
      } else {
        out.dir.copy(fh).add(new Vector3(0, 0.8, 0));
        out.maxG = 4;
        if (now - m.zoomSince > 4) m.until = Math.min(m.until, now);
      }
      break;
    }
    case 'extend': {
      const away = attacker ? _rel.copy(self.state.position).sub(attacker.state.position).setY(0).normalize() : fh.clone();
      if (m.low && m.homeDir) {
        // Along the deck toward our lines, angled off the attacker's line of fire.
        out.dir
          .copy(m.homeDir)
          .multiplyScalar(0.7)
          .addScaledVector(away, 0.3)
          .setY(0)
          .normalize()
          .add(new Vector3(0, 0.02, 0));
      } else {
        out.dir.copy(away).add(new Vector3(0, m.low ? 0.02 : -0.12, 0));
      }
      break;
    }
  }
}
