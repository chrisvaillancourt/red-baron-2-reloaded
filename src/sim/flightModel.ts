/**
 * 6-DOF rigid-body flight model.
 *
 * Forces are computed from a lumped wing polar (coefficients.ts) in the body
 * frame; moments use an "acceleration form" (stiffness/damping/authority per
 * unit dynamic pressure, derived per type) so handling stays predictable while
 * keeping the physical couplings that matter for WWI aircraft: static
 * stability, stall/spin, dihedral, adverse yaw, rotary torque and gyroscopic
 * precession, damage asymmetry, and taildragger ground handling.
 *
 * Body frame: forward -Z, up +Y, right +X. angularVelocity is the physical
 * body-frame vector (right-hand rule): +x = nose up, +y = nose LEFT,
 * +z = roll LEFT. Internally the model works in pilot rates
 * q = pitch up, r = yaw right, p = roll right.
 */
import { Quaternion, Vector3 } from 'three';
import type { AircraftEntity, AircraftSpec, FlightEnvironment, FlightState, RealismSettings } from '../core/types';
import { dragCoefficient, getCoefficients, liftCoefficient, powerAtAltitude, propThrust, type FlightCoefficients } from './coefficients';
import { G } from './atmosphere';
import { bombMassNotAboard } from './bombs';

const DEG = Math.PI / 180;
export const SIM_DT = 1 / 120;

export type FailedPart = 'leftWing' | 'rightWing' | 'tail';

/** Per-aircraft hidden sim state (engine lag, timers). Read-only for other modules. */
export interface SimInternal {
  powerFrac: number;
  time: number;
  seed: number;
  overstress: number;
  failedPart: FailedPart | null;
  /** Aircraft has hit the ground after crashing / being shot down: frozen. */
  impacted: boolean;
  /** What happened at ground contact ('crashed', 'ditched', 'impact'). */
  impactKind: 'crashed' | 'ditched' | 'impact' | null;
  wasStalled: boolean;
  /** Latched developed spin. */
  spinning: boolean;
  spinDir: number;
  spinRecover: number;
}

const internals = new WeakMap<AircraftEntity, SimInternal>();

export function getSimInternal(ac: AircraftEntity): SimInternal {
  let it = internals.get(ac);
  if (!it) {
    it = {
      powerFrac: ac.state.onGround ? 0 : ac.controls.throttle,
      time: 0,
      seed: (ac.id * 2654435761) >>> 0,
      overstress: 0,
      failedPart: null,
      impacted: false,
      impactKind: null,
      wasStalled: false,
      spinning: false,
      spinDir: 1,
      spinRecover: 0,
    };
    internals.set(ac, it);
  }
  return it;
}

// Scratch objects (no allocation in the step loop).
const _wind = new Vector3();
const _vAir = new Vector3();
const _vb = new Vector3();
const _qInv = new Quaternion();
const _fBody = new Vector3();
const _fWorld = new Vector3();
const _liftDir = new Vector3();
const _tmp = new Vector3();
const _tmp2 = new Vector3();
const _p = new Vector3();
const _vp = new Vector3();
const _torque = new Vector3();
const _dq = new Quaternion();
const _right = new Vector3();
const _up = new Vector3();
const _fwd = new Vector3();

interface ContactPoint {
  r: Vector3;
  kind: 'wheel' | 'skid' | 'hard';
}

interface Contacts {
  points: ContactPoint[];
  /** No point is further than this from the aircraft's position, m. */
  reach: number;
}

const contactCache = new WeakMap<FlightCoefficients, Contacts>();

function contactsOf(co: FlightCoefficients, spec: AircraftSpec): Contacts {
  const known = contactCache.get(co);
  if (known) return known;
  const g = co.gear;
  const geo = spec.geometry;
  const lowY = geo.layout === 'monoplane' ? -0.15 : geo.layout === 'parasol' ? 0.7 : -0.4;
  const lowSpan = geo.lowerSpan > 0 ? geo.lowerSpan : geo.span;
  const points: ContactPoint[] = [
    { r: new Vector3(-g.halfTrack, g.mainY, g.mainZ), kind: 'wheel' },
    { r: new Vector3(g.halfTrack, g.mainY, g.mainZ), kind: 'wheel' },
    { r: new Vector3(0, g.tailY, g.tailZ), kind: 'skid' },
    { r: new Vector3(-lowSpan / 2, lowY, 0), kind: 'hard' },
    { r: new Vector3(lowSpan / 2, lowY, 0), kind: 'hard' },
    { r: new Vector3(0, -0.2, -0.36 * geo.length), kind: 'hard' },
    { r: new Vector3(0, Math.max(1.0, geo.gap + lowY), 0), kind: 'hard' },
    { r: new Vector3(-geo.span / 2, lowY + Math.max(geo.gap, 0.3), 0), kind: 'hard' },
    { r: new Vector3(geo.span / 2, lowY + Math.max(geo.gap, 0.3), 0), kind: 'hard' },
    { r: new Vector3(0, 1.1, 0.6 * geo.length), kind: 'hard' },
  ];
  const contacts = { points, reach: Math.max(...points.map((p) => p.r.length())) };
  contactCache.set(co, contacts);
  return contacts;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Deterministic smooth noise in [-1, 1] from time and a per-aircraft seed. */
function wobble(t: number, seed: number, k: number): number {
  const s = (seed % 1000) * 0.013 + k * 1.7;
  return Math.sin(t * (0.9 + k * 0.37) + s) * 0.6 + Math.sin(t * (2.3 + k * 0.51) + s * 2.1) * 0.4;
}

export function bankAngle(q: Quaternion): number {
  _right.set(1, 0, 0).applyQuaternion(q);
  _up.set(0, 1, 0).applyQuaternion(q);
  return Math.atan2(-_right.y, _up.y);
}

export function pitchAngle(q: Quaternion): number {
  _fwd.set(0, 0, -1).applyQuaternion(q);
  return Math.asin(clamp(_fwd.y, -1, 1));
}

/** Heading (rad, 0 = north, clockwise) of the body's forward axis. */
export function headingOf(q: Quaternion): number {
  _fwd.set(0, 0, -1).applyQuaternion(q);
  const h = Math.atan2(_fwd.x, -_fwd.z);
  return h < 0 ? h + Math.PI * 2 : h;
}

/** Orientation for a given heading (rad, clockwise from north), pitch and bank (rad, right-wing-down positive). */
export function orientationFrom(heading: number, pitch: number, bank = 0, out = new Quaternion()): Quaternion {
  const qy = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -heading);
  const qx = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch);
  const qz = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -bank);
  return out.copy(qy).multiply(qx).multiply(qz);
}

