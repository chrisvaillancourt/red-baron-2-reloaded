/** Balloons and ground targets: whether a round strikes them, and what damage does to them. */
import type { Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import type { BalloonEntity, GroundTargetEntity } from '../../core/types';
import { BALLOON_RADIUS, GROUND_TARGET_BOXES, pointSegmentDistanceSq, segmentBox } from '../hitboxes';
import type { Bullet } from './bullets';
import type { CombatContext } from './context';

/** Broad-phase sphere radius per ground target type: hypot(hx, hz) + h (>= h). */
const GROUND_BOUND_R = Object.fromEntries(
  Object.entries(GROUND_TARGET_BOXES).map(([type, spec]) => [type, Math.hypot(spec.hx, spec.hz) + spec.h]),
) as Record<keyof typeof GROUND_TARGET_BOXES, number>;

export type Targets = ReturnType<typeof createTargets>;

export function createTargets(ctx: CombatContext) {
  const { bus, rng } = ctx;

  function hitBalloon(b: Bullet, world: WorldQuery): boolean {
    for (const bl of world.balloons) {
      if (bl.destroyed) continue;
      const c = bl.position;
      if (
        pointSegmentDistanceSq(c.x, c.y, c.z, b.prev.x, b.prev.y, b.prev.z, b.position.x, b.position.y, b.position.z) >
        BALLOON_RADIUS * BALLOON_RADIUS
      )
        continue;
      bus.emit({ type: 'bullet-hit', targetId: bl.id, shooterId: b.shooterId, position: b.position.clone(), zone: 'balloon', mountIndex: b.mountIndex });
      damageBalloon(bl, b.shooterId);
      return true;
    }
    return false;
  }

  function damageBalloon(bl: BalloonEntity, shooterId: number | null) {
    bl.health = Math.max(0, bl.health - 0.035);
    if (bl.health < 0.6) bl.observerBailed = true;
    // Incendiary/tracer rounds: small chance each hit touches off the hydrogen.
    if (bl.health <= 0 || rng() < 0.02) igniteBalloon(bl, shooterId);
  }

  function igniteBalloon(bl: BalloonEntity, killerId: number | null) {
    if (bl.burning) return;
    bl.burning = true;
    bl.destroyed = true;
    bl.observerBailed = true;
    bl.health = 0;
    bus.emit({ type: 'balloon-destroyed', balloonId: bl.id, killerId, position: bl.position.clone() });
    bus.emit({ type: 'explosion', position: bl.position.clone(), size: 3 });
  }

  /**
   * Highest broad-phase sphere top over live ground targets (-Infinity when none):
   * max of position.y + h/2 + GROUND_BOUND_R. A segment wholly above it is more than r
   * above every sphere center, so the broad phase fails; and since r >= h it is also
   * meters above every box top, so segmentBox would miss too, whatever the rounding.
   * Targets only die during the bullet loop, which can only lower the true top, so one
   * value per step stays conservative.
   */
  function groundTopY(world: WorldQuery): number {
    let top = -Infinity;
    for (const gt of world.groundTargets) {
      if (gt.destroyed) continue;
      const y = gt.position.y + GROUND_TARGET_BOXES[gt.type].h / 2 + GROUND_BOUND_R[gt.type];
      if (y > top) top = y;
    }
    return top;
  }

  function hitGround(b: Bullet, world: WorldQuery, groundTop: number): boolean {
    if (Math.min(b.prev.y, b.position.y) > groundTop) return false;
    for (const gt of world.groundTargets) {
      if (gt.destroyed) continue;
      const spec = GROUND_TARGET_BOXES[gt.type];
      const p = gt.position;
      const r = GROUND_BOUND_R[gt.type];
      if (
        pointSegmentDistanceSq(p.x, p.y + spec.h / 2, p.z, b.prev.x, b.prev.y, b.prev.z, b.position.x, b.position.y, b.position.z) >
        r * r
      )
        continue;
      // Into the target's local frame (rotate by -heading about Y).
      const c = Math.cos(gt.heading);
      const s = Math.sin(gt.heading);
      const lx = (x: number, z: number) => x * c + z * s;
      const lz = (x: number, z: number) => -x * s + z * c;
      const ax = b.prev.x - p.x, az = b.prev.z - p.z, bx = b.position.x - p.x, bz = b.position.z - p.z;
      const t = segmentBox(lx(ax, az), b.prev.y - p.y, lz(ax, az), lx(bx, bz), b.position.y - p.y, lz(bx, bz), {
        min: [-spec.hx, 0, -spec.hz],
        max: [spec.hx, spec.h, spec.hz],
      });
      if (t < 0) continue;
      bus.emit({ type: 'bullet-hit', targetId: gt.id, shooterId: b.shooterId, position: b.position.clone(), zone: 'ground', mountIndex: b.mountIndex });
      damageGround(gt, spec.damagePerHit, b.shooterId);
      return true;
    }
    return false;
  }

  function damageGround(gt: GroundTargetEntity, amount: number, killerId: number | null) {
    gt.health = Math.max(0, gt.health - amount);
    if (gt.health <= 0 && !gt.destroyed) {
      gt.destroyed = true;
      bus.emit({ type: 'ground-destroyed', targetId: gt.id, killerId, position: gt.position.clone() });
      bus.emit({ type: 'explosion', position: gt.position.clone(), size: GROUND_TARGET_BOXES[gt.type].blast });
    }
  }

  /** Distance from a point to a ground target's box (its nearest face; 0 inside). */
  function distanceToTarget(gt: GroundTargetEntity, p: Vector3): number {
    const spec = GROUND_TARGET_BOXES[gt.type];
    const c = Math.cos(gt.heading);
    const s = Math.sin(gt.heading);
    const dx = p.x - gt.position.x;
    const dz = p.z - gt.position.z;
    const lx = dx * c + dz * s;
    const lz = -dx * s + dz * c;
    const ly = p.y - gt.position.y;
    const ex = Math.max(0, Math.abs(lx) - spec.hx);
    const ez = Math.max(0, Math.abs(lz) - spec.hz);
    const ey = ly < 0 ? -ly : Math.max(0, ly - spec.h);
    return Math.hypot(ex, ey, ez);
  }

  return { hitBalloon, igniteBalloon, groundTopY, hitGround, damageGround, distanceToTarget };
}
