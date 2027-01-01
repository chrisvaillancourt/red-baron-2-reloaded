/**
 * Boom-and-zoom (DECISIONS "Out-turned pilots fly boom-and-zoom", docs/ai.md "Inside a pilot"):
 * climb to a setup point above (and up-sun of) the target, dive through with one burst, zoom back
 * up along the pass instead of turning after him, and set up again.
 */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import type { SteerCommand } from './autopilot';
import type { Guns } from './guns';
import { LOW_AGL } from './maneuvers';
import { angleBetween, DEG, forwardOf } from './math';
import { interceptSteer, levelOffAtDiveLimit } from './navigation';
import { isAttacking } from './perception';
import type { Pilot } from './pilot';
import { attackSetupPoint, outTurnedBy, TACTICS_FLAGS } from './tactics';

type Stage = 'position' | 'attack' | 'zoom';

const _f = new Vector3();
const _rel = new Vector3();
const _tmp = new Vector3();

export class BoomZoom {
  private cycle: { stage: Stage; since: number; targetId: number } | null = null;

  constructor(
    private readonly pilot: Pilot,
    private readonly guns: Guns,
  ) {}

  stop(): void {
    this.cycle = null;
  }

  /** Out-turned pilots (and, later, energy types) fly boom-and-zoom rather than turn. */
  suits(self: AircraftEntity, tgt: AircraftEntity): boolean {
    const { profile, tactics, traits } = this.pilot;
    if (profile.t < 0.3 || tactics.commitment >= 1 || tgt.spec.role !== 'fighter') return false;
    const want = (TACTICS_FLAGS.boomZoomEnergy && traits.style === 'energy') || (TACTICS_FLAGS.boomZoomOutTurned && outTurnedBy(self, tgt));
    if (!want) return false;
    if (!TACTICS_FLAGS.boomZoomHighOnly) return true;
    // Only with the height already in hand: keep diving and zooming while the cycle lasts,
    // but never climb for position with him close; that just hands him the shot.
    if (this.cycle?.targetId === tgt.id && this.cycle.stage !== 'position') return true;
    return self.state.position.y - tgt.state.position.y > tactics.heightAdv * 0.6;
  }

  steer(self: AircraftEntity, tgt: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
    const { now, profile, tactics } = this.pilot;
    const s = self.state;
    _rel.copy(tgt.state.position).sub(s.position);
    forwardOf(s.orientation, _f);
    if (this.cycle?.targetId !== tgt.id) {
      const high = s.position.y - tgt.state.position.y > tactics.heightAdv * 0.6;
      this.cycle = { stage: high ? 'attack' : 'position', since: now, targetId: tgt.id };
    }
    const stage = this.nextStage(self, tgt, this.cycle.stage, now - this.cycle.since);
    if (stage !== this.cycle.stage) this.cycle = { stage, since: now, targetId: tgt.id };

    steer.speed = Infinity;
    steer.minAgl = profile.groundMargin * 0.6;
    steer.maxG = stage === 'attack' ? profile.maxG : Math.min(profile.maxG, 3.5);
    if (stage === 'position') this.climbAbove(self, tgt, world, steer);
    else if (stage === 'zoom') this.zoomAway(self, steer);
    else this.diveThrough(self, tgt, steer);
  }

  /** The stage to fly now, after `seconds` in `stage`. */
  private nextStage(self: AircraftEntity, tgt: AircraftEntity, stage: Stage, seconds: number): Stage {
    const { tactics, traits } = this.pilot;
    const r = _rel.length();
    const off = angleBetween(_f, _rel);
    const height = self.state.position.y - tgt.state.position.y;
    if (stage === 'position') {
      const high = height >= tactics.heightAdv * 0.8 && r < 1800;
      const impatient = seconds > tactics.patience && height > 60;
      const gift = off < 20 * DEG && r < 500 && height > -50;
      // Coming at us head-on: meet him with the guns rather than climb slowly into the merge.
      const headOn = off < 35 * DEG && r < 1500 && isAttacking(tgt, self, 1500);
      return high || impatient || gift || headOn ? 'attack' : 'position';
    }
    if (stage === 'attack') {
      const passed = _rel.dot(_f) < 0 && r < 300;
      const below = height < -40 && off > 15 * DEG;
      const outTurned = off > 60 * DEG && r < 600;
      return passed || r < 90 || below || outTurned || seconds > 15 ? 'zoom' : 'attack';
    }
    const slow = self.state.airspeed < traits.stallSpeed * 1.5;
    if (seconds <= 7 && !(seconds > 2 && slow)) return 'zoom';
    // High-only: the zoom is over; attack again only if it left us above him.
    return TACTICS_FLAGS.boomZoomHighOnly && height > tactics.heightAdv * 0.6 ? 'attack' : 'position';
  }

  private climbAbove(self: AircraftEntity, tgt: AircraftEntity, world: WorldQuery, steer: SteerCommand): void {
    const { tactics, traits } = this.pilot;
    const p = self.state.position;
    const chased = _rel.length() < 900 && isAttacking(tgt, self, 900) && angleBetween(_f, _rel) > 90 * DEG;
    if (chased && p.y - world.groundHeightAt(p.x, p.z) > LOW_AGL + 200) {
      // He is on our tail and we can't out-turn him: dive away (the heavier machine
      // gains on him going down), then zoom once there is room.
      steer.dir.copy(p).sub(tgt.state.position).setY(0).normalize();
      steer.dir.add(new Vector3(0, -0.4, 0));
      return;
    }
    attackSetupPoint(tgt, world, tactics.heightAdv + 60, tactics.sunUse, steer.dir).sub(p);
    steer.dir.y = Math.min(steer.dir.y, Math.hypot(steer.dir.x, steer.dir.z) * 0.3);
    // Keep the speed up: a slow climber is a sitting duck at the merge.
    steer.speed = Math.max(traits.bestClimbSpeed * 1.3, traits.cruiseSpeed * 0.8);
  }

  private zoomAway(self: AircraftEntity, steer: SteerCommand): void {
    const v = self.state.velocity;
    const along = _tmp.set(v.x, 0, v.z);
    if (along.lengthSq() < 1) along.set(_f.x, 0, _f.z);
    along.normalize();
    const away = new Vector3(-_rel.x, 0, -_rel.z).normalize();
    steer.dir
      .copy(along)
      .addScaledVector(away, 0.3)
      .add(new Vector3(0, 0.9, 0));
  }

  /** Dive through on the lead: no range hold, no lag pursuit. */
  private diveThrough(self: AircraftEntity, tgt: AircraftEntity, steer: SteerCommand): void {
    if (_rel.length() < 800) {
      this.guns.aimAt(self, tgt, steer.dir);
      steer.aim = true;
    } else interceptSteer(self, tgt, steer.dir);
    levelOffAtDiveLimit(self, this.pilot.traits.maxSafeDiveSpeed, steer.dir);
  }
}
