/**
 * Flying a bomber over its target and dropping its bombs (docs/ai.md "Bombers"): the run by a
 * formation's leader or a bomber alone, and the release, his own or on his leader's signal.
 */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, Waypoint } from '../core/types';
import { crewStations } from '../data/crew';
import { getBombStats, predictBombImpact } from '../sim/bombs';
import type { SteerCommand } from './autopilot';
import {
  bombsAboard,
  canBomb,
  chooseAimTarget,
  MAX_RUNS,
  RELEASE_CROSS_M,
  REVERSE_OUT_M,
  RUN_FACING,
  RUN_HOLD_S,
  RUN_MIN_TURN_IN_M,
  RUN_START_M,
  STICK_INTERVAL_S,
  TARGET_AREA_M,
} from './bombing';
import { hasMateInFormation, type Formation } from './formation';
import { clamp, DEG, forwardOf } from './math';
import { limitTurnDemand, toPointSteer } from './navigation';
import { isAlive } from './perception';
import type { Pilot } from './pilot';

const _heading = new Vector3();
const _to = new Vector3();
const _rel = new Vector3();

export class BombRun {
  /** The run at the current 'bomb' waypoint (a formation leader, or a bomber alone). */
  private run: { stage: 'approach' | 'run' | 'reverse'; targetId: number | null; runs: number; dir: Vector3; alt: number } | null = null;
  /** A stick being released: bombs still to go in it, and when the next goes. */
  private stick: { left: number; next: number } | null = null;
  /** The formation leader's bombs dropped when last seen: a bomber releases on his leader's. */
  private leaderDrops: { id: number; dropped: number } | null = null;
  /** Released on the leader: where his first bomb will fall, his track, and until when to wait. */
  private onLeader: { x: number; z: number; dir: Vector3; until: number } | null = null;
  /** After his stick, the leader holds the run for the bombers releasing on him (`hold`). */
  private held: { dir: Vector3; alt: number; until: number } | null = null;

  constructor(
    private readonly pilot: Pilot,
    private readonly formation: Formation,
  ) {}

  /** On the straight and level run over the target. */
  get overTarget(): boolean {
    return this.run?.stage === 'run';
  }

  /** The waypoint is done with: off a run, hold it a little for the formation (`hold`). */
  leave(): void {
    const r = this.run;
    this.held = r?.stage === 'run' ? { dir: r.dir.clone(), alt: r.alt, until: this.pilot.now + RUN_HOLD_S } : null;
    this.run = null;
  }