/**
 * Sustained load factor the pilot tolerates before greying out, for the game's
 * g-effect overlay: ~5.5 g fit, falling with wounds (z.pilot 0..1) to ~2.5 g.
 */
export function pilotGTolerance(ac: AircraftEntity): number {
  return 5.5 - 3 * ac.damage.zones.pilot;
}

/** Propeller slipstream dynamic pressure over the tail, Pa. */
function slipstreamQ(co: FlightCoefficients, thrust: number): number {
  return Math.min(2500, (thrust / co.propDiscArea) * 0.6);
}

/**
 * Tail dynamic pressure over free-stream dynamic pressure, (q + qSlip) / q, for the
 * aircraft's current power and speed. The pitch law settles where the *tail* angle of
 * attack (alpha * q / (q + qSlip)) meets the commanded AoA, so under power at low speed
 * the wing settles above the stick's commanded AoA by this ratio. A controller
 * inverting the pitch law (stickForAlpha) divides its desired wing AoA by it.
 */
export function tailPressureRatio(ac: AircraftEntity, env: FlightEnvironment): number {
  const co = getCoefficients(ac.spec);
  const s = ac.state;
  const V = Math.max(1, s.airspeed);
  const qd = 0.5 * env.airDensityAt(s.position.y) * V * V;
  const z = ac.damage.zones;
  let thrust: number;
  if ((ac.spec.performance.engineCount ?? 1) > 1) {
    thrust = multiEngine(ac, co, s.position.y, getSimInternal(ac), V * Math.cos(s.aoa), qd, true).thrust;
  } else {
    const engineAlive = !ac.damage.engineDead && z.engine < 1;
    const power = powerAtAltitude(co, s.position.y) * getSimInternal(ac).powerFrac * (1 - 0.75 * z.engine);
    thrust = engineAlive ? propThrust(co, power, V * Math.cos(s.aoa)) : 0;
  }
  return (qd + slipstreamQ(co, thrust)) / Math.max(qd, 1);
}

/** Damage of engine `i` of a multi-engine type: `damage.engines`, else the `engine` zone for all. */
function engineDamage(ac: AircraftEntity, i: number): number {
  return ac.damage.engines?.[i] ?? ac.damage.zones.engine;
}

function anyEngineAlive(ac: AircraftEntity): boolean {
  const n = ac.spec.performance.engineCount ?? 1;
  for (let i = 0; i < n; i++) if (engineDamage(ac, i) < 1) return true;
  return false;
}

/** Lateral position (body x, m) of engine `i` of `n`: spread evenly across ±nacelleOffsetX, left first. */
export function engineOffsetX(spec: AircraftSpec, i: number): number {
  const n = spec.performance.engineCount ?? 1;
  const off = spec.geometry.nacelleOffsetX ?? 0;
  return n <= 1 ? 0 : -off + (2 * off * i) / (n - 1);
}

/** What the engines deliver: shaft power (W), thrust and windmilling drag (N), and the yaw of an engine out (N m, + nose left). */
const _engines = { power: 0, thrust: 0, drag: 0, yaw: 0 };

/**
 * Multi-engine types: each engine delivers its share of `enginePowerHp` scaled by its own
 * damage, and a dead one windmills. Thrust and propeller drag act at each nacelle, so an
 * engine out yaws the aircraft toward it: `yaw` is the body-y moment (N m, + nose left).
 */
