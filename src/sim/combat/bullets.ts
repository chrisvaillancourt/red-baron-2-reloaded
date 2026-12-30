/** Rounds in flight: ballistics, and what they hit. */
import { Quaternion, Vector3 } from 'three';
import type { BulletView, WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, GunMount, GunType, Side } from '../../core/types';
import { GUNS } from '../../data/aircraft';
import { G } from '../atmosphere';
import { SIM_FLAGS } from '../flags';
import { getSimInternal } from '../flightModel';
import { getHitModel, pointSegmentDistanceSq, priorityZone, traceRound, type AircraftHitModel, type ZoneBox } from '../hitboxes';
import { gaussian } from '../rng';
import type { CombatContext } from './context';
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

/** Bullet drag, 1/m: deceleration = k |v| v. The AI lead solution (src/ai/gunnery.ts) uses it. */
export const BULLET_DRAG_K = 0.0007;
const DRAG_K = BULLET_DRAG_K;
const BULLET_LIFE = 3.5;

/** Where a gun's muzzle is in the world. */
export function mountWorldPosition(ac: AircraftEntity, m: GunMount, out: Vector3): Vector3 {
  return out.set(m.position[0], m.position[1], m.position[2]).applyQuaternion(ac.state.orientation).add(ac.state.position);
}

export type Bullets = ReturnType<typeof createBullets>;

export function createBullets(ctx: CombatContext, damage: Damage, targets: Targets) {
  const { bus, rng, mem } = ctx;
  const bullets: Bullet[] = [];
  const pool: Bullet[] = [];

  const roundDir = new Vector3();
  function spawnBullet(ac: AircraftEntity, mountIndex: number, dirWorld: Vector3, dispersion: number) {
    const m = ac.spec.guns[mountIndex];
    const gun = GUNS[m.type];
    const b = pool.pop() ?? ({ position: new Vector3(), velocity: new Vector3(), prev: new Vector3() } as Bullet);
    mountWorldPosition(ac, m, b.position);
    b.prev.copy(b.position);
    // Dispersion: random small perpendicular offset.
    roundDir.set(gaussian(rng), gaussian(rng), gaussian(rng)).multiplyScalar(dispersion).add(dirWorld).normalize();
    b.velocity.copy(ac.state.velocity).addScaledVector(roundDir, gun.muzzleVelocity);
    const mm = mem(ac);
    mm.roundCount[mountIndex]++;
    b.tracer = mm.roundCount[mountIndex] % 4 === 0;
    b.side = ac.side;
    b.age = 0;
    b.shooterId = ac.id;
    b.gun = m.type;
    b.mountIndex = mountIndex;
    bullets.push(b);
    bus.emit({ type: 'gun-fired', shooterId: ac.id, gun: m.type, position: b.position.clone(), mountIndex });
  }

  /** Is the crew member of a station's gunner box at that station now (not moved to his other gun)? */
  function atStation(ac: AircraftEntity, zb: ZoneBox): boolean {
    const g = mem(ac).gunners.find((x) => x.crewIndex === zb.crewIndex);
    return !g || g.stations[g.active]?.station.id === zb.station;
  }

  // Per-step table of aircraft a round can hit, in world.aircraft order, with their hit
  // models: valid for one combat.update, because only stepFlight sets `impacted`. Built on
  // the step's first hit test, so getSimInternal never creates internals in a step where
  // no round reached the aircraft test (as with the per-bullet loop it replaces).
  const liveAc: AircraftEntity[] = [];
  const liveHm: AircraftHitModel[] = [];
  let liveCount = -1;

  function buildLiveTable(world: WorldQuery) {
    liveCount = 0;
    for (const ac of world.aircraft) {
      if (getSimInternal(ac).impacted) continue;
      liveAc[liveCount] = ac;
      liveHm[liveCount++] = getHitModel(ac.spec);
    }
    // Drop references to aircraft no longer in the world.
    liveAc.length = liveHm.length = liveCount;
  }

  const toBody = new Quaternion();
  const from = new Vector3();
  const to = new Vector3();
  function hitAircraft(b: Bullet, world: WorldQuery, dt: number): boolean {
    if (liveCount < 0) buildLiveTable(world);
    for (let n = 0; n < liveCount; n++) {
      const ac = liveAc[n];
      if (ac.id === b.shooterId) continue;
      const hm = liveHm[n];
      const p = ac.state.position;
      const v = ac.state.velocity;
      // Relative segment: bullet vs target's previous and current position.
      const ax = b.prev.x - (p.x - v.x * dt);
      const ay = b.prev.y - (p.y - v.y * dt);
      const az = b.prev.z - (p.z - v.z * dt);
      const bx = b.position.x - p.x;
      const by = b.position.y - p.y;
      const bz = b.position.z - p.z;
      if (pointSegmentDistanceSq(0, 0, 0, ax, ay, az, bx, by, bz) > hm.radius * hm.radius) continue;
      toBody.copy(ac.state.orientation).invert();
      from.set(ax, ay, az).applyQuaternion(toBody);
      to.set(bx, by, bz).applyQuaternion(toBody);
      // The engine block stops a round. Nacelles: the first engine along the path stops it (a
      // beam shot spares the far one). Single-engined types keep the zone-list cut unless
      // SIM_FLAGS.damagePath (docs/sim.md "Hit boxes").
      const pathOrder = !!hm.multiEngine || SIM_FLAGS.damagePath;
      const tr = traceRound(hm, from, to, (zb) => !zb.station || atStation(ac, zb), pathOrder);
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
  function updateBullets(world: WorldQuery, dt: number) {
    liveCount = -1;
    const groundTop = targets.groundTopY(world);
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.prev.copy(b.position);
      const sp = b.velocity.length();
      b.velocity.multiplyScalar(Math.max(0, 1 - DRAG_K * sp * dt));
      b.velocity.y -= G * dt;
      b.position.addScaledVector(b.velocity, dt);
      b.age += dt;
      let dead = b.age > BULLET_LIFE;
      if (!dead) dead = hitAircraft(b, world, dt) || targets.hitBalloon(b, world) || targets.hitGround(b, world, groundTop);
      if (!dead && b.position.y < world.groundHeightAt(b.position.x, b.position.z)) {
        dead = true;
        if (impactCounter++ % 2 === 0) bus.emit({ type: 'bullet-impact-ground', position: b.position.clone() });
      }
      if (dead) {
        bullets[i] = bullets[bullets.length - 1];
        bullets.pop();
        pool.push(b);
      }
    }
  }

  return { bullets, spawnBullet, updateBullets };
}
