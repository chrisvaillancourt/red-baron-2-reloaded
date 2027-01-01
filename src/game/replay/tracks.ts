/**
 * Tracers and bombs in flight at a replay time, drawn from the tape. A tracer is flown from where
 * it left the gun with the round's own drag and gravity at the sim's step, until the time the
 * tape says it ended: the same streak the flight drew, without running the combat again.
 */
import { Vector3 } from 'three';
import type { BombView, BulletView } from '../../core/interfaces';
import type { Side } from '../../core/types';
import { G } from '../../sim';
import { BULLET_DRAG_K } from '../../sim/combat/bullets';
import { SIM_HZ } from '../simCore';
import type { FlightTape } from './tape';

const H = 1 / SIM_HZ;
/** A round burns out and is dropped after this long (the combat system's BULLET_LIFE). */
const ROUND_LIFE = 3.5;
const sideOf = (code: number): Side => (code === 1 ? 'allied' : 'central');

interface Round extends BulletView {
  position: Vector3;
  velocity: Vector3;
  side: Side;
  age: number;
  /** The tape record, the time its state is at, and that state. */
  rec: number;
  simT: number;
  p: Vector3;
  v: Vector3;
}

export class TracerTrack {
  /** The tracers in flight at the last time shown. */
  readonly bullets: Round[] = [];
  private readonly spare: Round[] = [];
  /** The next tape record not yet in flight. */
  private next = 0;

  constructor(private readonly tape: FlightTape) {}

  /** Put the tracers as they were at `t`, from nothing. */
  seek(t: number): void {
    while (this.bullets.length) this.spare.push(this.bullets.pop()!);
    const { tape } = this;
    let i = this.firstFrom(t - ROUND_LIFE - 0.1);
    for (; i < tape.tracerCount && tape.trTime[i % tape.sizes.tracers] <= t; i++) this.launch(i, t);
    this.next = i;
    this.moveTo(t);
  }

  /** Move on to `t` (later than the last time shown): fly the rounds, add new ones, drop ended ones. */
  advance(t: number): void {
    const { tape } = this;
    while (this.next < tape.tracerCount && tape.trTime[this.next % tape.sizes.tracers] <= t) this.launch(this.next++, t);
    this.moveTo(t);
  }

  private firstFrom(t: number): number {
    const { tape } = this;
    let lo = tape.firstTracer;
    let hi = tape.tracerCount;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tape.trTime[mid % tape.sizes.tracers] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private launch(index: number, t: number): void {
    const { tape } = this;
    const i = index % tape.sizes.tracers;
    if (t >= tape.trEnd[i] || t - tape.trTime[i] + tape.trAge[i] > ROUND_LIFE) return;
    const r =
      this.spare.pop() ?? ({ position: new Vector3(), velocity: new Vector3(), p: new Vector3(), v: new Vector3(), tracer: true } as Round);
    r.rec = index;
    r.simT = tape.trTime[i];
    r.p.fromArray(tape.trPos, i * 3);
    r.v.fromArray(tape.trVel, i * 3);
    r.side = sideOf(tape.trSide[i]);
    this.bullets.push(r);
  }

  private moveTo(t: number): void {
    const { tape } = this;
    for (let k = this.bullets.length - 1; k >= 0; k--) {
      const r = this.bullets[k];
      const i = r.rec % tape.sizes.tracers;
      const age = t - tape.trTime[i] + tape.trAge[i];
      if (t >= tape.trEnd[i] || age > ROUND_LIFE) {
        this.bullets[k] = this.bullets[this.bullets.length - 1];
        this.bullets.pop();
        this.spare.push(r);
        continue;
      }
      while (r.simT + H <= t + 1e-9) {
        const sp = r.v.length();
        r.v.multiplyScalar(Math.max(0, 1 - BULLET_DRAG_K * sp * H));
        r.v.y -= G * H;
        r.p.addScaledVector(r.v, H);
        r.simT += H;
      }
      r.position.copy(r.p).addScaledVector(r.v, t - r.simT);
      r.velocity.copy(r.v);
      r.age = age;
    }
  }
}

interface Bomb extends BombView {
  position: Vector3;
  velocity: Vector3;
  storeIndex: number;
  massKg: number;
  shooterId: number;
  side: Side;
  age: number;
}

/** The bombs in flight at a replay time: the nearest earlier frame's, carried on by their velocity. */
export class BombTrack {
  readonly bombs: Bomb[] = [];
  private readonly pool: Bomb[] = [];

  constructor(private readonly tape: FlightTape) {}

  show(frame: number, t: number): void {
    const { tape } = this;
    const slot = tape.frameSlot(frame);
    const from = tape.bombFrom[slot];
    const n = from < tape.bombCount - tape.sizes.bombs ? 0 : tape.bombCountAt[slot];
    const dt = t - tape.time[slot];
    this.bombs.length = 0;
    for (let k = 0; k < n; k++) {
      const i = (from + k) % tape.sizes.bombs;
      const b = (this.pool[k] ??= {
        position: new Vector3(),
        velocity: new Vector3(),
        storeIndex: 0,
        massKg: 0,
        shooterId: 0,
        side: 'central',
        age: 0,
      });
      b.velocity.fromArray(tape.bVel, i * 3);
      b.position.fromArray(tape.bPos, i * 3).addScaledVector(b.velocity, dt);
      b.position.y -= 0.5 * G * dt * dt;
      b.velocity.y -= G * dt;
      b.storeIndex = tape.bStore[i];
      b.massKg = tape.bMass[i];
      b.shooterId = tape.bShooter[i];
      b.side = sideOf(tape.bSide[i]);
      b.age = tape.bAge[i] + dt;
      this.bombs.push(b);
    }
  }
}