function multiEngine(
  ac: AircraftEntity,
  co: FlightCoefficients,
  altitude: number,
  it: SimInternal,
  uFwd: number,
  qd: number,
  fuelOk: boolean,
) {
  const n = ac.spec.performance.engineCount ?? 1;
  const perEngine = powerAtAltitude(co, altitude) / n;
  const disc = co.propDiscArea / n;
  const allDead = ac.damage.engineDead;
  _engines.power = 0;
  _engines.thrust = 0;
  _engines.drag = 0;
  _engines.yaw = 0;
  for (let i = 0; i < n; i++) {
    const e = engineDamage(ac, i);
    const alive = !allDead && e < 1 && fuelOk;
    let health = 1 - 0.75 * e;
    if (e > 0.5) health *= 0.65 + 0.35 * (0.5 + 0.5 * wobble(it.time * 6, it.seed, 6 + i * 11));
    const frac = alive ? it.powerFrac : 0;
    const power = perEngine * frac * health;
    const thrust = propThrust(co, power, uFwd);
    const drag = qd * disc * 0.05 * (1 - frac);
    _engines.power += power;
    _engines.thrust += thrust;
    _engines.drag += drag;
    // Thrust along -Z at body x gives a body-y moment x*T; drag along +Z gives -x*D.
    _engines.yaw += engineOffsetX(ac.spec, i) * (thrust - drag);
  }
  return _engines;
}

function singleEngine(ac: AircraftEntity, co: FlightCoefficients, it: SimInternal, uFwd: number, qd: number) {
  const damage = ac.damage.zones.engine;
  let health = 1 - 0.75 * damage;
  if (damage > 0.5) health *= 0.65 + 0.35 * (0.5 + 0.5 * wobble(it.time * 6, it.seed, 6));
  _engines.power = powerAtAltitude(co, ac.state.position.y) * it.powerFrac * health;
  _engines.thrust = propThrust(co, _engines.power, uFwd);
  _engines.drag = qd * co.propDiscArea * 0.05 * (1 - it.powerFrac);
  _engines.yaw = 0;
  return _engines;
}

/** The air this step: filled by `meetAir`, reused each call. */
const _air = {
  /** Airspeed, and the part of it along the nose (never negative), m/s. */
  speed: 0,
  forward: 0,
  /** Angle of attack and sideslip, rad. */
  alpha: 0,
  beta: 0,
  /** Density, kg/m³, and dynamic pressure, Pa. */
  rho: 0,
  qd: 0,
  /** How deep the wing is in the stall, 0..1. */
  stall: 0,
};
type Air = Readonly<typeof _air>;

/** How the air meets the aircraft. Leaves its body velocity in `_vb`, and the turn from world to body in `_qInv`. */
function meetAir(s: FlightState, env: FlightEnvironment, co: FlightCoefficients): Air {
  env.windAt(s.position, _wind);
  _vAir.copy(s.velocity).sub(_wind);
  _qInv.copy(s.orientation).invert();
  _vb.copy(_vAir).applyQuaternion(_qInv);
  const V = _vb.length();
  _air.speed = V;
  _air.forward = Math.max(0, -_vb.z);
  _air.alpha = V > 0.5 ? Math.atan2(-_vb.y, -_vb.z) : 0;
  _air.beta = V > 0.5 ? Math.asin(clamp(_vb.x / V, -1, 1)) : 0;
  _air.rho = env.airDensityAt(s.position.y);
  _air.qd = 0.5 * _air.rho * V * V;
  _air.stall = clamp((_air.alpha - co.alphaStall) / (4 * DEG), 0, 1);
  return _air;
}

/** Spool toward `throttle`, turn the propellers, burn fuel. Returns what the engines deliver (reused each call). */
function runEngines(
  ac: AircraftEntity,
  co: FlightCoefficients,
  it: SimInternal,
  realism: RealismSettings,
  throttle: number,
  { speed: V, forward: uFwd, qd }: Air,
  dt: number,
) {
  const s = ac.state;
  const dmg = ac.damage;
  const fuelOk = s.fuelL > 0 || !realism.limitedFuel;
  // A twin runs while either engine does (the `engine` zone holds the worst one).
  const multi = (ac.spec.performance.engineCount ?? 1) > 1;
  const alive = !dmg.engineDead && fuelOk && (multi ? anyEngineAlive(ac) : dmg.zones.engine < 1);
  const blipping = ac.controls.blip && co.isRotary;
  if (blipping) it.powerFrac = Math.min(it.powerFrac, 0.03);
  const target = alive && !blipping ? throttle : 0;
  it.powerFrac += (target - it.powerFrac) * Math.min(1, dt / co.engineLag);
  const out = multi ? multiEngine(ac, co, s.position.y, it, uFwd, qd, fuelOk) : singleEngine(ac, co, it, uFwd, qd);
  const rpmTarget =
    alive && !blipping
      ? co.rpmIdle + (co.rpmMax - co.rpmIdle) * Math.sqrt(it.powerFrac) * (0.9 + 0.1 * Math.min(1.3, V / co.vMax))
      : co.rpmMax * 0.35 * Math.min(1.3, V / co.vMax);
  s.engineRpm += (rpmTarget - s.engineRpm) * Math.min(1, dt / 0.7);
  if (realism.limitedFuel) {
    s.fuelL = Math.max(0, s.fuelL - co.fuelBurnFull * (0.25 + 0.75 * it.powerFrac) * dt - (dmg.fuelLeak ? 0.12 * dt : 0));
  }
  return out;
}

