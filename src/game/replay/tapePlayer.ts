/**
 * Plays a tape back: entities that look like the flight's own (the same `AircraftEntity`,
 * `BalloonEntity` and `GroundTargetEntity` shapes the renderer, the aircraft visuals and the
 * cameras read), placed at any time between the samples, and the events in between, once each,
 * in order. Nothing is simulated again.
 *
 * Positions are interpolated with the recorded velocities (cubic Hermite), orientations by slerp,
 * and everything discrete (damage, fire, bombs aboard, outcome) is the last sample's.
 */
import { Quaternion, Vector3 } from 'three';
import type { AircraftEntity, BalloonEntity, CrewStationId, GroundTargetEntity } from '../../core/types';
import { createControls, createDamageState, createGunStates } from '../../sim';
import { decodeEvent, OUTCOMES, type EventFields, type RecordedEvent } from './eventCodec';
import { AIR_STEP, aimStations, DAMAGE_ZONE_KEYS, engineSlots, FLAG, G_STEP, type FlightTape } from './tape';
import { SPIN_STEP, VEL_STEP } from './tapeRecorder';
import { BombTrack, TracerTrack } from './tracks';

/** A jump this long between two samples is a teleport (a spawn, a wreck put down): snap, don't smear. */
const SNAP_M = 100;
const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _v0 = new Vector3();
const _v1 = new Vector3();

const _dq = new Quaternion();
/** Turn `q` by a body-frame angular velocity for `dt` seconds (either way), as the sim integrates it. */
function spinBy(q: Quaternion, wx: number, wy: number, wz: number, dt: number): void {
  const rate = Math.hypot(wx, wy, wz);
  if (rate < 1e-9) return;
  const half = (rate * dt) / 2;
  const k = Math.sin(half) / rate;
  q.multiply(_dq.set(wx * k, wy * k, wz * k, Math.cos(half)));
}

function viewOf(ac: AircraftEntity): AircraftEntity {
  return {
    id: ac.id,
    kind: 'aircraft',
    spec: ac.spec,
    side: ac.side,
    nation: ac.nation,
    livery: ac.livery,
    callsign: ac.callsign,
    aceId: ac.aceId,
    skill: ac.skill,
    flightId: ac.flightId,
    controller: ac.controller,
    controls: createControls(0),
    state: {
      position: new Vector3(),
      velocity: new Vector3(),
      orientation: new Quaternion(),
      angularVelocity: new Vector3(),
      airspeed: 0,
      altitude: 0,
      heightAboveGround: 0,
      aoa: 0,
      sideslip: 0,
      gLoad: 1,
      engineRpm: 0,
      fuelL: 0,
      onGround: false,
      stalled: false,
    },
    guns: createGunStates(ac.spec, true),
    damage: { ...createDamageState(), engines: engineSlots(ac) ? new Array<number>(engineSlots(ac)).fill(0) : undefined },
    outcome: null,
    bombs: ac.bombs ? ac.bombs.map(() => 0) : undefined,
  };
}

/** A gun station's recorded aim. */
export interface GunnerAim {
  station: CrewStationId;
  /** Laying his gun at the time shown (else idle, and `direction` means nothing). */
  active: boolean;
  /** World axes, unit. */
  direction: Vector3;
}

export class TapePlayer {
  /** Every aircraft of the flight, by tape slot. */
  readonly aircraft: AircraftEntity[];
  /** Those in the air (or on the ground, in play) at the time shown. */
  readonly present: AircraftEntity[] = [];
  readonly balloons: BalloonEntity[];
  readonly groundTargets: GroundTargetEntity[];
  /** Each aircraft's gun stations, by tape slot. */
  readonly aims: GunnerAim[][];
  readonly tracers: TracerTrack;
  readonly bombTrack: BombTrack;
  /** The time shown. */
  time = 0;
  private frame = 0;
  private nextEvent = 0;
  private readonly fields: EventFields = { type: 0, a: 0, b: 0, c: 0, d: 0, n: 0, x: 0, y: 0, z: 0 };

