/**
 * Camera rig: cockpit (head look + snap views), chase, padlock (RB2's
 * signature view), fly-by, target-to-player and free orbit.
 */
import { Euler, MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { AircraftEntity, Entity } from '../core/types';
import type { WorldQuery } from '../core/interfaces';
import type { InputFrame } from './input';

/**
 * 'gunner': from a crew station's eye along its gun (docs/bombers.md). 'bombsight': straight
 * down from the bomb aimer's eye (or the pilot's), the nose at the top of the screen.
 */
export type CameraMode = 'cockpit' | 'chase' | 'padlock' | 'flyby' | 'target' | 'orbit' | 'gunner' | 'bombsight';

/** Head easing in the gunner view (1/s): he looks where the gun points, or freely until it swings. */
const GUNNER_HEAD_RATE = 30;

export const NECK_YAW_LIMIT = MathUtils.degToRad(165);
export const NECK_PITCH_MIN = MathUtils.degToRad(-40);
export const NECK_PITCH_MAX = MathUtils.degToRad(88);
const PADLOCK_DROP_RANGE = 9000;

/**
 * Mouse-aim cockpit view (PLAYTEST #4): the head leads toward the aim point
 * only this far, so the view stays mostly forward like RB2's fixed cockpit
 * and the horizon and nose stay in sight in hard manoeuvres. Upward lead is
 * smallest because the upper wing fills the view above the nose.
 */
export const AIM_LEAD_YAW_MAX = MathUtils.degToRad(25);
export const AIM_LEAD_PITCH_UP = MathUtils.degToRad(12);
export const AIM_LEAD_PITCH_DOWN = MathUtils.degToRad(10);
/** Head easing toward the aim lead (1/s): slower than free-look so the view doesn't twitch. */
const AIM_LEAD_RATE = 4;

/**
 * Head angles for the mouse-aim lead: about 0.9x the aim offset when it is
 * small, saturating smoothly at the elliptical limits above.
 */
export function aimHeadLead(yaw: number, pitch: number): { yaw: number; pitch: number } {
  const py = pitch >= 0 ? AIM_LEAD_PITCH_UP : AIM_LEAD_PITCH_DOWN;
  const u = yaw / AIM_LEAD_YAW_MAX;
  const v = pitch / py;
  const r = Math.hypot(u, v);
  if (r < 1e-9) return { yaw: 0, pitch: 0 };
  const k = Math.tanh(0.9 * r) / r;
  return { yaw: u * k * AIM_LEAD_YAW_MAX, pitch: v * k * py };
}

export function entityPosition(e: Entity): Vector3 {
  return e.kind === 'aircraft' ? e.state.position : e.position;
}

export function isAlive(e: Entity): boolean {
  if (e.kind === 'aircraft') return e.outcome === null;
  return !e.destroyed;
}

/**
 * Head yaw/pitch (yaw + = left, pitch + = up) needed to look at `target`
 * from the aircraft, in the aircraft's body frame.
 */
export function headAnglesTo(ac: AircraftEntity, target: Vector3, eye: Vector3): { yaw: number; pitch: number } {
  const inv = ac.state.orientation.clone().invert();
  const eyeWorld = eye.clone().applyQuaternion(ac.state.orientation).add(ac.state.position);
  const d = target.clone().sub(eyeWorld).applyQuaternion(inv);
  return { yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
}

/**
 * Crude structural obstruction test for the padlock indicator: nose/lower
 * wing below-forward, upper wing above-forward for biplanes/triplanes.
 */
export function isObstructed(ac: AircraftEntity, yaw: number, pitch: number): boolean {
  const ay = Math.abs(yaw);
  if (pitch < MathUtils.degToRad(-12) && ay < MathUtils.degToRad(70)) return true; // nose / lower wing
  const layout = ac.spec.geometry.layout;
  if (
    (layout === 'biplane' || layout === 'sesquiplane' || layout === 'triplane' || layout === 'parasol') &&
    pitch > MathUtils.degToRad(18) &&
    pitch < MathUtils.degToRad(55) &&
    ay < MathUtils.degToRad(75) &&
    ay > MathUtils.degToRad(12)
  )
    return true; // upper wing (centre cut-out stays clear)
  if (ay > NECK_YAW_LIMIT) return true; // directly behind: tail/headrest
  return false;
}

/** Head angles (rad) to turn to, and the easing toward them (1/s). */
interface HeadTarget {
  yaw: number;
  pitch: number;
  rate: number;
}

/** To (-π, π]. */
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** How far the player turned his head this frame, if he did. */
function lookMoved(input: InputFrame | null): InputFrame['lookDelta'] | null {
  return input && (input.lookDelta.yaw !== 0 || input.lookDelta.pitch !== 0) ? input.lookDelta : null;
}

export class CameraRig {
  readonly camera: PerspectiveCamera;
  mode: CameraMode = 'cockpit';
  padlockId: number | null = null;
  targetId: number | null = null;
  padlockObstructed = false;
  headYaw = 0;
  headPitch = 0;
  /** Angle between the mouse-aim point and the nose (rad), from the last cockpit update; null without mouse-aim. */
  aimOffNose: number | null = null;
  /**
   * The crew station the player works, when it isn't the pilot's: its eye and its gun's aim,
   * both body frame. Set by the flight session; the gunner view needs it.
   */
  station: { eye: Vector3; aimBody: Vector3 } | null = null;
  /**
   * Bombsight: how far below the horizon the sight line points (rad). The session sets it to
   * the line to the predicted impact, as a period course-setting sight was set; π/2 is
   * straight down.
   */
  bombsightDepression = Math.PI / 2;
  private chaseQuat = new Quaternion();
  private chaseInit = false;
  private flybyPos: Vector3 | null = null;
  private orbitYaw = Math.PI;
  private orbitPitch = 0.25;
  private orbitDist = 25;
  private shakeT = 0;
  private freeYaw = 0;
  private freePitch = 0;
  private freeLookActive = false;
  /** Gunner's free look (head yaw/pitch), held until the gun swings off `gunLookAim`; null: follow the gun. */
  private gunLook: { yaw: number; pitch: number } | null = null;
  private readonly gunLookAim = new Vector3();

  /** Re-centre the head (e.g. on view change or "look forward"); at a gun, back onto the gun. */
  centreHead(): void {
    this.freeYaw = 0;
    this.freePitch = 0;
    this.freeLookActive = false;
    this.gunLook = null;
  }

  constructor(fovDeg: number, aspect: number, near = 0.2, far = 60000) {
    this.camera = new PerspectiveCamera(fovDeg, aspect, near, far);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Inside the aircraft (cockpit sound): the pilot's views and the crew stations'. */
  get inCockpit(): boolean {
    return this.mode === 'cockpit' || this.mode === 'padlock' || this.mode === 'gunner' || this.mode === 'bombsight';
  }

  /** In the pilot's seat looking out: the model shows its 3D cockpit and hides the pilot. */
  get inPilotCockpit(): boolean {
    return this.mode === 'cockpit' || this.mode === 'padlock';
  }

  /** Whether mouse movement should steer (vs. look around) in this view. */
  get mouseSteers(): boolean {
    // Padlock too: the view tracks the target while the mouse keeps flying the aeroplane.
    return this.mode !== 'orbit';
  }

  setMode(mode: CameraMode, world?: WorldQuery, player?: AircraftEntity | null): void {
    if (mode === 'padlock' && this.padlockId === null && world && player) this.padlockNearest(world, player);
    if (mode === 'padlock' && this.padlockId === null) mode = 'cockpit';
    if (mode === 'gunner' && !this.station) mode = 'cockpit';
    if (mode === 'flyby') this.flybyPos = null;
    this.mode = mode;
  }

  /** Candidate contacts sorted by distance: enemies first, then friendlies. */
  private candidates(world: WorldQuery, player: AircraftEntity): Entity[] {
    const p = player.state.position;
    const list: Entity[] = [];
    for (const a of world.aircraft) if (a.id !== player.id && a.outcome === null) list.push(a);
    for (const b of world.balloons) if (!b.destroyed) list.push(b);
    const score = (e: Entity) => entityPosition(e).distanceTo(p) + (e.side === player.side ? 1e6 : 0) + (e.kind === 'balloon' ? 2e5 : 0);
    return list.filter((e) => entityPosition(e).distanceTo(p) < PADLOCK_DROP_RANGE).sort((a, b) => score(a) - score(b));
  }

  padlockNearest(world: WorldQuery, player: AircraftEntity): void {
    const c = this.candidates(world, player);
    this.padlockId = c[0]?.id ?? null;
    this.targetId = this.padlockId;
  }

  cycleTarget(world: WorldQuery, player: AircraftEntity): void {
    const c = this.candidates(world, player);
    if (c.length === 0) {
      this.targetId = null;
      return;
    }
    const idx = c.findIndex((e) => e.id === this.targetId);
    this.targetId = c[(idx + 1) % c.length].id;
    if (this.mode === 'padlock') this.padlockId = this.targetId;
  }

  update(dt: number, player: AircraftEntity, world: WorldQuery, eye: Vector3, input: InputFrame | null): void {
    this.dropLostTargets(player, world);
    const cam = this.camera;
    switch (this.mode) {
      case 'gunner':
        this.lookAlongGun(dt, player, input);
        break;
      case 'bombsight':
        this.lookDown(player, eye);
        break;
      case 'cockpit':
      case 'padlock':
        this.lookFromSeat(dt, player, world, eye, input);
        break;
      case 'chase':
        this.followBehind(dt, player, input);
        break;
      case 'flyby':
        this.watchPass(player, world);
        break;
      case 'target':
        this.lookPastPlayer(player, entityPosition(world.getEntity(this.targetId!)!));
        break;
      case 'orbit':
        this.circle(player, input);
        break;
    }
    // Never below ground.
    const gh = world.groundHeightAt(cam.position.x, cam.position.z) + 0.8;
    if (cam.position.y < gh && !this.inCockpit) cam.position.y = gh;
    cam.updateMatrixWorld(true);
  }

  /** Forget a target that is gone or too far, and leave a view that needs what there isn't. */
  private dropLostTargets(player: AircraftEntity, world: WorldQuery): void {
    if (this.padlockId !== null) {
      const t = world.getEntity(this.padlockId);
      if (!t || entityPosition(t).distanceTo(player.state.position) > PADLOCK_DROP_RANGE) this.padlockId = null;
    }
    if (this.targetId !== null && !world.getEntity(this.targetId)) this.targetId = null;
    if (this.mode === 'padlock' && this.padlockId === null) this.mode = 'cockpit';
    if (this.mode === 'gunner' && !this.station) this.mode = 'cockpit';
    if (this.mode === 'target' && this.targetId === null) this.mode = 'chase';
  }

  /** Put the camera at `eye` (body frame), looking where the head is turned. */
  private seeFrom(eye: Vector3, dt: number, player: AircraftEntity): void {
    const { orientation, position } = player.state;
    const head = new Quaternion().setFromEuler(new Euler(this.headPitch, this.headYaw, 0, 'YXZ'));
    this.camera.quaternion.copy(orientation).multiply(head);
    this.camera.position.copy(eye).applyQuaternion(orientation).add(position);
    this.applyShake(dt, player);
  }

  /**
   * The gunner's head follows the gun (azimuth + = right is head yaw - ); a snap look turns it away
   * while held, and a free look (right-drag, or the mouse with mouse aim off) until the gun swings.
   */
  private lookAlongGun(dt: number, player: AircraftEntity, input: InputFrame | null): void {
    const st = this.station!;
    const a = st.aimBody;
    if (this.gunLook && a.angleTo(this.gunLookAim) > 1e-5) this.gunLook = null;
    const turned = lookMoved(input);
    if (turned) {
      if (!this.gunLook) {
        this.gunLook = { yaw: this.headYaw, pitch: this.headPitch };
        this.gunLookAim.copy(a);
      }
      this.gunLook.yaw = wrapAngle(this.gunLook.yaw + turned.yaw);
      this.gunLook.pitch = MathUtils.clamp(this.gunLook.pitch + turned.pitch, NECK_PITCH_MIN, NECK_PITCH_MAX);
    }
    const to = input?.snapLook ?? this.gunLook ?? { yaw: Math.atan2(-a.x, -a.z), pitch: Math.atan2(a.y, Math.hypot(a.x, a.z)) };
    const k = 1 - Math.exp(-(input?.snapLook ? 10 : GUNNER_HEAD_RATE) * dt);
    // Take the short way round through astern.
    this.headYaw = wrapAngle(this.headYaw + wrapAngle(to.yaw - this.headYaw) * k);
    this.headPitch += (to.pitch - this.headPitch) * k;
    this.padlockObstructed = false;
    this.seeFrom(st.eye, dt, player);
  }

  /**
   * Bombsight, stabilised: wings level whatever the attitude, screen-up along the heading,
   * looking down the sight line (straight down by default).
   */
  private lookDown(player: AircraftEntity, eye: Vector3): void {
    const { orientation, position } = player.state;
    const fwd = new Vector3(0, 0, -1).applyQuaternion(orientation);
    const hdg = Math.atan2(fwd.x, -fwd.z);
    const dep = MathUtils.clamp(this.bombsightDepression, MathUtils.degToRad(15), Math.PI / 2);
    this.camera.quaternion.setFromEuler(new Euler(-dep, -hdg, 0, 'YXZ'));
    this.camera.position
      .copy(this.station?.eye ?? eye)
      .applyQuaternion(orientation)
      .add(position);
  }

  private lookFromSeat(dt: number, player: AircraftEntity, world: WorldQuery, eye: Vector3, input: InputFrame | null): void {
    const aim = input?.aimDirection;
    this.aimOffNose = aim ? aim.angleTo(new Vector3(0, 0, -1).applyQuaternion(player.state.orientation)) : null;
    const turned = lookMoved(input);
    if (turned) {
      this.freeYaw = MathUtils.clamp(this.freeYaw + turned.yaw, -NECK_YAW_LIMIT, NECK_YAW_LIMIT);
      this.freePitch = MathUtils.clamp(this.freePitch + turned.pitch, NECK_PITCH_MIN, NECK_PITCH_MAX);
      this.freeLookActive = true;
    }
    this.padlockObstructed = false;
    const to = this.headTarget(player, world, eye, input);
    const k = 1 - Math.exp(-to.rate * dt);
    this.headYaw += (MathUtils.clamp(to.yaw, -NECK_YAW_LIMIT, NECK_YAW_LIMIT) - this.headYaw) * k;
    this.headPitch += (MathUtils.clamp(to.pitch, NECK_PITCH_MIN, NECK_PITCH_MAX) - this.headPitch) * k;
    this.seeFrom(eye, dt, player);
  }

  /** Where the pilot turns his head, and how fast (1/s): padlock, a snap look, a free look or the mouse aim. */
  private headTarget(player: AircraftEntity, world: WorldQuery, eye: Vector3, input: InputFrame | null): HeadTarget {
    if (this.mode === 'padlock') {
      const a = headAnglesTo(player, entityPosition(world.getEntity(this.padlockId!)!), eye);
      this.padlockObstructed = isObstructed(player, a.yaw, a.pitch);
      return { ...a, rate: 10 };
    }
    if (input?.snapLook) return { ...input.snapLook, rate: 10 };
    if (this.freeLookActive) return { yaw: this.freeYaw, pitch: this.freePitch, rate: 30 };
    if (!input?.aimDirection) return { yaw: 0, pitch: 0, rate: 30 };
    const far = input.aimDirection.clone().multiplyScalar(2000).add(player.state.position);
    const a = headAnglesTo(player, far, eye);
    return { ...aimHeadLead(a.yaw, a.pitch), rate: AIM_LEAD_RATE };
  }

  private followBehind(dt: number, player: AircraftEntity, input: InputFrame | null): void {
    const { orientation, position } = player.state;
    const cam = this.camera;
    if (!this.chaseInit) {
      this.chaseQuat.copy(orientation);
      this.chaseInit = true;
    }
    this.chaseQuat.slerp(orientation, 1 - Math.exp(-5 * dt));
    if (input?.aimDirection) {
      const back = input.aimDirection.clone().multiplyScalar(-16);
      cam.position
        .copy(position)
        .add(back)
        .add(new Vector3(0, 3.5, 0));
      cam.up.set(0, 1, 0);
      cam.lookAt(input.aimDirection.clone().multiplyScalar(200).add(position));
    } else {
      const off = new Vector3(0, 3.2, 15).applyQuaternion(this.chaseQuat);
      cam.position.copy(position).add(off);
      cam.up.set(0, 1, 0).applyQuaternion(this.chaseQuat);
      cam.lookAt(new Vector3(0, 0, -30).applyQuaternion(this.chaseQuat).add(position));
    }
  }

  /** Fly-by: from a fixed point ahead and to one side, moved on once he is well past it. */
  private watchPass(player: AircraftEntity, world: WorldQuery): void {
    const { orientation, position, velocity } = player.state;
    if (!this.flybyPos || this.flybyPos.distanceTo(position) > 450) {
      const vel = velocity.lengthSq() > 1 ? velocity.clone().normalize() : new Vector3(0, 0, -1).applyQuaternion(orientation);
      const side = new Vector3().crossVectors(vel, new Vector3(0, 1, 0)).normalize();
      this.flybyPos = position
        .clone()
        .addScaledVector(vel, 260)
        .addScaledVector(side, 25)
        .add(new Vector3(0, 6, 0));
      this.flybyPos.y = Math.max(this.flybyPos.y, world.groundHeightAt(this.flybyPos.x, this.flybyPos.z) + 3);
    }
    this.camera.position.copy(this.flybyPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(position);
  }

  private lookPastPlayer(player: AircraftEntity, target: Vector3): void {
    const { position } = player.state;
    const dir = target.clone().sub(position).normalize();
    this.camera.position
      .copy(position)
      .addScaledVector(dir, -20)
      .add(new Vector3(0, 4, 0));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(target);
  }

  private circle(player: AircraftEntity, input: InputFrame | null): void {
    const { position } = player.state;
    if (input) {
      this.orbitYaw += input.lookDelta.yaw;
      this.orbitPitch = MathUtils.clamp(this.orbitPitch + input.lookDelta.pitch, -1.2, 1.4);
    }
    const off = new Vector3(
      Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch),
      Math.sin(this.orbitPitch),
      Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch),
    ).multiplyScalar(this.orbitDist);
    this.camera.position.copy(position).add(off);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(position);
  }

  private applyShake(dt: number, player: AircraftEntity): void {
    const g = Math.abs(player.state.gLoad);
    const amp = Math.max(0, g - 2.5) * 0.004 + (player.state.onGround ? player.state.airspeed * 0.0004 : 0);
    if (amp <= 0) return;
    this.shakeT += dt * 40;
    this.camera.position.x += Math.sin(this.shakeT * 1.3) * amp;
    this.camera.position.y += Math.sin(this.shakeT * 1.7 + 1) * amp;
  }
}