/** Map a desired angle of attack to the stick position that commands it (inverse of the pitch law). */
export function stickForAlpha(co: FlightCoefficients, alpha: number): number {
  if (alpha >= co.alphaTrim) return clamp((alpha - co.alphaTrim) / (co.alphaCmdMax - co.alphaTrim), 0, 1);
  return -clamp((co.alphaTrim - alpha) / (co.alphaTrim - co.alphaCmdMin), 0, 1);
}

/**
 * Mass the aircraft flies at, kg: `massLoaded` (which includes the full bomb load) less the
 * bombs not aboard, released or never loaded. Everything that needs the aircraft's mass or
 * weight (the flight model, autopilots' lift feed-forward, trim) should use this, not
 * `FlightCoefficients.mass` / `weight`, which are the full loaded figures.
 */
export function effectiveMass(ac: AircraftEntity): number {
  const co = getCoefficients(ac.spec);
  const lighter = bombMassNotAboard(ac);
  return lighter > 0 ? co.mass - lighter : co.mass;
}

/** Weight, N, at `effectiveMass`. */
export function effectiveWeight(ac: AircraftEntity): number {
  const lighter = bombMassNotAboard(ac);
  return lighter > 0 ? effectiveMass(ac) * G : getCoefficients(ac.spec).weight;
}

/**
 * A fresh flight state. Airborne, it is trimmed level at `massKg` (default `massLoaded`,
 * the full load); pass `effectiveMass` for an aircraft built with part of its bombs or none.
 */
export function createFlightState(
  spec: AircraftSpec,
  start: { x: number; z: number; altitude: number; heading: number; airspeed: number },
  env: FlightEnvironment,
  onGround: boolean,
  massKg?: number,
): FlightState {
  const co = getCoefficients(spec);
  const ground = env.groundHeightAt(start.x, start.z);
  const orientation = new Quaternion();
  const position = new Vector3();
  const velocity = new Vector3();
  let rpm: number;
  if (onGround) {
    orientationFrom(start.heading, co.gear.groundPitch, 0, orientation);
    position.set(start.x, ground + co.gear.cgHeight + 0.02, start.z);
    rpm = co.rpmIdle;
  } else {
    const alt = Math.max(start.altitude, ground + 50);
    const v = Math.max(start.airspeed, co.vStallSL * 1.3);
    const rho = env.airDensityAt(alt);
    const weight = massKg !== undefined ? massKg * G : co.weight;
    const cl = weight / (0.5 * rho * v * v * co.wingArea);
    const alpha = cl / co.clAlpha + co.alpha0;
    orientationFrom(start.heading, alpha, 0, orientation);
    position.set(start.x, alt, start.z);
    velocity.set(Math.sin(start.heading) * v, 0, -Math.cos(start.heading) * v);
    rpm = co.rpmMax * 0.85;
  }
  return {
    position,
    velocity,
    orientation,
    angularVelocity: new Vector3(),
    airspeed: velocity.length(),
    altitude: position.y,
    heightAboveGround: position.y - ground,
    aoa: 0,
    sideslip: 0,
    gLoad: 1,
    engineRpm: rpm,
    fuelL: spec.performance.fuelCapacityL,
    onGround,
    stalled: false,
  };
}

/** Advance one aircraft by dt (sub-stepped internally to <= 1/120 s). */
export function stepFlight(ac: AircraftEntity, env: FlightEnvironment, realism: RealismSettings, dt: number): void {
  if (dt <= 0) return;
  const n = Math.max(1, Math.ceil(dt / SIM_DT - 1e-6));
  const h = dt / n;
  for (let i = 0; i < n; i++) stepOnce(ac, env, realism, h);
}

const _stick = { pitch: 0, roll: 0, yaw: 0, throttle: 0, authority: 1 };
type Stick = Readonly<typeof _stick>;

/**
 * The stick, rudder and throttle as they reach the aircraft: a dead pilot's wander, a wounded one's are weak and shaky.
 * `authority`: how much the surfaces still do, 0..1.
 */
function readStick(ac: AircraftEntity, it: SimInternal, outOfControl: boolean): Stick {
  const c = ac.controls;
  const z = ac.damage.zones;
  const { time: t, seed } = it;
  _stick.pitch = clamp(c.pitch, -1, 1);
  _stick.roll = clamp(c.roll, -1, 1);
  _stick.yaw = clamp(c.yaw, -1, 1);
  _stick.throttle = ac.damage.pilotKilled ? c.throttle : clamp(c.throttle, 0, 1);
  _stick.authority = (1 - 0.7 * z.controls) * (1 - 0.5 * z.tail) * (outOfControl ? 0.6 : 1);
  if (outOfControl) {
    _stick.pitch = -0.25 + 0.35 * wobble(t, seed, 1);
    _stick.roll = 0.5 * wobble(t, seed, 2) + (seed & 1 ? 0.3 : -0.3);
    _stick.yaw = 0.4 * wobble(t, seed, 3);
  } else if (ac.damage.pilotWounded) {
    _stick.pitch = clamp(_stick.pitch * 0.85 + 0.06 * wobble(t, seed, 4), -1, 1);
    _stick.roll = clamp(_stick.roll * 0.85 + 0.06 * wobble(t, seed, 5), -1, 1);
  }
  return _stick;
}

