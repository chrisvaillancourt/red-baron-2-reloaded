/** Rounds in flight: ballistics, and what they hit. */
import { Quaternion, Vector3 } from 'three';
import type { BulletView, WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, GunMount, GunType, Side } from '../../core/types';
import { G } from '../atmosphere';
import { SIM_FLAGS } from '../flags';
import { pointSegmentDistanceSq, priorityZone, traceRound, type ZoneBox } from '../hitboxes';
import { gaussian } from '../rng';
import type { CombatContext, Combatant } from './context';
import { ZONE_DAMAGE, type Damage } from './damage';
import type { Targets } from './targets';

export interface Bullet extends BulletView {
  position: Vector3;
  velocity: Vector3;
  prev: Vector3;
  tracer: boolean;
  side: Side;
  age: number;
  shooterId: number;
  gun: GunType;
  mountIndex: number;
}

/** An aircraft as the rounds of one step see it. */
interface Sweep {
  c: Combatant;
  /** Its position now, and one step ago. */
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  /** Bounding sphere radius, squared. */
  radiusSq: number;
  /**
   * Its radius and travel this step, m, with a centimetre for rounding. A round that ends the
   * step further off than this and its own travel never entered the bounding sphere.
   */
  reach: number;
}

/** Bullet drag, 1/m: deceleration = k |v| v. The AI lead solution (src/ai/gunnery.ts) uses it. */
export const BULLET_DRAG_K = 0.0007;
const BULLET_LIFE = 3.5;

/** Where a gun's muzzle is in the world. */
export function mountWorldPosition(ac: AircraftEntity, m: GunMount, out: Vector3): Vector3 {
  return out.set(m.position[0], m.position[1], m.position[2]).applyQuaternion(ac.state.orientation).add(ac.state.position);
}

export type Bullets = ReturnType<typeof createBullets>;

