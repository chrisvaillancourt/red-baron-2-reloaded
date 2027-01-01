/**
 * Records a flight onto a tape (tape.ts) as it is flown. Headless and pure: it reads the core's
 * world, combat and event bus, and writes typed arrays sized when it starts, so a frame allocates
 * nothing. Feed it `afterStep()` after every SimCore step; it samples when a frame is due.
 */
import type { BombView, BulletView, CombatSystem, EventBus } from '../../core/interfaces';
import type { AircraftEntity, GameEvent } from '../../core/types';
import { getStationAim } from '../../sim';
import { encodeEvent, OUTCOMES, recordedEventType, type EventFields } from './eventCodec';
import { AIR_STEP, aimStations, DAMAGE_ZONE_KEYS, FLAG, FlightTape, G_STEP, SAMPLE_HZ, type TapeCast, type TapeSizes } from './tape';
import type { SessionWorld } from '../world';

/** What the recorder reads of a flight: SimCore has it. */
export interface TapeSource {
  readonly world: SessionWorld;
  readonly combat: CombatSystem;
  readonly bus: EventBus;
}

/** Velocity is kept in steps of this many m/s. */
export const VEL_STEP = 0.02;
/** Angular velocity (body frame; the sim clamps it to ±8 rad/s) in steps of this many rad/s. */
export const SPIN_STEP = 8 / 32767;
const SAMPLE_S = 1 / SAMPLE_HZ;
const LIVE_TRACERS = 1024;
const NO_BOMBS: readonly BombView[] = [];

export function castOf(world: SessionWorld): TapeCast {
  return {
    aircraft: world.allAircraft(),
    balloons: world.balloons,
    groundTargets: world.groundTargets,
    playerId: world.player?.id ?? null,
    mission: world.mission,
    world,
  };
}

const q16 = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
const q8 = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 127);
/**
 * 0..1 in a byte, the ends kept exact: the game asks "dead?" with >= 1 and "empty?" with <= 0, so
 * 255 is only 1 and above, and 0 only 0 and below. Ten hits of 0.1 (0.9999999999999999) are 254:
 * damaged, not dead.
 */
const u8 = (v: number) => (v >= 1 ? 255 : v <= 0 ? 0 : Math.max(1, Math.min(254, Math.round(v * 255))));
const clampI16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v)));

/** In DAMAGE_ZONE_KEYS order. Named reads: a keyed read of a number field allocates a box for it. */
/**
 * Each engine's damage. Until the combat system makes the list, each engine has the engine zone's
 * damage (as it will). Its own function, and a branch for each case: inline in writeAircraft, or with
 * `list?.[k] ?? zone`, it allocated on every twin's sample.
 */
function writeEngines(out: Uint8Array, at: number, engines: number, damage: AircraftEntity['damage']): void {
  const list = damage.engines;
  for (let k = 0; k < engines; k++) {
    if (list && k < list.length) out[at + k] = u8(list[k]);
    else out[at + k] = u8(damage.zones.engine);
  }
}

function writeZones(out: Uint8Array, at: number, z: AircraftEntity['damage']['zones']): void {
  out[at] = u8(z.engine);
  out[at + 1] = u8(z.fuelTank);
  out[at + 2] = u8(z.pilot);
  out[at + 3] = u8(z.gunner);
  out[at + 4] = u8(z.leftWing);
  out[at + 5] = u8(z.rightWing);
  out[at + 6] = u8(z.tail);
  out[at + 7] = u8(z.fuselage);
  out[at + 8] = u8(z.controls);
  out[at + 9] = u8(z.guns);
}

/**
 * Angle of attack, sideslip and g, cut to whole steps by the array (all stay far inside its range).
 * Its own function: written inline with clampI16 they made garbage every frame (tape.test.ts).
 */
function writeAir(out: Int16Array, at: number, st: AircraftEntity['state']): void {
  out[at] = st.aoa / AIR_STEP;
  out[at + 1] = st.sideslip / AIR_STEP;
  out[at + 2] = st.gLoad / G_STEP;
}