/**
 * Spin mode (latched; never in relaxed). Entered from a stall with yaw rate `rRate`: any
 * uncoordinated stall on 'authentic', only with pro-spin rudder held on 'standard'.
 * Returns whether the aircraft is spinning.
 */
function updateSpin(
  it: SimInternal,
  onGround: boolean,
  level: RealismSettings['flightModel'],
  stick: Stick,
  air: Air,
  rRate: number,
  dt: number,
): boolean {
  const relaxed = level === 'relaxed';
  const authentic = level === 'authentic';
  if (!it.spinning && !relaxed && !onGround && air.stall > 0.4 && Math.abs(rRate) > 0.15) {
    const proSpin = stick.yaw * Math.sign(rRate);
    const uncoordinated = Math.abs(stick.yaw) > 0.3 || Math.abs(air.beta) > 4 * DEG;
    if (authentic ? uncoordinated && proSpin > -0.2 : proSpin > 0.5) {
      it.spinning = true;
      it.spinDir = rRate >= 0 ? 1 : -1;
      it.spinRecover = 0;
    }
  }
  if (!it.spinning) return false;
  // Recovery: stick forward + opposite rudder (authentic), or simply releasing pro-spin controls (standard).
  const against = stick.yaw * it.spinDir;
  const recovering = authentic ? stick.pitch < 0.2 && against < -0.3 : stick.pitch < 0.3 && against < 0.3;
  it.spinRecover = recovering ? it.spinRecover + dt : Math.max(0, it.spinRecover - dt);
  if (it.spinRecover > (authentic ? 1.5 : 0.6) || onGround || relaxed) it.spinning = false;
  return it.spinning;
}

/** What touching the ground comes to this step. */
type Touch = 'clear' | 'rolling' | 'crashed' | 'ditched';

/**
 * Wheels, skid, wingtips and airframe against the ground: adds their forces to `_fWorld` and the
 * body angular acceleration they cause to `angAcc`, until one of them makes it a crash.
 */
function touchGround(
  ac: AircraftEntity,
  env: FlightEnvironment,
  co: FlightCoefficients,
  level: RealismSettings['flightModel'],
  mass: number,
  angAcc: Vector3,
  dt: number,
): Touch {
  const s = ac.state;
  const dmg = ac.damage;
  const contacts = contactsOf(co, ac.spec);
  if (s.position.y - contacts.reach > (env.maxGroundHeight ?? Infinity)) return 'clear';
  const falling = dmg.destroyed || dmg.structuralFailure;
  const sinkLimit = level === 'relaxed' ? 7 : level === 'authentic' ? 3.8 : 4.8;
  let touch: Touch = 'clear';
  _fwd.set(0, 0, -1).applyQuaternion(s.orientation);
  for (const cp of contacts.points) {
    _p.copy(cp.r).applyQuaternion(s.orientation).add(s.position);
    const gh = env.groundHeightAt(_p.x, _p.z);
    const pen = gh - _p.y;
    if (pen <= 0) continue;
    if (gh <= 0.3) return 'ditched';
    if (falling) return 'crashed';
    // Velocity of the contact point.
    _tmp.copy(s.angularVelocity).cross(cp.r).applyQuaternion(s.orientation);
    _vp.copy(s.velocity).add(_tmp);
    if (cp.kind === 'hard') {
      // Wingtips (skids) tolerate a scrape; nose-over or inverted contact at speed is a crash.
      const isTip = Math.abs(cp.r.x) > 1;
      if (s.velocity.length() > (isTip ? 22 : 9)) return 'crashed';
      const wing = cp.r.x < 0 ? 'leftWing' : 'rightWing';
      if (isTip) dmg.zones[wing] = Math.min(0.9, dmg.zones[wing] + dt * 0.5);
    } else {
      if (cp.kind === 'wheel' && (_vp.y < -sinkLimit || Math.hypot(_vp.x, _vp.z) > Math.max(48, co.vStallSL * 2.3))) return 'crashed';
      touch = 'rolling';
    }
    contactForce(cp.kind === 'wheel', Math.max(0, 60 * mass * pen - 8 * mass * _vp.y));
    _fWorld.add(_tmp2);
    // Torque in body frame.
    _tmp2.applyQuaternion(_qInv);
    _torque.copy(cp.r).cross(_tmp2);
    angAcc.x += _torque.x / co.inertiaPitch;
    angAcc.y += _torque.y / co.inertiaYaw;
    angAcc.z += _torque.z / co.inertiaRoll;
  }
  return touch;
}

/**
 * Load `fn` (N) and friction at a contact point moving at `_vp`, into `_tmp2`: wheels roll along
 * the heading (`_fwd`) and resist sideways; skid and hard points drag.
 */
function contactForce(wheel: boolean, fn: number): void {
  _tmp2.set(0, fn, 0);
  const fl = Math.hypot(_fwd.x, _fwd.z) || 1;
  const hx = _fwd.x / fl;
  const hz = _fwd.z / fl;
  const vAlong = _vp.x * hx + _vp.z * hz;
  const latx = _vp.x - vAlong * hx;
  const latz = _vp.z - vAlong * hz;
  const latSpeed = Math.hypot(latx, latz);
  const fAlong = -(wheel ? 0.05 : 0.55) * fn * Math.tanh(vAlong / 0.5);
  _tmp2.x += fAlong * hx;
  _tmp2.z += fAlong * hz;
  if (latSpeed > 1e-4) {
    const fLat = (wheel ? 0.8 : 0.55) * fn * Math.tanh(latSpeed / 0.3);
    _tmp2.x -= (latx / latSpeed) * fLat;
    _tmp2.z -= (latz / latSpeed) * fLat;
  }
}