  /**
   * The bomb run at a 'bomb' waypoint, for a formation's leader or a bomber alone. He
   * approaches at the waypoint's height and picks the target whose stick puts the most of his
   * formation's tracks over a target. From RUN_START_M out he flies straight and level,
   * steering only small heading corrections to lay the predicted impact (`predictBombImpact`)
   * onto it, and starts his stick when the impact reaches it (so the stick straddles it). Too
   * far off to one side, he goes round for another run; on the last he releases anyway.
   * Returns false when there is nothing left to bomb.
   */
  steerRun(self: AircraftEntity, world: WorldQuery, wp: Waypoint, steer: SteerCommand): boolean {
    let targets = world.groundTargets.filter(
      (g) => !g.destroyed && g.side !== self.side && Math.hypot(g.position.x - wp.x, g.position.z - wp.z) < TARGET_AREA_M,
    );
    // Flak is there to defend the target, not to be it (as for strafers).
    const real = targets.filter((g) => g.type !== 'aa-gun');
    if (real.length) targets = real;
    if (!targets.length) return false;
    const s = self.state;
    const hv = _heading.set(s.velocity.x, 0, s.velocity.z);
    if (hv.lengthSq() < 1) forwardOf(s.orientation, hv).setY(0);
    hv.normalize();
    const alt = wp.altitude;
    const run = (this.run ??= { stage: 'approach', targetId: null, runs: 0, dir: hv.clone(), alt });
    let aim = run.targetId != null ? targets.find((t) => t.id === run.targetId) : undefined;
    steer.speed = this.pilot.traits.cruiseSpeed;
    steer.maxG = 2;
    if (run.stage === 'reverse') {
      // Round for another run: out beyond the run's start, back along the last run (or the
      // way he came, if he never had one), in banked turns. The approach then turns him in.
      const px = wp.x - run.dir.x * REVERSE_OUT_M;
      const pz = wp.z - run.dir.z * REVERSE_OUT_M;
      steer.dir.copy(toPointSteer(self, px, alt, pz));
      limitTurnDemand(self, steer.dir, 40 * DEG);
      if (Math.hypot(px - s.position.x, pz - s.position.z) < 1200) run.stage = 'approach';
      return true;
    }
    if (run.stage === 'approach' || !aim) {
      const to = _to.set(wp.x - s.position.x, 0, wp.z - s.position.z);
      if (to.lengthSq() < 1) to.copy(hv);
      to.normalize();
      aim = chooseAimTarget(targets, formationLateral(self, world, to), s.position, to, bombCharge(self)) ?? targets[0];
      run.targetId = aim.id;
      const d = Math.hypot(aim.position.x - s.position.x, aim.position.z - s.position.z);
      const facing = Math.acos(clamp(hv.dot(to), -1, 1));
      if (d > RUN_START_M || facing > RUN_FACING) {
        // Too close to turn in and still settle on the run: go out and come round.
        if (d < RUN_MIN_TURN_IN_M && facing > RUN_FACING) {
          run.stage = 'reverse';
          run.dir.copy(to);
          return true;
        }
        steer.dir.copy(toPointSteer(self, aim.position.x, alt, aim.position.z));
        return true;
      }
      run.stage = 'run';
      run.dir.copy(to);
    }
    this.pilot.phase = 'bomb-run';
    const pred = predictBombImpact(self, world.env);
    if (!pred) return false;
    const ex = aim.position.x - pred.point.x;
    const ez = aim.position.z - pred.point.z;
    const along = ex * hv.x + ez * hv.z;
    const cross = -ex * hv.z + ez * hv.x;
    // Straight and level: small heading corrections only (about 11° at most), gentle g.
    const corr = clamp(cross / Math.max(along, 400), -0.2, 0.2);
    steer.dir.set(hv.x - hv.z * corr, 0, hv.z + hv.x * corr).normalize();
    steer.dir.y = levelGradient(self, alt);
    steer.maxG = 1.4;
    if (!this.stick) {
      const gs = Math.hypot(s.velocity.x, s.velocity.z);
      const half = ((bombsAboard(self) - 1) / 2) * this.stickInterval() * gs;
      if (along <= half && along > -60 && (Math.abs(cross) < RELEASE_CROSS_M || run.runs >= MAX_RUNS - 1)) {
        this.stick = { left: bombsAboard(self), next: this.pilot.now };
      } else if (along < -60) {
        run.runs++;
        run.stage = 'reverse';
        run.dir.copy(hv);
      }
    }
    return true;
  }

  /**
   * After his own stick, the leader holds the run's heading and height while the bombers
   * releasing on him still have bombs to drop (at most RUN_HOLD_S): turning off at once would
   * swing their sticks across the target. Returns false when there is nothing to hold for.
   */
  hold(self: AircraftEntity, world: WorldQuery, steer: SteerCommand): boolean {
    const h = this.held;
    if (!h || this.pilot.now >= h.until) return false;
    // His own stick still going (the targets gone under it), or bombers releasing on him.
    if (!this.stick && !hasMateInFormation(self, world, 600, canBomb)) {
      this.held = null;
      return false;
    }
    steer.dir.copy(h.dir);
    steer.dir.y = levelGradient(self, h.alt);
    steer.speed = this.pilot.traits.cruiseSpeed;
    steer.maxG = 1.4;
    return true;
  }

  /**
   * Releasing on the leader: straight and level on his heading, no sideways correction into
   * the slot. A bomb keeps the aircraft's drift through a 20-odd second fall, so 10 m/s
   * sideways at release puts it 200 m off. Leaves `steer` alone at any other time.
   */
  steadyBehind(self: AircraftEntity, leader: AircraftEntity, steer: SteerCommand): void {
    if (!this.stick && !this.onLeader) return;
    const lv = leader.state.velocity;
    steer.dir.set(lv.x, 0, lv.z);
    if (steer.dir.lengthSq() < 1) forwardOf(leader.state.orientation, steer.dir).setY(0);
    steer.dir.normalize();
    steer.dir.y = levelGradient(self, leader.state.position.y);
    steer.maxG = 1.4;
  }