function flagsOf(ac: AircraftEntity, present: boolean): number {
  const d = ac.damage;
  let f = 0;
  if (d.onFire) f |= FLAG.onFire;
  if (d.smoking) f |= FLAG.smoking;
  if (d.fuelLeak) f |= FLAG.fuelLeak;
  if (d.engineDead) f |= FLAG.engineDead;
  if (d.pilotWounded) f |= FLAG.pilotWounded;
  if (d.pilotKilled) f |= FLAG.pilotKilled;
  if (d.structuralFailure) f |= FLAG.structuralFailure;
  if (d.destroyed) f |= FLAG.destroyed;
  if (ac.state.onGround) f |= FLAG.onGround;
  if (present) f |= FLAG.present;
  if (ac.state.stalled) f |= FLAG.stalled;
  if (ac.controls.blip) f |= FLAG.blip;
  return f;
}

export class TapeRecorder {
  readonly tape: FlightTape;
  private readonly slotOf = new Map<number, number>();
  private readonly present: Uint8Array;
  /** Guns fired since the last frame, one bit per mount, by aircraft slot. */
  private readonly fired: Uint16Array;
  private readonly fields: EventFields = { type: 0, a: 0, b: 0, c: 0, d: 0, n: 0, x: 0, y: 0, z: 0 };
  /** Tracers in flight and their tape records (the combat system reuses its round objects). */
  private readonly liveRefs: (BulletView | null)[] = new Array<BulletView | null>(LIVE_TRACERS).fill(null);
  private readonly liveRec = new Float64Array(LIVE_TRACERS);
  private readonly liveSeen = new Uint8Array(LIVE_TRACERS);
  private liveCount = 0;
  private nextSample = 0;
  private lastSample = 0;
  private readonly unsub: () => void;
  /** Gun stations, by aircraft slot (crewStations allocates). */
  private readonly stations: ReturnType<typeof aimStations>[];

  constructor(
    private readonly source: TapeSource,
    sizes?: TapeSizes,
  ) {
    const cast = castOf(source.world);
    this.tape = new FlightTape(cast, sizes);
    cast.aircraft.forEach((a, i) => this.slotOf.set(a.id, i));
    this.present = new Uint8Array(cast.aircraft.length);
    this.fired = new Uint16Array(cast.aircraft.length);
    this.stations = cast.aircraft.map((a) => aimStations(a.spec));
    this.unsub = source.bus.onAny((e) => this.onEvent(e));
    this.sample();
  }

  /** After every sim step: note new tracers; write a frame when one is due. */
  afterStep(): void {
    this.noteNewTracers();
    if (this.source.world.time + 1e-9 >= this.nextSample) this.sample();
  }

  dispose(): void {
    this.unsub();
  }

  private onEvent(e: GameEvent): void {
    if (!recordedEventType(e)) return;
    if (e.type === 'gun-fired' && e.mountIndex !== undefined) {
      const slot = this.slotOf.get(e.shooterId);
      if (slot !== undefined && e.mountIndex < 16) this.fired[slot] |= 1 << e.mountIndex;
    }
    encodeEvent(e, this.fields);
    this.tape.pushEvent(this.source.world.time, this.fields);
  }

  private sample(): void {
    const { world } = this.source;
    const tape = this.tape;
    const f = tape.frameSlot(tape.frameCount);
    tape.time[f] = world.time;
    this.present.fill(0);
    for (const ac of world.aircraft) {
      const s = this.slotOf.get(ac.id);
      if (s !== undefined) this.present[s] = 1;
    }
    const cast = tape.cast;
    for (let s = 0; s < cast.aircraft.length; s++) this.writeAircraft(f, s, cast.aircraft[s]);
    this.writeObjects(f);
    this.writeBombs(f);
    this.endTracers();
    tape.frameCount++;
    this.lastSample = world.time;
    this.nextSample = world.time + SAMPLE_S - 1e-6;
  }