  constructor(readonly tape: FlightTape) {
    const { cast } = tape;
    this.aircraft = cast.aircraft.map(viewOf);
    this.aims = cast.aircraft.map((a) => aimStations(a.spec).map((station) => ({ station, active: false, direction: new Vector3() })));
    this.balloons = cast.balloons.map((b) => ({ ...b, position: b.position.clone(), anchor: b.anchor.clone() }));
    this.groundTargets = cast.groundTargets.map((g) => ({ ...g, position: g.position.clone() }));
    this.tracers = new TracerTrack(tape);
    this.bombTrack = new BombTrack(tape);
    this.seek(tape.startTime);
  }

  get player(): AircraftEntity | null {
    const id = this.tape.cast.playerId;
    return this.aircraft.find((a) => a.id === id) ?? null;
  }

  /** Show time `t` without its events: a jump, either way. */
  seek(t: number): void {
    this.time = this.clamp(t);
    this.frame = this.tape.frameAt(this.time);
    this.nextEvent = this.tape.eventAfter(this.time);
    this.place(false);
    this.tracers.seek(this.time);
  }

  /**
   * Move on to `t`, no earlier than the time shown, handing each event between to `emit`, once,
   * in order. Guns fired on the way flash.
   */
  advance(t: number, emit: (e: RecordedEvent) => void): void {
    const to = Math.max(this.time, this.clamp(t));
    const { tape } = this;
    while (this.nextEvent < tape.eventCount) {
      const at = tape.evTime[this.nextEvent % tape.sizes.events];
      if (at > to) break;
      tape.readEvent(this.nextEvent++, this.fields);
      emit(decodeEvent(this.fields));
    }
    const from = this.frame;
    this.time = to;
    this.frame = tape.frameAt(to);
    this.place(true, from);
    this.tracers.advance(to);
  }

  private clamp(t: number): number {
    return Math.min(this.tape.endTime, Math.max(this.tape.startTime, t));
  }

  /** Put every entity at the time shown. `flash`: fire the guns fired since frame `from`. */
  private place(flash: boolean, from = this.frame): void {
    const { tape } = this;
    const f0 = this.frame;
    const f1 = Math.min(f0 + 1, tape.frameCount - 1);
    const t0 = tape.frameTime(f0);
    const t1 = tape.frameTime(f1);
    const s = t1 > t0 ? Math.min(1, Math.max(0, (this.time - t0) / (t1 - t0))) : 0;
    this.present.length = 0;
    for (let k = 0; k < this.aircraft.length; k++) {
      const v = this.aircraft[k];
      this.placeAircraft(k, f0, f1, s, t1 - t0);
      this.discrete(k, v, tape.frameSlot(f0));
      if (flash) this.fireGuns(k, v, from, f0);
      if (tape.flags[tape.frameSlot(f0) * tape.aircraftCount + k] & FLAG.present) this.present.push(v);
    }
    this.placeObjects(tape.frameSlot(f0), tape.frameSlot(f1), s);
    this.bombTrack.show(f0, this.time);
  }