/** The end: it stays where it hit. */
function crash(ac: AircraftEntity, it: SimInternal, env: FlightEnvironment, kind: 'crashed' | 'ditched'): void {
  const s = ac.state;
  const dmg = ac.damage;
  it.impacted = true;
  it.impactKind = dmg.destroyed || dmg.structuralFailure ? 'impact' : kind;
  if (ac.outcome === null) ac.outcome = kind;
  dmg.destroyed = true;
  s.velocity.set(0, 0, 0);
  s.angularVelocity.set(0, 0, 0);
  s.onGround = true;
  const gh = env.groundHeightAt(s.position.x, s.position.z);
  s.position.y = Math.max(s.position.y, gh + 0.5);
  s.airspeed = 0;
  s.heightAboveGround = s.position.y - gh;
}

/** Too many g, or too fast, for long enough and something breaks off. `worst`: damage of the worse wing. */
function strain(
  ac: AircraftEntity,
  co: FlightCoefficients,
  it: SimInternal,
  V: number,
  gLoad: number,
  worst: number,
  relaxed: boolean,
  dt: number,
): void {
  const limit = co.gLimit * (1 - 0.5 * worst) * (relaxed ? 1.3 : 1);
  const vne = co.vne * (1 - 0.3 * worst) * (relaxed ? 1.2 : 1);
  const gStress = gLoad >= 0 ? gLoad / limit : -gLoad / (limit * 0.5);
  const vStress = V / vne;
  const stress = Math.max(gStress, vStress);
  if (stress > 1) it.overstress += dt * (stress - 1) * 10 + dt * 0.3;
  else it.overstress = Math.max(0, it.overstress - dt * 0.5);
  if (it.overstress <= 1) return;
  const r = ((it.seed >>> 5) % 100) / 100;
  const part: FailedPart = vStress > gStress && r < 0.2 ? 'tail' : r < 0.6 ? 'leftWing' : 'rightWing';
  it.failedPart = part;
  ac.damage.zones[part] = 1;
  ac.damage.structuralFailure = true;
}

/**
 * Pitch law: stick commands an angle of attack about the hands-off trim.
 * `tailRatio`: pressure at the tail over that at the wing.
 */
function commandAlpha(
  ac: AircraftEntity,
  co: FlightCoefficients,
  level: RealismSettings['flightModel'],
  stick: Stick,
  air: Air,
  tailRatio: number,
  weight: number,
): number {
  const { pitch } = stick;
  // A wounded pilot can't haul the stick fully back (his wound's severity is 0..1).
  const pull =
    pitch >= 0 ? pitch * (1 - 0.35 * ac.damage.zones.pilot) * (co.alphaCmdMax - co.alphaTrim) : -pitch * (co.alphaCmdMin - co.alphaTrim);
  const asked = co.alphaTrim + pull;
  let alpha = co.alphaTrim + (asked - co.alphaTrim) * stick.authority;
  // The caps below limit the *wing* AoA. The law settles where the tail AoA meets the
  // command, and slipstream makes the wing sit above that by qTail / qd under power at
  // low speed, so scale the caps down by that ratio (else relaxed stall protection fails).
  const qS = air.qd * co.wingArea;
  if (qS > 50 && level !== 'authentic') {
    const gCap = level === 'relaxed' ? Math.min(5.5, co.gLimit * 0.8) : co.gLimit * 1.08;
    alpha = Math.min(alpha, (co.alpha0 + (gCap * weight) / qS / co.clAlpha) / tailRatio);
  }
  if (level === 'relaxed') alpha = Math.min(alpha, (co.alphaStall - 2.5 * DEG) / tailRatio);
  return alpha - co.stallSharpness * air.stall * 3 * DEG; // nose drops at the break
}

/** Lift, drag and side force of the air (body velocity `_vb`), N, into `_fBody`. */
function airForces(co: FlightCoefficients, V: number, beta: number, lift: number, drag: number, qS: number): void {
  _fBody.set(0, 0, 0);
  if (V <= 0.5) return;
  const dx = _vb.x / V;
  const dy = _vb.y / V;
  const dz = _vb.z / V;
  _liftDir.set(0, -dz, dy);
  const ll = _liftDir.length();
  if (ll > 1e-6) _liftDir.multiplyScalar(1 / ll);
  _fBody.addScaledVector(_liftDir, lift);
  _fBody.x -= dx * drag;
  _fBody.y -= dy * drag;
  _fBody.z -= dz * drag;
  _fBody.x += -co.sideForceCoef * clamp(beta, -0.6, 0.6) * qS;
}

/** Stall break: a wing drops on entry (sharper for Albatros/Nieuport-type sections). */
function dropWing(s: FlightState, co: FlightCoefficients, it: SimInternal, rRate: number): void {
  const bias = Math.abs(rRate) > 0.05 ? Math.sign(rRate) : (it.seed >> 3) & 1 ? 1 : -1;
  s.angularVelocity.z -= bias * co.stallSharpness * 0.6; // roll toward bias (p = -wz)
}