  private writeAircraft(f: number, s: number, ac: AircraftEntity): void {
    const tape = this.tape;
    const i = f * tape.aircraftCount + s;
    const st = ac.state;
    tape.pos[i * 3] = st.position.x;
    tape.pos[i * 3 + 1] = st.position.y;
    tape.pos[i * 3 + 2] = st.position.z;
    const q = st.orientation;
    tape.quat[i * 4] = q16(q.x);
    tape.quat[i * 4 + 1] = q16(q.y);
    tape.quat[i * 4 + 2] = q16(q.z);
    tape.quat[i * 4 + 3] = q16(q.w);
    tape.vel[i * 3] = clampI16(st.velocity.x / VEL_STEP);
    tape.vel[i * 3 + 1] = clampI16(st.velocity.y / VEL_STEP);
    tape.vel[i * 3 + 2] = clampI16(st.velocity.z / VEL_STEP);
    const w = st.angularVelocity;
    tape.spin[i * 3] = clampI16(w.x / SPIN_STEP);
    tape.spin[i * 3 + 1] = clampI16(w.y / SPIN_STEP);
    tape.spin[i * 3 + 2] = clampI16(w.z / SPIN_STEP);
    tape.rpm[i] = Math.max(0, Math.min(65535, Math.round(st.engineRpm)));
    tape.speed[i] = Math.max(0, Math.min(65535, Math.round(st.airspeed * 100)));
    const cap = ac.spec.performance.fuelCapacityL;
    tape.fuel[i] = cap > 0 ? u8(st.fuelL / cap) : 0;
    const c = ac.controls;
    tape.ctl[i * 4] = q8(c.pitch);
    tape.ctl[i * 4 + 1] = q8(c.roll);
    tape.ctl[i * 4 + 2] = q8(c.yaw);
    tape.ctl[i * 4 + 3] = q8(c.throttle);
    writeAir(tape.air, i * 3, st);
    tape.guns[i] = this.fired[s];
    this.fired[s] = 0;
    this.writeAim(i, s, ac);
    writeZones(tape.zones, i * DAMAGE_ZONE_KEYS.length, ac.damage.zones);
    tape.flags[i] = flagsOf(ac, this.present[s] === 1);
    tape.outcome[i] = ac.outcome === null ? 0 : OUTCOMES.indexOf(ac.outcome) + 1;
    for (let k = 0; k < tape.stores; k++) tape.bombsAboard[i * tape.stores + k] = Math.min(255, ac.bombs?.[k] ?? 0);
    writeEngines(tape.engineDamage, i * tape.engines, tape.engines, ac.damage);
  }

  /** Each gun station's aim, in world axes (0, 0, 0 while the station is idle). */
  private writeAim(i: number, s: number, ac: AircraftEntity): void {
    const tape = this.tape;
    const list = this.stations[s];
    const at = i * tape.stations * 3;
    tape.aim.fill(0, at, at + tape.stations * 3);
    for (let k = 0; k < list.length; k++) {
      const w = getStationAim(ac, list[k]);
      if (!w) continue;
      tape.aim[at + k * 3] = q8(w.x);
      tape.aim[at + k * 3 + 1] = q8(w.y);
      tape.aim[at + k * 3 + 2] = q8(w.z);
    }
  }

  private writeObjects(f: number): void {
    const { tape } = this;
    const { balloons, groundTargets } = tape.cast;
    for (let k = 0; k < balloons.length; k++) {
      const b = balloons[k];
      const i = f * balloons.length + k;
      tape.balloonPos[i * 3] = b.position.x;
      tape.balloonPos[i * 3 + 1] = b.position.y;
      tape.balloonPos[i * 3 + 2] = b.position.z;
      tape.balloonState[i * 2] = u8(b.health);
      tape.balloonState[i * 2 + 1] = (b.burning ? 1 : 0) | (b.destroyed ? 2 : 0) | (b.observerBailed ? 4 : 0);
    }
    for (let k = 0; k < groundTargets.length; k++) {
      const g = groundTargets[k];
      const i = f * groundTargets.length + k;
      tape.groundState[i * 2] = u8(g.health);
      tape.groundState[i * 2 + 1] = g.destroyed ? 1 : 0;
    }
  }