  private placeAircraft(k: number, f0: number, f1: number, s: number, h: number): void {
    const { tape } = this;
    const a = tape.aircraftCount;
    const i0 = tape.frameSlot(f0) * a + k;
    const i1 = tape.frameSlot(f1) * a + k;
    const st = this.aircraft[k].state;
    const p = st.position;
    _v0.fromArray(tape.pos, i0 * 3);
    _v1.fromArray(tape.pos, i1 * 3);
    const snap = _v0.distanceToSquared(_v1) > SNAP_M * SNAP_M;
    const vx0 = tape.vel[i0 * 3] * VEL_STEP;
    const vy0 = tape.vel[i0 * 3 + 1] * VEL_STEP;
    const vz0 = tape.vel[i0 * 3 + 2] * VEL_STEP;
    const vx1 = tape.vel[i1 * 3] * VEL_STEP;
    const vy1 = tape.vel[i1 * 3 + 1] * VEL_STEP;
    const vz1 = tape.vel[i1 * 3 + 2] * VEL_STEP;
    if (snap) {
      p.copy(s < 0.5 ? _v0 : _v1);
      st.velocity.set(vx0, vy0, vz0);
    } else {
      // Cubic Hermite: matches both samples' positions and velocities.
      const s2 = s * s;
      const s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = (s3 - 2 * s2 + s) * h;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = (s3 - s2) * h;
      p.set(
        h00 * _v0.x + h10 * vx0 + h01 * _v1.x + h11 * vx1,
        h00 * _v0.y + h10 * vy0 + h01 * _v1.y + h11 * vy1,
        h00 * _v0.z + h10 * vz0 + h01 * _v1.z + h11 * vz1,
      );
      st.velocity.set(vx0 + (vx1 - vx0) * s, vy0 + (vy1 - vy0) * s, vz0 + (vz1 - vz0) * s);
    }
    _q0.set(tape.quat[i0 * 4], tape.quat[i0 * 4 + 1], tape.quat[i0 * 4 + 2], tape.quat[i0 * 4 + 3]).normalize();
    _q1.set(tape.quat[i1 * 4], tape.quat[i1 * 4 + 1], tape.quat[i1 * 4 + 2], tape.quat[i1 * 4 + 3]).normalize();
    if (snap) st.orientation.copy(s < 0.5 ? _q0 : _q1);
    else this.turn(st.orientation, i0, i1, s, h);
    const lerp = (arr: Uint16Array, scale: number) => (arr[i0] + (arr[i1] - arr[i0]) * s) * scale;
    st.engineRpm = lerp(tape.rpm, 1);
    st.airspeed = lerp(tape.speed, 0.01);
    st.altitude = p.y;
    // As the sim has it: the crash of a wreck reaching the ground is heard from this (audioEngine.ts).
    st.heightAboveGround = p.y - tape.cast.world.groundHeightAt(p.x, p.z);
    const air = (j: number) => tape.air[i0 * 3 + j] + (tape.air[i1 * 3 + j] - tape.air[i0 * 3 + j]) * s;
    st.aoa = air(0) * AIR_STEP;
    st.sideslip = air(1) * AIR_STEP;
    st.gLoad = air(2) * G_STEP;
    const sp = tape.spin;
    st.angularVelocity.set(
      (sp[i0 * 3] + (sp[i1 * 3] - sp[i0 * 3]) * s) * SPIN_STEP,
      (sp[i0 * 3 + 1] + (sp[i1 * 3 + 1] - sp[i0 * 3 + 1]) * s) * SPIN_STEP,
      (sp[i0 * 3 + 2] + (sp[i1 * 3 + 2] - sp[i0 * 3 + 2]) * s) * SPIN_STEP,
    );
    const c = this.aircraft[k].controls;
    const ctl = (j: number) => (tape.ctl[i0 * 4 + j] + (tape.ctl[i1 * 4 + j] - tape.ctl[i0 * 4 + j]) * s) / 127;
    c.pitch = ctl(0);
    c.roll = ctl(1);
    c.yaw = ctl(2);
    c.throttle = ctl(3);
  }

  /**
   * The orientation between two samples (in _q0, _q1): each sample turned on by its own angular
   * velocity toward the time shown, the two blended as a cubic blends positions. Plain slerp is
   * off by half a degree in a snap roll; this is a few hundredths.
   */
  private turn(out: Quaternion, i0: number, i1: number, s: number, h: number): void {
    const { spin } = this.tape;
    spinBy(_q0, spin[i0 * 3] * SPIN_STEP, spin[i0 * 3 + 1] * SPIN_STEP, spin[i0 * 3 + 2] * SPIN_STEP, s * h);
    spinBy(_q1, spin[i1 * 3] * SPIN_STEP, spin[i1 * 3 + 1] * SPIN_STEP, spin[i1 * 3 + 2] * SPIN_STEP, (s - 1) * h);
    out.slerpQuaternions(_q0, _q1, s * s * (3 - 2 * s));
  }