/** Angular acceleration in pilot convention, rad/s²: each effect in stepOnce adds its part. */
const _turn = { pitch: 0, yaw: 0, roll: 0 };

/** Torque, gyroscopic precession and slipstream of the propeller. */
function addPropellerEffects(s: FlightState, co: FlightCoefficients, powerFrac: number, shaftPower: number, qd: number): void {
  const omegaEng = Math.max(20, (s.engineRpm * 2 * Math.PI) / 60);
  const torque = shaftPower / omegaEng;
  const h = co.engineInertia * omegaEng;
  // Reaction torque rolls left (engine turns clockwise seen from the cockpit).
  _turn.roll -= (torque / co.inertiaRoll) * (co.isRotary ? 0.35 : 0.15);
  // Gyroscopic: M = H x w with H along body -Z. (body x: +h*wy, body y: -h*wx)
  _turn.pitch += (h * s.angularVelocity.y) / co.inertiaPitch;
  _turn.yaw += (h * s.angularVelocity.x) / co.inertiaYaw; // body y accel = -h*wx -> r (=-wy) accel = +h*wx
  // Spiral slipstream / rigging: rotaries want to yaw right under power.
  _turn.yaw += (co.isRotary ? 0.6 : 0.08) * powerFrac * clamp(qd / 800, 0.3, 1.5);
}

/** Out-of-control tumbling after a structural failure. */
function addTumbling(it: SimInternal): void {
  const { time, seed, failedPart } = it;
  _turn.roll += 3 * wobble(time, seed, 7) + (failedPart === 'rightWing' ? 4 : failedPart === 'leftWing' ? -4 : 0);
  if (failedPart === 'tail') _turn.pitch += 4 * wobble(time, seed, 8) - 1.5;
  _turn.yaw += 2 * wobble(time, seed, 9);
}

/** Should never happen, but never let NaN escape into the scene. */
function resetIfNotFinite(s: FlightState): void {
  if (Number.isFinite(s.position.x) && Number.isFinite(s.velocity.x) && Number.isFinite(s.orientation.w)) return;
  s.velocity.set(0, 0, -30).applyQuaternion(s.orientation.set(0, 0, 0, 1));
  s.angularVelocity.set(0, 0, 0);
  if (!Number.isFinite(s.position.x)) s.position.set(0, 1000, 0);
}

const _angAcc = new Vector3();

