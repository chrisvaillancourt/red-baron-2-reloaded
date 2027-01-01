/** Aircraft that fly into each other, or into a balloon. */
import { Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import { BALLOON_RADIUS } from '../hitboxes';
import type { CombatContext, Combatant } from './context';
import type { Damage } from './damage';
import type { Targets } from './targets';

export function createCollisions(
  ctx: CombatContext,
  { damageAircraft, destroy, isProtected, structuralFailure }: Damage,
  { igniteBalloon }: Targets,
) {
  const { bus, rng } = ctx;
  const collidedAt = new Map<number, number>();
  const apart = new Vector3();

  function update(airframes: readonly Combatant[], world: WorldQuery) {
    if (!ctx.realism().midairCollisions) return;
    for (let i = 0; i < airframes.length; i++) {
      const { ac: a, profile } = airframes[i];
      const ra = profile.hit.collisionRadius;
      for (let j = i + 1; j < airframes.length; j++) {
        const { ac: b } = airframes[j];
        const r = ra + airframes[j].profile.hit.collisionRadius;
        if (a.state.position.distanceToSquared(b.state.position) > r * r) continue;
        // Two wrecks tumbling down together don't collide again; any pair reports at most once a second.
        if (a.damage.destroyed && b.damage.destroyed) continue;
        const pairKey = a.id < b.id ? a.id * 100_000 + b.id : b.id * 100_000 + a.id;
        if (ctx.now - (collidedAt.get(pairKey) ?? -Infinity) < 1) continue;
        collidedAt.set(pairKey, ctx.now);
        const relSpeed = a.state.velocity.distanceTo(b.state.velocity);
        const pos = a.state.position.clone().lerp(b.state.position, 0.5);
        bus.emit({ type: 'collision', aId: a.id, bId: b.id, position: pos });
        for (const [c, other] of [
          [airframes[i], b],
          [airframes[j], a],
        ] as const) {
          const x = c.ac;
          if (isProtected(x)) continue;
          if (relSpeed > 12) {
            if (!x.damage.destroyed) destroy(c, 'collided', null);
            structuralFailure(x, rng() < 0.5 ? 'leftWing' : 'rightWing');
          } else {
            damageAircraft(x, rng() < 0.5 ? 'leftWing' : 'rightWing', 0.35, null, ctx.now);
            // Nudge apart so a slow scrape doesn't repeat every frame.
            apart.copy(x.state.position).sub(other.state.position).normalize();
            x.state.velocity.addScaledVector(apart, 2);
          }
        }
      }
      // Flying into a balloon envelope.
      for (const bl of world.balloons) {
        const rr = BALLOON_RADIUS + ra * 0.6;
        if (a.state.position.distanceToSquared(bl.position) > rr * rr) continue;
        if (!isProtected(a) && !a.damage.destroyed) {
          bus.emit({ type: 'collision', aId: a.id, bId: bl.id, position: bl.position.clone() });
          destroy(airframes[i], 'collided', null);
          structuralFailure(a, 'leftWing');
        }
        if (!bl.burning) igniteBalloon(bl, null);
      }
    }
  }

  return { update };
}