  private writeBombs(f: number): void {
    const { tape } = this;
    const bombs = this.source.combat.bombs ?? NO_BOMBS;
    const n = Math.min(65535, bombs.length);
    tape.bombFrom[f] = tape.bombCount;
    tape.bombCountAt[f] = n;
    const cap = tape.sizes.bombs;
    for (let k = 0; k < n; k++) {
      const b = bombs[k];
      const i = tape.bombCount++ % cap;
      tape.bPos[i * 3] = b.position.x;
      tape.bPos[i * 3 + 1] = b.position.y;
      tape.bPos[i * 3 + 2] = b.position.z;
      tape.bVel[i * 3] = b.velocity.x;
      tape.bVel[i * 3 + 1] = b.velocity.y;
      tape.bVel[i * 3 + 2] = b.velocity.z;
      tape.bStore[i] = b.storeIndex;
      tape.bMass[i] = b.massKg;
      tape.bShooter[i] = b.shooterId;
      tape.bSide[i] = b.side === 'allied' ? 1 : 0;
      tape.bAge[i] = b.age;
    }
  }

  /** A tracer fired in the last step: write where it is now, and keep it to see when it ends. */
  private noteNewTracers(): void {
    const bullets = this.source.combat.bullets;
    const { tape } = this;
    const now = this.source.world.time;
    for (let k = 0; k < bullets.length; k++) {
      const b = bullets[k];
      if (!b.tracer || b.age > 1 / 100) continue;
      // A round object used again: its earlier round has ended.
      const was = this.findLive(b);
      if (was >= 0) {
        const rec = this.liveRec[was] % tape.sizes.tracers;
        // Written in an earlier step with the same spawn time: this very round, seen again.
        if (tape.trTime[rec] - tape.trAge[rec] >= now - b.age - 1e-6) continue;
        this.endLive(was, now - b.age);
      }
      const index = tape.tracerCount++;
      const i = index % tape.sizes.tracers;
      tape.trTime[i] = now;
      tape.trPos[i * 3] = b.position.x;
      tape.trPos[i * 3 + 1] = b.position.y;
      tape.trPos[i * 3 + 2] = b.position.z;
      tape.trVel[i * 3] = b.velocity.x;
      tape.trVel[i * 3 + 1] = b.velocity.y;
      tape.trVel[i * 3 + 2] = b.velocity.z;
      tape.trAge[i] = b.age;
      tape.trSide[i] = b.side === 'allied' ? 1 : 0;
      tape.trEnd[i] = Infinity;
      if (this.liveCount < LIVE_TRACERS) {
        this.liveRefs[this.liveCount] = b;
        this.liveRec[this.liveCount++] = index;
      }
    }
  }

  /** At each frame: tracers no longer in flight ended since the last frame. */
  private endTracers(): void {
    const bullets = this.source.combat.bullets;
    this.liveSeen.fill(0, 0, this.liveCount);
    for (let k = 0; k < bullets.length; k++) {
      const b = bullets[k];
      if (!b.tracer) continue;
      const j = this.findLive(b);
      if (j >= 0) this.liveSeen[j] = 1;
    }
    const mid = (this.lastSample + this.source.world.time) / 2;
    for (let j = this.liveCount - 1; j >= 0; j--) if (!this.liveSeen[j]) this.endLive(j, mid);
  }

  private findLive(b: BulletView): number {
    for (let j = 0; j < this.liveCount; j++) if (this.liveRefs[j] === b) return j;
    return -1;
  }

  private endLive(j: number, at: number): void {
    const tape = this.tape;
    const index = this.liveRec[j];
    if (index >= tape.firstTracer) tape.trEnd[index % tape.sizes.tracers] = at;
    const last = --this.liveCount;
    this.liveRefs[j] = this.liveRefs[last];
    this.liveRec[j] = this.liveRec[last];
    this.liveSeen[j] = this.liveSeen[last];
    this.liveRefs[last] = null;
  }
}