function stepOnce(ac: AircraftEntity, env: FlightEnvironment, realism: RealismSettings, dt: number): void {
  const s = ac.state;
  const co = getCoefficients(ac.spec);
  const it = getSimInternal(ac);
  const dmg = ac.damage;
  const z = dmg.zones;
  it.time += dt;

  if (it.impacted) {
    s.velocity.set(0, 0, 0);
    s.angularVelocity.set(0, 0, 0);
    s.onGround = true;
    s.airspeed = 0;
    s.engineRpm = Math.max(0, s.engineRpm - 600 * dt);
    return;
  }

  const mass = effectiveMass(ac);
  const weight = effectiveWeight(ac);

  const level = realism.flightModel;
  const relaxed = level === 'relaxed';

  // ---------------------------------------------------------------- inputs
  const outOfControl = dmg.pilotKilled || dmg.structuralFailure || (dmg.destroyed && ac.outcome !== null);
  const stick = readStick(ac, it, outOfControl);
  const { roll: rollIn, authority: controlEff } = stick;
  let yawIn = stick.yaw;

  // -------------------------------------------------------------- air data
  const air = meetAir(s, env, co);
  const { speed: V, alpha, beta, rho, qd, stall: stallFactor } = air;

  // Rates in pilot convention.
  const qRate = s.angularVelocity.x;
  const rRate = -s.angularVelocity.y;
  const pRate = -s.angularVelocity.z;

  // ---------------------------------------------------------------- engine
  const { power: shaftPower, thrust, drag: windmillDrag, yaw: engineYaw } = runEngines(ac, co, it, realism, stick.throttle, air, dt);

  // ------------------------------------------------------------ aero forces
  const dL = it.failedPart === 'leftWing' ? 1 : z.leftWing;
  const dR = it.failedPart === 'rightWing' ? 1 : z.rightWing;
  const wingLost = it.failedPart === 'leftWing' || it.failedPart === 'rightWing';
  const wingFactor = 1 - 0.3 * (dL + dR) - (wingLost ? 0.25 : 0);
  const cl = liftCoefficient(co, alpha) * wingFactor;
  const cd = dragCoefficient(co, cl, alpha) + 0.03 * (dL + dR) + 0.02 * z.fuselage + 0.4 * Math.sin(beta) ** 2;
  const qS = qd * co.wingArea;
  airForces(co, V, beta, qS * cl, qS * cd + windmillDrag, qS);
  _fBody.z -= thrust;
  // Normal load factor (aero + thrust along body up), before ground forces.
  const gLoad = _fBody.y / weight;

  // World-frame force accumulator.
  _fWorld.copy(_fBody).applyQuaternion(s.orientation);
  _fWorld.y -= weight;

  // ------------------------------------------------------------- moments
  const stalled = stallFactor > 0.15;
  const dampMul = relaxed ? 1.5 : 1;
  const vDamp = Math.max(V, 6);

  // Slipstream over the tail gives pitch/yaw authority on the ground.
  const qSlip = slipstreamQ(co, thrust);
  const qTail = qd + qSlip;
  const alphaTail = qTail > 1 ? (qd * alpha) / qTail : 0;

  const tailRatio = qd > 1 ? qTail / qd : 1;
  const alphaCmd = commandAlpha(ac, co, level, stick, air, tailRatio, weight);

  const spinDrive = updateSpin(it, s.onGround, level, stick, air, rRate, dt) ? 1 : 0;

  let pitchStiff = co.pitchStiffness * (1 - 0.8 * spinDrive);
  if (it.failedPart === 'tail') pitchStiff *= 0.05;
  _turn.pitch = pitchStiff * qTail * (alphaCmd - alphaTail) - co.pitchDamping * dampMul * rho * vDamp * qRate;
  // In a developed spin the wing stays deeply stalled (~32 deg alpha).
  if (spinDrive) _turn.pitch += 5 * (32 * DEG - alpha) - 1.5 * qRate;

  const rollEff = controlEff * (1 - 0.6 * stallFactor) * (1 - 0.2 * (dL + dR)) * (1 - 0.25 * z.pilot);
  const asym = (wingLost ? 0.03 : 0.012) * qd * clamp(cl / co.clMax, -1, 1);
  _turn.roll =
    co.rollAuthority * qd * rollIn * rollEff -
    co.rollDamping * dampMul * rho * vDamp * pRate -
    co.dihedralEffect * qd * clamp(beta, -0.5, 0.5) -
    (dL - dR) * asym;

  if (realism.autoRudder || relaxed) {
    // Coordinate turns in the air; on the ground, damp yaw to stop ground loops.
    yawIn = s.onGround ? clamp(yawIn - rRate * 4, -1, 1) : clamp(yawIn + clamp(beta * 5, -0.8, 0.8) + 0.12 * rollIn, -1, 1);
  }
  _turn.yaw =
    co.yawAuthority * qTail * yawIn * controlEff +
    co.weathercock * qd * clamp(beta, -0.6, 0.6) -
    co.yawDamping * dampMul * rho * vDamp * rRate -
    co.adverseYaw * qd * rollIn;

  if (relaxed && Math.abs(rollIn) < 0.05 && !s.onGround) {
    const bank = bankAngle(s.orientation);
    if (Math.abs(bank) < 70 * DEG) _turn.roll += -bank * 1.2 - pRate * 0.8;
  }

  if (stalled && !it.wasStalled && !relaxed && !s.onGround) dropWing(s, co, it, rRate);
  it.wasStalled = stalled;
  if (spinDrive) {
    _turn.roll += (it.spinDir * 2.2 - pRate) * 3;
    _turn.yaw += (it.spinDir * 1.3 - rRate) * 2.5;
  }

  if (dmg.structuralFailure) addTumbling(it);
  if (realism.engineTorque && !relaxed) addPropellerEffects(s, co, it.powerFrac, shaftPower, qd);

  // As body angular acceleration.
  const angAcc = _angAcc.set(_turn.pitch, -_turn.yaw + engineYaw / co.inertiaYaw, -_turn.roll);

  // ------------------------------------------------------- ground contact
  const touch = touchGround(ac, env, co, level, mass, angAcc, dt);
  if (touch === 'crashed' || touch === 'ditched') {
    crash(ac, it, env, touch);
    return;
  }
  const onGround = touch === 'rolling';

  // ---------------------------------------------------- structural limits
  if (!dmg.structuralFailure && !s.onGround) strain(ac, co, it, V, gLoad, Math.max(dL, dR), relaxed, dt);

  // ----------------------------------------------------------- integrate
  const inv = 1 / mass;
  s.velocity.addScaledVector(_fWorld, inv * dt);
  s.position.addScaledVector(s.velocity, dt);
  const w = s.angularVelocity;
  w.x = clamp(w.x + angAcc.x * dt, -8, 8);
  w.y = clamp(w.y + angAcc.y * dt, -8, 8);
  w.z = clamp(w.z + angAcc.z * dt, -8, 8);
  _dq.set(w.x * dt * 0.5, w.y * dt * 0.5, w.z * dt * 0.5, 1);
  s.orientation.multiply(_dq).normalize();

  resetIfNotFinite(s);

  // ------------------------------------------------------------ derived
  const gh = env.groundHeightAt(s.position.x, s.position.z);
  s.airspeed = V;
  s.altitude = s.position.y;
  s.heightAboveGround = s.position.y - gh;
  s.aoa = alpha;
  s.sideslip = beta;
  s.gLoad = onGround ? 1 : gLoad;
  s.onGround = onGround;
  s.stalled = stalled && !onGround;
}

/** True when the aircraft is sitting on its wheels, nearly stopped (landed). */
export function isStoppedOnGround(ac: AircraftEntity): boolean {
  // Ground speed, not airspeed: an aircraft parked in a breeze still has airspeed.
  return ac.state.onGround && ac.state.velocity.length() < 3 && !getSimInternal(ac).impacted;
}