  /** Damage, fire, crew, bombs aboard and outcome: as at the last sample. */
  private discrete(k: number, v: AircraftEntity, slot: number): void {
    const { tape } = this;
    const i = slot * tape.aircraftCount + k;
    const d = v.damage;
    const zc = DAMAGE_ZONE_KEYS.length;
    for (let z = 0; z < zc; z++) d.zones[DAMAGE_ZONE_KEYS[z]] = tape.zones[i * zc + z] / 255;
    const f = tape.flags[i];
    d.onFire = !!(f & FLAG.onFire);
    d.smoking = !!(f & FLAG.smoking);
    d.fuelLeak = !!(f & FLAG.fuelLeak);
    d.engineDead = !!(f & FLAG.engineDead);
    d.pilotWounded = !!(f & FLAG.pilotWounded);
    d.pilotKilled = !!(f & FLAG.pilotKilled);
    d.structuralFailure = !!(f & FLAG.structuralFailure);
    d.destroyed = !!(f & FLAG.destroyed);
    v.state.onGround = !!(f & FLAG.onGround);
    v.state.stalled = !!(f & FLAG.stalled);
    v.controls.blip = !!(f & FLAG.blip);
    v.outcome = tape.outcome[i] === 0 ? null : OUTCOMES[tape.outcome[i] - 1];
    const cap = v.spec.performance.fuelCapacityL;
    v.state.fuelL = (tape.fuel[i] / 255) * cap;
    if (v.bombs) for (let b = 0; b < v.bombs.length; b++) v.bombs[b] = tape.bombsAboard[i * tape.stores + b];
    if (d.engines) for (let e = 0; e < d.engines.length; e++) d.engines[e] = tape.engineDamage[i * tape.engines + e] / 255;
    const aims = this.aims[k];
    for (let j = 0; j < aims.length; j++) {
      const at = (i * tape.stations + j) * 3;
      const x = tape.aim[at];
      const y = tape.aim[at + 1];
      const z = tape.aim[at + 2];
      aims[j].active = x !== 0 || y !== 0 || z !== 0;
      if (aims[j].active) aims[j].direction.set(x, y, z).normalize();
    }
  }

  /** A gun that fired in a frame passed since the last time shown flashes (its cooldown rises, see gunFired.ts). */
  private fireGuns(k: number, v: AircraftEntity, from: number, to: number): void {
    const { tape } = this;
    let bits = 0;
    for (let f = Math.max(from + 1, tape.firstFrame); f <= to; f++) bits |= tape.guns[tape.frameSlot(f) * tape.aircraftCount + k];
    for (let g = 0; g < v.guns.length && bits; g++) if (bits & (1 << g)) v.guns[g].cooldown += 1;
  }

  private placeObjects(slot0: number, slot1: number, s: number): void {
    const { tape } = this;
    const nb = this.balloons.length;
    for (let k = 0; k < nb; k++) {
      const b = this.balloons[k];
      const i0 = slot0 * nb + k;
      const i1 = slot1 * nb + k;
      _v0.fromArray(tape.balloonPos, i0 * 3);
      _v1.fromArray(tape.balloonPos, i1 * 3);
      b.position.lerpVectors(_v0, _v1, s);
      b.health = tape.balloonState[i0 * 2] / 255;
      const f = tape.balloonState[i0 * 2 + 1];
      b.burning = !!(f & 1);
      b.destroyed = !!(f & 2);
      b.observerBailed = !!(f & 4);
    }
    const ng = this.groundTargets.length;
    for (let k = 0; k < ng; k++) {
      const g = this.groundTargets[k];
      const i = slot0 * ng + k;
      g.health = tape.groundState[i * 2] / 255;
      g.destroyed = tape.groundState[i * 2 + 1] === 1;
    }
  }
}
