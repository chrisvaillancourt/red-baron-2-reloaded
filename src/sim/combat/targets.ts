/** Balloons and ground targets: what strikes them, and what damage does to them. */
import type { Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import type { BalloonEntity, GroundTargetEntity, GroundTargetType } from '../../core/types';
import { blastDamage } from '../bombs';
import { BALLOON_RADIUS, GROUND_TARGET_BOXES, pointSegmentDistanceSq, segmentBox, type Box } from '../hitboxes';
import type { Bullet } from './bullets';
import type { CombatContext } from './context';

/** Per ground target type: its box about `position`, and the broad-phase sphere around it, centred `midY` up. */
const SHAPES = Object.fromEntries(
  Object.entries(GROUND_TARGET_BOXES).map(([type, { hx, h, hz }]) => [
    type,
    { box: { min: [-hx, 0, -hz], max: [hx, h, hz] }, midY: h / 2, radius: Math.hypot(hx, hz) + h },
  ]),
) as Record<GroundTargetType, { box: Box; midY: number; radius: number }>;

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
      bus.emit({
        type: 'bullet-hit',
        targetId: bl.id,
        shooterId: b.shooterId,
        position: b.position.clone(),
        zone: 'balloon',
        mountIndex: b.mountIndex,
      });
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
   * max of position.y + midY + radius. A segment wholly above it is more than the radius
   * above every sphere center, so the broad phase fails; and since the radius is >= h it is also
   * meters above every box top, so segmentBox would miss too, whatever the rounding.
   * Targets only die during the bullet loop, which can only lower the true top, so one
   * value per step stays conservative.
   */
  function groundTopY(world: WorldQuery): number {
    let top = -Infinity;
    for (const gt of world.groundTargets) {
      if (gt.destroyed) continue;
      const { midY, radius } = SHAPES[gt.type];
      const y = gt.position.y + midY + radius;
      if (y > top) top = y;
    }
    return top;
  }

  function hitGround(b: Bullet, world: WorldQuery, groundTop: number): boolean {
    if (Math.min(b.prev.y, b.position.y) > groundTop) return false;
    const { x, z } = b.position;
    const travel = b.position.distanceTo(b.prev);
    for (const gt of world.groundTargets) {
      if (gt.destroyed) continue;
      const { box, midY, radius } = SHAPES[gt.type];
      const p = gt.position;
      // Most are too far off across the ground for the round to have come near, whatever the
      // heights (with a centimetre for rounding).
      const dx = x - p.x;
      const dz = z - p.z;
      const reach = radius + travel + 0.01;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (
        pointSegmentDistanceSq(p.x, p.y + midY, p.z, b.prev.x, b.prev.y, b.prev.z, b.position.x, b.position.y, b.position.z) >
        radius * radius
      )
        continue;
      // Into the target's local frame (rotate by -heading about Y).
      const c = Math.cos(gt.heading);
      const s = Math.sin(gt.heading);
      const ax = b.prev.x - p.x,
        az = b.prev.z - p.z;
      const t = segmentBox(ax * c + az * s, b.prev.y - p.y, -ax * s + az * c, dx * c + dz * s, b.position.y - p.y, -dx * s + dz * c, box);
      if (t < 0) continue;
      bus.emit({
        type: 'bullet-hit',
        targetId: gt.id,
        shooterId: b.shooterId,
        position: b.position.clone(),
        zone: 'ground',
        mountIndex: b.mountIndex,
      });
      damageGround(gt, GROUND_TARGET_BOXES[gt.type].damagePerHit, b.shooterId);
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

  /** A charge goes off at a point: damage every ground target in reach (docs/sim.md "Bombs") and return them. */
  function blast(at: Vector3, explosiveKg: number, killerId: number, world: WorldQuery): GroundTargetEntity[] {
    const reached: GroundTargetEntity[] = [];
    for (const gt of world.groundTargets) {
      if (gt.destroyed) continue;
      const amount = blastDamage(gt.type, distanceToTarget(gt, at), explosiveKg);
      if (amount <= 0) continue;
      reached.push(gt);
      damageGround(gt, amount, killerId);
    }
    return reached;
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

  return { hitBalloon, igniteBalloon, groundTopY, hitGround, blast };
}