export function createBullets(ctx: CombatContext, damage: Damage, targets: Targets) {
  const { bus, rng } = ctx;
  const inFlight: Bullet[] = [];
  const pool: Bullet[] = [];

  const roundDir = new Vector3();
  /** Fire a round from a gun along `dirWorld` (unit), scattered by `dispersion` (rad). */
  function spawn(c: Combatant, mountIndex: number, dirWorld: Vector3, dispersion: number) {
    const { ac } = c;
    const { mount, gun } = c.profile.guns[mountIndex];
    const b = pool.pop() ?? ({ position: new Vector3(), velocity: new Vector3(), prev: new Vector3() } as Bullet);
    mountWorldPosition(ac, mount, b.position);
    b.prev.copy(b.position);
    // Dispersion: random small perpendicular offset.
    roundDir.set(gaussian(rng), gaussian(rng), gaussian(rng)).multiplyScalar(dispersion).add(dirWorld).normalize();
    b.velocity.copy(ac.state.velocity).addScaledVector(roundDir, gun.muzzleVelocity);
    b.tracer = ++c.roundCount[mountIndex] % 4 === 0;
    b.side = ac.side;
    b.age = 0;
    b.shooterId = ac.id;
    b.gun = mount.type;
    b.mountIndex = mountIndex;
    inFlight.push(b);
    bus.emit({ type: 'gun-fired', shooterId: ac.id, gun: mount.type, position: b.position.clone(), mountIndex });
  }

  /** Is the crew member of a station's gunner box at that station now (not moved to his other gun)? */
  function atStation(c: Combatant, zb: ZoneBox): boolean {
    const g = c.gunners.find((x) => x.post.crewIndex === zb.crewIndex);
    return !g || g.post.stations[g.active]?.station.id === zb.station;
  }

  // This step's airframes as the rounds see them, in the same order. Only the rounds move while it
  // is in use. Whether an aircraft still lives is not in it, because a round may kill.
  const sweeps: Sweep[] = [];

  function buildSweeps(airframes: readonly Combatant[], dt: number) {
    sweeps.length = Math.min(sweeps.length, airframes.length);
    airframes.forEach((c, i) => {
      const { position: p, velocity: v } = c.ac.state;
      const { radius } = c.profile.hit;
      const s = (sweeps[i] ??= { c, x: 0, y: 0, z: 0, prevX: 0, prevY: 0, prevZ: 0, radiusSq: 0, reach: 0 });
      s.c = c;
      s.x = p.x;
      s.y = p.y;
      s.z = p.z;
      s.prevX = p.x - v.x * dt;
      s.prevY = p.y - v.y * dt;
      s.prevZ = p.z - v.z * dt;
      s.radiusSq = radius * radius;
      s.reach = radius + v.length() * dt + 0.01;
    });
  }

  const toBody = new Quaternion();
  const from = new Vector3();
  const to = new Vector3();
  function hitAircraft(b: Bullet): boolean {
    const { prev, position } = b;
    const { x, y, z } = position;
    const travel = position.distanceTo(prev);
    for (const s of sweeps) {
      // Relative segment a -> b: the round against the target's previous and current position.
      const bx = x - s.x;
      const by = y - s.y;
      const bz = z - s.z;
      const reach = s.reach + travel;
      if (bx * bx + by * by + bz * bz > reach * reach) continue;
      const { c } = s;
      const { ac } = c;
      if (ac.id === b.shooterId) continue;
      const ax = prev.x - s.prevX;
      const ay = prev.y - s.prevY;
      const az = prev.z - s.prevZ;
      if (pointSegmentDistanceSq(0, 0, 0, ax, ay, az, bx, by, bz) > s.radiusSq) continue;
      const hm = c.profile.hit;
      toBody.copy(ac.state.orientation).invert();
      from.set(ax, ay, az).applyQuaternion(toBody);
      to.set(bx, by, bz).applyQuaternion(toBody);
      // The engine block stops a round. Nacelles: the first engine along the path stops it (a
      // beam shot spares the far one). Single-engined types keep the zone-list cut unless
      // SIM_FLAGS.damagePath (docs/sim.md "Hit boxes").
      const pathOrder = !!hm.multiEngine || SIM_FLAGS.damagePath;
      const tr = traceRound(hm, from, to, (zb) => !zb.station || atStation(c, zb), pathOrder);
      if (!tr) continue;
      const hitPos = b.prev.clone().lerp(b.position, Math.min(1, tr.entry));
      const shooter = b.shooterId;
      // The event names a zone the round crossed; under the flag, one it damaged (not the
      // cockpit behind the engine that stopped it).
      const shown = priorityZone(SIM_FLAGS.damagePath ? tr.damaged : tr.crossed);
      bus.emit({ type: 'bullet-hit', targetId: ac.id, shooterId: shooter, position: hitPos, zone: shown, mountIndex: b.mountIndex });
      for (const h of tr.damaged) damage.damageAircraft(ac, h.zone, ZONE_DAMAGE[h.zone], shooter, ctx.now, h.index);
      return true;
    }
    return false;
  }

  let impactCounter = 0;
  /**
   * Fly every round one step and strike what it meets: an aircraft (of several on its path, the
   * first in `airframes`, not the nearest), a balloon or the ground.
   */
  function update(airframes: readonly Combatant[], world: WorldQuery, dt: number) {
    if (inFlight.length === 0) return;
    buildSweeps(airframes, dt);
    const groundTop = targets.groundTopY(world);
    for (let i = inFlight.length - 1; i >= 0; i--) {
      const b = inFlight[i];
      b.prev.copy(b.position);
      const sp = b.velocity.length();
      b.velocity.multiplyScalar(Math.max(0, 1 - BULLET_DRAG_K * sp * dt));
      b.velocity.y -= G * dt;
      b.position.addScaledVector(b.velocity, dt);
      b.age += dt;
      let dead = b.age > BULLET_LIFE;
      if (!dead) dead = hitAircraft(b) || targets.hitBalloon(b, world) || targets.hitGround(b, world, groundTop);
      if (!dead && b.position.y < world.groundHeightAt(b.position.x, b.position.z)) {
        dead = true;
        if (impactCounter++ % 2 === 0) bus.emit({ type: 'bullet-impact-ground', position: b.position.clone() });
      }
      if (dead) {
        inFlight[i] = inFlight[inFlight.length - 1];
        inFlight.pop();
        pool.push(b);
      }
    }
  }

  return { inFlight, spawn, update };
}