  /**
   * Bomb release (the sim's held input: one bomb per false-to-true change). A leader's stick
   * is started by his bomb run. A bomber in formation releases on his leader's first bomb, as
   * crews did: he starts his stick when his own predicted impact comes abreast of where the
   * leader's first bomb falls (at most 4 s later), so the formation's bombs fall abreast
   * rather than short or long.
   */
  release(self: AircraftEntity, world: WorldQuery): void {
    const { now } = this.pilot;
    const c = self.controls;
    const was = !!c.releaseBomb;
    c.releaseBomb = false;
    if (this.pilot.opts.task !== 'bomb' || !self.bombs) return;
    // The player at the bombsight releases for himself (StationInputs.releaseBomb): the AI
    // flying his aircraft meanwhile only flies him the run.
    const si = self.stationInputs;
    const playerAims = !!si && !!crewStations(self.spec).find((st) => st.id === si.station)?.bombAimer;
    if (!canBomb(self) || playerAims) {
      this.stick = null;
      this.onLeader = null;
      return;
    }
    const leader = this.pilot.phase === 'formation' ? this.formation.leader(self, world) : null;
    if (leader) this.watchLeader(self, leader, world);
    // Let go when our own bombs would fall abreast of his: our speed and place in the
    // formation change how far ours are thrown, so time it on our own sight.
    const ol = this.onLeader;
    if (ol && !this.stick) {
      const mine = predictBombImpact(self, world.env)?.point;
      const along = mine ? (ol.x - mine.x) * ol.dir.x + (ol.z - mine.z) * ol.dir.z : 0;
      if (along <= 0 || now >= ol.until) {
        this.stick = { left: bombsAboard(self), next: now };
        this.onLeader = null;
      }
    }
    const st = this.stick;
    if (!st) return;
    if (now >= st.next && !was) {
      c.releaseBomb = true;
      st.left--;
      st.next = now + this.stickInterval() - 1e-3;
    }
    if (st.left <= 0) this.stick = null;
  }

  /** Get ready to release when the leader's first bomb goes. */
  private watchLeader(self: AircraftEntity, leader: AircraftEntity, world: WorldQuery): void {
    const { dropped } = getBombStats(leader);
    const seen = this.leaderDrops;
    if (!seen || seen.id !== leader.id) {
      this.leaderDrops = { id: leader.id, dropped };
      return;
    }
    if (dropped <= seen.dropped) return;
    seen.dropped = dropped;
    if (this.stick || this.onLeader || leader.state.position.distanceToSquared(self.state.position) >= 400 * 400) return;
    // His first bomb falls about where his next would now (one AI tick later, ~1.5 m on).
    const p = predictBombImpact(leader, world.env)?.point ?? leader.state.position;
    const dir = new Vector3(leader.state.velocity.x, 0, leader.state.velocity.z);
    if (dir.lengthSq() < 1) forwardOf(leader.state.orientation, dir).setY(0);
    dir.normalize();
    this.onLeader = { x: p.x, z: p.z, dir, until: this.pilot.now + 4 };
  }

  /** The stick's real interval: STICK_INTERVAL_S rounded up to whole AI ticks. */
  private stickInterval(): number {
    const dt = this.pilot.dt > 0 ? this.pilot.dt : 1 / 30;
    return Math.max(1, Math.ceil((STICK_INTERVAL_S - 1e-3) / dt)) * dt;
  }
}

/** Gentle climb or descent back to height `alt` on a level run. */
function levelGradient(self: AircraftEntity, alt: number): number {
  return clamp((alt - self.state.position.y) / 800, -0.04, 0.04);
}

/** Each formation member's offset (m) to our right across `dir`, ours (0) first: bombers with bombs, following us, within 400 m. */
function formationLateral(self: AircraftEntity, world: WorldQuery, dir: Vector3): number[] {
  const out = [0];
  for (const a of world.aircraft) {
    if (a === self || a.flightId !== self.flightId || !isAlive(a) || !canBomb(a)) continue;
    const rel = _rel.copy(a.state.position).sub(self.state.position);
    if (rel.lengthSq() > 400 * 400) continue;
    out.push(-rel.x * dir.z + rel.z * dir.x);
  }
  return out;
}

/** The charge (kg) of the next bomb, for aiming. */
function bombCharge(self: AircraftEntity): number {
  const st = self.spec.bombs ?? [];
  let best = 0;
  for (let i = 0; i < st.length; i++) if ((self.bombs?.[i] ?? 0) > 0) best = Math.max(best, st[i].explosiveKg);
  return best || 10;
}
