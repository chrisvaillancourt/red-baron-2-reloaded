/**
 * The replay's cameras: orbit around an aircraft, the game's own chase and fly-by (CameraRig), the
 * view from its cockpit, and a free camera. A change of camera or of aircraft glides there rather
 * than cutting. Photo mode uses the orbit and free cameras, within a distance of the aircraft.
 */
import { Euler, MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import type { AircraftEntity } from '../../core/types';
import { CameraRig } from '../cameras';

export type ReplayView = 'orbit' | 'chase' | 'flyby' | 'cockpit' | 'free';
export const REPLAY_VIEWS: readonly ReplayView[] = ['orbit', 'chase', 'flyby', 'cockpit', 'free'];
export const VIEW_LABEL: Record<ReplayView, string> = {
  orbit: 'Orbit',
  chase: 'Chase',
  flyby: 'Fly-by',
  cockpit: 'Cockpit',
  free: 'Free',
};

/** This frame's camera input, from whatever the player holds (replayInput.ts). */
export interface CameraInput {
  /** Turn, rad (right and up positive). */
  yaw: number;
  pitch: number;
  /** Zoom: positive closer (orbit), or forward (free), in steps this frame. */
  zoom: number;
  /** Free camera: right, up and forward, m/s as a fraction of full speed (-1..1). */
  move: Vector3;
}

export function noInput(): CameraInput {
  return { yaw: 0, pitch: 0, zoom: 0, move: new Vector3() };
}

const GLIDE_S = 0.8;
const FREE_SPEED = 60;
const _fwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3(0, 1, 0);
const _euler = new Euler(0, 0, 0, 'YXZ');
const _head = new Quaternion();
const _off = new Vector3();
const _still: CameraInput = { yaw: 0, pitch: 0, zoom: 0, move: new Vector3() };

export class ReplayCameras {
  readonly camera: PerspectiveCamera;
  view: ReplayView = 'orbit';
  /** How far from the aircraft the orbit and free cameras may go, m. */
  maxDistance = 3000;
  /**
   * Photo mode: the reach holds whatever the view, the input or a glide does, as the last thing
   * each frame. The replay's own cameras leave it off, so a glide to a far aircraft stays smooth.
   */
  confined = false;
  private readonly rig: CameraRig;
  private yaw = Math.PI * 0.8;
  private pitch = 0.2;
  private distance = 28;
  private headYaw = 0;
  private headPitch = 0;
  private readonly freePos = new Vector3();
  private freeYaw = 0;
  private freePitch = 0;
  private glide = 1;
  private readonly fromPos = new Vector3();
  private readonly fromQuat = new Quaternion();

  constructor(fov: number, aspect: number, near: number, far: number) {
    this.camera = new PerspectiveCamera(fov, aspect, near, far);
    this.rig = new CameraRig(fov, aspect, near, far);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.rig.setAspect(aspect);
  }

  /** Change camera; glide from where it is. A free camera starts where the last view was. */
  setView(view: ReplayView): void {
    if (view === this.view) return;
    this.startGlide();
    if (view === 'free') this.freeFromCamera();
    if (view === 'chase' || view === 'flyby') this.rig.setMode(view);
    this.headYaw = this.headPitch = 0;
    this.view = view;
  }

  /**
   * Orbit `ac` from where `from` is, without a glide (photo mode starts here). From inside or
   * close by (the cockpit), from behind and a little above instead.
   */
  orbitFrom(from: Vector3, ac: AircraftEntity): void {
    const off = _fwd.copy(from).sub(ac.state.position);
    if (off.length() < 8) off.set(0, 0.25, 1).applyQuaternion(ac.state.orientation).setLength(24);
    this.distance = MathUtils.clamp(off.length(), 6, Math.min(400, this.maxDistance));
    this.yaw = Math.atan2(off.x, off.z);
    this.pitch = MathUtils.clamp(Math.asin(off.y / Math.max(1e-6, off.length())), -1.3, 1.45);
    this.view = 'orbit';
    this.glide = 1;
    // The pose now, before any input or glide starts from it.
    this.orbit(ac, _still);
    this.confine(ac);
    this.camera.updateMatrixWorld(true);
  }

  /** Another aircraft to watch: glide over to it. */
  refocus(): void {
    this.startGlide();
    if (this.view === 'flyby') this.rig.setMode('flyby');
  }

  /** Is the camera inside `ac` (its cockpit view)? */
  inside(ac: AircraftEntity | null): boolean {
    return !!ac && this.view === 'cockpit';
  }

  update(dt: number, ac: AircraftEntity, world: WorldQuery, eye: Vector3, input: CameraInput): void {
    const cam = this.camera;
    switch (this.view) {
      case 'orbit':
        this.orbit(ac, input);
        break;
      case 'free':
        this.free(dt, ac, input);
        break;
      case 'cockpit':
        this.cockpit(ac, eye, input);
        break;
      default:
        this.rig.update(dt, ac, world, eye, null);
        cam.position.copy(this.rig.camera.position);
        cam.quaternion.copy(this.rig.camera.quaternion);
        break;
    }
    if (this.view !== 'cockpit') {
      const gh = world.groundHeightAt(cam.position.x, cam.position.z) + 1;
      if (cam.position.y < gh) cam.position.y = gh;
    }
    if (this.glide < 1) {
      this.glide = Math.min(1, this.glide + dt / GLIDE_S);
      const k = this.glide * this.glide * (3 - 2 * this.glide);
      cam.position.lerpVectors(this.fromPos, cam.position, k);
      cam.quaternion.slerpQuaternions(this.fromQuat, cam.quaternion, k);
    }
    if (this.confined) this.confine(ac);
    cam.updateMatrixWorld(true);
  }

  /** Pull the camera in to `maxDistance` of the aircraft. */
  private confine(ac: AircraftEntity): void {
    const p = ac.state.position;
    const off = _off.copy(this.camera.position).sub(p);
    if (off.length() > this.maxDistance) this.camera.position.copy(p).add(off.setLength(this.maxDistance));
  }

  private startGlide(): void {
    this.fromPos.copy(this.camera.position);
    this.fromQuat.copy(this.camera.quaternion);
    this.glide = 0;
  }

  private freeFromCamera(): void {
    this.freePos.copy(this.camera.position);
    _euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.freeYaw = _euler.y;
    this.freePitch = _euler.x;
  }

  private orbit(ac: AircraftEntity, input: CameraInput): void {
    this.yaw -= input.yaw;
    this.pitch = MathUtils.clamp(this.pitch + input.pitch, -1.3, 1.45);
    this.distance = MathUtils.clamp(this.distance * Math.pow(0.9, input.zoom), 6, Math.min(400, this.maxDistance));
    const p = ac.state.position;
    const cam = this.camera;
    cam.position.set(
      p.x + Math.sin(this.yaw) * Math.cos(this.pitch) * this.distance,
      p.y + Math.sin(this.pitch) * this.distance,
      p.z + Math.cos(this.yaw) * Math.cos(this.pitch) * this.distance,
    );
    cam.up.set(0, 1, 0);
    cam.lookAt(p);
  }

  private free(dt: number, ac: AircraftEntity, input: CameraInput): void {
    this.freeYaw -= input.yaw;
    this.freePitch = MathUtils.clamp(this.freePitch + input.pitch, -1.5, 1.5);
    const cam = this.camera;
    cam.quaternion.setFromEuler(_euler.set(this.freePitch, this.freeYaw, 0, 'YXZ'));
    _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
    _right.crossVectors(_fwd, _up).normalize();
    const speed = FREE_SPEED * dt;
    this.freePos
      .addScaledVector(_right, input.move.x * speed)
      .addScaledVector(_up, input.move.y * speed)
      .addScaledVector(_fwd, (input.move.z + input.zoom * 0.5) * speed);
    // Stay within reach of the aircraft watched.
    const p = ac.state.position;
    const off = this.freePos.sub(p);
    if (off.length() > this.maxDistance) off.setLength(this.maxDistance);
    this.freePos.add(p);
    cam.position.copy(this.freePos);
  }

  private cockpit(ac: AircraftEntity, eye: Vector3, input: CameraInput): void {
    this.headYaw = MathUtils.clamp(this.headYaw - input.yaw, -2.8, 2.8);
    this.headPitch = MathUtils.clamp(this.headPitch + input.pitch, -0.7, 1.5);
    const { orientation, position } = ac.state;
    const cam = this.camera;
    _head.setFromEuler(_euler.set(this.headPitch, this.headYaw, 0, 'YXZ'));
    cam.quaternion.copy(orientation).multiply(_head);
    cam.position.copy(eye).applyQuaternion(orientation).add(position);
  }
}
