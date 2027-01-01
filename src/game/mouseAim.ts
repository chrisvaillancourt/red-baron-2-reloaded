/** The mouse-aim instructor: turns "point there" into stick and rudder. */
import { Quaternion, Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, FlightModelLevel } from '../core/types';
import { Autopilot } from '../ai/autopilot';
import { traitsFor } from '../ai/traits';
import { getCoefficients } from '../sim/coefficients';
import { clamp, smoothstep } from './axis';

const _inv = new Quaternion();
const _local = new Vector3();
const _up = new Vector3();
const _gf = new Vector3();
const _gr = new Vector3();
const _gu = new Vector3();

export interface MouseAimState {
  prevPitchErr: number;
  prevRollErr: number;
  prevYawErr: number;
  /** Model-inverse autopilot (src/ai) used by the instructor when a WorldQuery is available. */
  pilot: Autopilot | null;
  pilotKey: string;
}

export function createMouseAimState(): MouseAimState {
  return { prevPitchErr: 0, prevRollErr: 0, prevYawErr: 0, pilot: null, pilotKey: '' };
}

/**
 * Instructor limits per flight-model level: relaxed is gentle and safe, authentic lets you
 * pull hard. `caution` is the structural/dive margin (0 careless .. 1 wide); `stallMarginDeg`
 * is the AoA kept below the stall, separate from it so the beginner level gets the widest
 * margin on both (it used to derive the stall margin from caution, which gave relaxed the
 * narrowest, an ace's 1.0 deg).
 */
export const INSTRUCTOR: Record<
  FlightModelLevel,
  { maxG: number; caution: number; stallMarginDeg: number; maxPerformance: boolean; minAgl: number }
> = {
  relaxed: { maxG: 5, caution: 1, stallMarginDeg: 3.2, maxPerformance: true, minAgl: 90 },
  standard: { maxG: 5.2, caution: 0.85, stallMarginDeg: 1.8, maxPerformance: true, minAgl: 60 },
  authentic: { maxG: 6.2, caution: 0.6, stallMarginDeg: 1.3, maxPerformance: true, minAgl: 35 },
};

/**
 * Mouse-aim instructor on the real flight model: the AI's model-inverse
 * autopilot points the gun line at the aim direction. It knows each type's
 * stall AoA, g limit, Vne, rotary torque and the terrain, so the player can
 * fight hard without departing. Only stick and rudder are taken; throttle
 * and blip stay with the player.
 */
export function mouseAimAssist(
  ac: AircraftEntity,
  aim: Vector3,
  st: MouseAimState,
  world: WorldQuery,
  level: FlightModelLevel,
  dt: number,
  out: { pitch: number; roll: number; yaw: number },
): void {
  const key = `${ac.id}:${ac.spec.id}:${level}`;
  const cfg = INSTRUCTOR[level];
  if (!st.pilot || st.pilotKey !== key) {
    const p = ac.spec.performance;
    st.pilot = new Autopilot(traitsFor(ac.spec), cfg.maxG, cfg.minAgl, p.rollRate, p.pitchRate, getCoefficients(ac.spec));
    st.pilot.diveCaution = cfg.caution;
    st.pilot.stallMarginDeg = cfg.stallMarginDeg;
    st.pilotKey = key;
  }
  const c = ac.controls;
  const s = ac.state;
  if (s.onGround || (s.heightAboveGround < 4 && s.airspeed < traitsFor(ac.spec).stallSpeed * 1.3)) {
    groundHandling(ac, aim, out);
    return;
  }
  // Throttled back near the ground = landing: let the aim point take the aircraft down
  // (the instructor otherwise defends its terrain margin) and keep the pull gentle.
  const landing = c.throttle < 0.3 && s.heightAboveGround < 150;
  const saved = { pitch: c.pitch, roll: c.roll, yaw: c.yaw, throttle: c.throttle, blip: c.blip };
  st.pilot.fly(
    ac,
    landing
      ? { dir: aim, speed: Infinity, aim: false, maxG: 2, minAgl: 6, lowLevel: true, landing: true }
      : { dir: aim, speed: Infinity, aim: true, maxPerformance: cfg.maxPerformance, minAgl: cfg.minAgl },
    world,
    Math.max(dt, 1e-3),
  );
  out.pitch = c.pitch;
  out.roll = c.roll;
  out.yaw = c.yaw;
  c.pitch = saved.pitch;
  c.roll = saved.roll;
  c.yaw = saved.yaw;
  c.throttle = saved.throttle;
  c.blip = saved.blip;
}

