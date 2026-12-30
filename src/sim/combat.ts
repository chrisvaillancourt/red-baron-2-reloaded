/**
 * Combat system: guns, ballistics, hit detection, damage model, fire, kill
 * credit, mid-air collisions, anti-aircraft fire ("archie") and ground fire.
 * The parts are in src/sim/combat/; this file wires them and orders the step.
 *
 * Emits the GameEvents defined in src/core/types.ts on the flight session bus.
 */
import type { Vector3 } from 'three';
import type { CombatSystem, EventBus, WorldQuery } from '../core/interfaces';
import type { AircraftEntity, DamageZone, RealismSettings } from '../core/types';
import { createBombing } from './combat/bombing';
import { createBullets } from './combat/bullets';
import { createCollisions } from './combat/collisions';
import { createCombatContext } from './combat/context';
import { createDamage } from './combat/damage';
import { createFlak } from './combat/flak';
import { createGunners } from './combat/gunners';
import { createGuns } from './combat/guns';
import { createTargets } from './combat/targets';
import { createRng, type Rng } from './rng';

export { BULLET_DRAG_K } from './combat/bullets';
export { aimFlexibleGun, getGunnerTarget, getStationAim, setGunnerTarget } from './combat/gunners';

export interface CombatOptions {
  rng?: Rng;
  /** Anti-aircraft fire near the front and around balloons/AA guns (default true). */
  flak?: boolean;
  /** Small-arms fire from the trenches at low-flying aircraft (default true). */
  groundFire?: boolean;
}

export interface SimCombatSystem extends CombatSystem {
  /**
   * Apply damage directly (tests, scripted events). `index` picks the crew member for
   * `'gunner'` on types with explicit stations (`crewWounds`), and the engine for `'engine'` on
   * multi-engine types (`engines`); absent, the first fit gunner or a random engine.
   */
  damageAircraft(ac: AircraftEntity, zone: DamageZone, amount: number, attackerId: number | null, time: number, index?: number): void;
  /** Pending flak bursts (for debugging/overlays). */
  readonly pendingFlak: readonly { time: number; position: Vector3 }[];
}

export function createCombatSystem(bus: EventBus, getRealism: () => RealismSettings, opts: CombatOptions = {}): SimCombatSystem {
  const ctx = createCombatContext(bus, getRealism, opts.rng ?? createRng(0xc0ffee));
  const damage = createDamage(ctx);
  const targets = createTargets(ctx);
  const bullets = createBullets(ctx, damage, targets);
  const guns = createGuns(ctx, bullets);
  const gunners = createGunners(ctx, guns);
  const bombing = createBombing(ctx, targets);
  const collisions = createCollisions(ctx, damage, targets);
  const flak = createFlak(ctx, damage, { flakEnabled: opts.flak ?? true, groundFireEnabled: opts.groundFire ?? true });

  return {
    bullets: bullets.bullets,
    bombs: bombing.bombs,
    pendingFlak: flak.pending,
    damageAircraft: damage.damageAircraft,
    update(world: WorldQuery, dt: number) {
      ctx.now = world.time;
      for (const ac of world.aircraft) {
        ctx.mem(ac); // sets up an aircraft seen for the first time
        guns.updateGuns(ac, dt);
        gunners.updateGunners(ac, world, dt);
        bombing.updateBombRelease(ac);
      }
      bullets.updateBullets(world, dt);
      bombing.updateBombs(world, dt);
      collisions.updateCollisions(world);
      for (const ac of world.aircraft) {
        damage.updateStatus(ac, dt);
        flak.updateFlak(ac, world, dt);
      }
      flak.updatePendingFlak(world);
    },
  };
}