/**
 * Mouse-aim instructor: fly the nose toward a world-space aim direction.
 * Banks toward the aim point and pulls (lift-vector steering), levels the
 * wings when the aim is nearly dead ahead, and uses a touch of rudder.
 * Uses error derivatives for damping, so it is independent of the sim's
 * angular-velocity sign conventions.
 */
export function mouseAimControls(
  ac: AircraftEntity,
  aim: Vector3,
  st: MouseAimState,
  dt: number,
  out: { pitch: number; roll: number; yaw: number },
): void {
  _inv.copy(ac.state.orientation).invert();
  _local.copy(aim).normalize().applyQuaternion(_inv);
  _up.set(0, 1, 0).applyQuaternion(_inv);
  const angle = Math.acos(clamp(-_local.z, -1, 1));
  const pitchErr = Math.atan2(_local.y, -_local.z);
  const yawErr = Math.atan2(_local.x, -_local.z);
  const levelErr = Math.atan2(_up.x, _up.y); // roll right (+) when banked left (world up leans to body +X)
  const aimRollErr = Math.atan2(_local.x, Math.abs(_local.y) + 0.05);
  const w = smoothstep(angle, 0.035, 0.2);
  const rollErr = levelErr * (1 - w) + aimRollErr * w;
  const inv = dt > 0 ? 1 / dt : 0;
  const dPitch = (pitchErr - st.prevPitchErr) * inv;
  const dRoll = (rollErr - st.prevRollErr) * inv;
  const dYaw = (yawErr - st.prevYawErr) * inv;
  st.prevPitchErr = pitchErr;
  st.prevRollErr = rollErr;
  st.prevYawErr = yawErr;
  // Only pull when the aim is roughly above the wings (after banking toward it).
  const pullGate = _local.y >= 0 ? 1 : 1 - w * 0.6;
  out.pitch = clamp((pitchErr * 4 + dPitch * 0.25) * pullGate, -1, 1);
  out.roll = clamp(rollErr * 2.2 + dRoll * 0.15, -1, 1);
  out.yaw = clamp(yawErr * 2.5 + dYaw * 0.1, -1, 1);
  // Ground safety: don't dive into the ground chasing a low aim point.
  if (ac.state.heightAboveGround < 120 && ac.state.velocity.y < 0) out.pitch = Math.max(out.pitch, 0.35);
}

/**
 * Mouse-aim on the ground: the mouse steers (rudder toward the aim heading),
 * wings are held level, and the stick follows the tail-dragger routine —
 * tail up to accelerate, rotate once there is flying speed and the aim is
 * raised, stick back to keep the tail down when rolling out slowly.
 */
function groundHandling(ac: AircraftEntity, aim: Vector3, out: { pitch: number; roll: number; yaw: number }): void {
  const s = ac.state;
  const q = s.orientation;
  const f = _gf.set(0, 0, -1).applyQuaternion(q);
  const r = _gr.set(1, 0, 0).applyQuaternion(q);
  const u = _gu.set(0, 1, 0).applyQuaternion(q);
  const vs = traitsFor(ac.spec).stallSpeed;
  const bank = Math.atan2(-r.y, u.y);
  const hdg = Math.atan2(f.x, -f.z);
  const aimHdg = Math.atan2(aim.x, -aim.z);
  let hErr = aimHdg - hdg;
  hErr = Math.atan2(Math.sin(hErr), Math.cos(hErr));
  const aimElev = Math.asin(clamp(aim.y, -1, 1));
  const pitchAng = Math.asin(clamp(f.y, -1, 1));
  out.roll = clamp(-bank * 2 + s.angularVelocity.z * 0.4, -1, 1);
  out.yaw = clamp(hErr * 3 + s.angularVelocity.y * 0.8, -1, 1);
  if (s.airspeed < vs * 0.6 && ac.controls.throttle < 0.5) out.pitch = 0.35; // taxi / rollout: tail down
  else if (s.airspeed > vs * 1.15 && aimElev > 0.04) out.pitch = clamp(0.25 + aimElev, 0.25, 0.5); // rotate
  else out.pitch = clamp((0.02 - pitchAng) * 5 - s.angularVelocity.x, -1, 1); // tail up, accelerate
}
