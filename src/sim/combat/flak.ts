/** Fire from the ground: anti-aircraft bursts ("archie") and small arms at low-flying aircraft. */
import type { Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, DamageZone, Side } from '../../core/types';
import { gaussian } from '../rng';
import type { CombatContext, Combatant } from './context';
import type { Damage } from './damage';

interface PendingBurst {
  time: number;
  position: Vector3;
  firingSide: Side;
  lethalRadius: number;
}

export function createFlak(
  ctx: CombatContext,
  { damageAircraft }: Damage,
  { flakEnabled, groundFireEnabled }: { flakEnabled: boolean; groundFireEnabled: boolean },
) {
  const { bus, rng } = ctx;
  const pending: PendingBurst[] = [];

  function threatAssessment(ac: AircraftEntity, world: WorldQuery) {
    const p = ac.state.position;
    const enemyGround = world.sideOfFrontAt(p.x, p.z) !== ac.side;
    let nearFront = false;
    if (enemyGround) {
      for (const [dx, dz] of [
        [5000, 0],
        [-5000, 0],
        [0, 5000],
        [0, -5000],
      ]) {
        if (world.sideOfFrontAt(p.x + dx, p.z + dz) === ac.side) {
          nearFront = true;
          break;
        }
      }
    }
    let balloon = false;
    for (const bl of world.balloons) {
      if (bl.side === ac.side || bl.destroyed) continue;
      if (Math.hypot(bl.position.x - p.x, bl.position.z - p.z) < 3000) {
        balloon = true;
        break;
      }
    }
    let aaGuns = 0;
    for (const gt of world.groundTargets) {
      if (gt.type !== 'aa-gun' || gt.destroyed || gt.side === ac.side) continue;
      if (Math.hypot(gt.position.x - p.x, gt.position.z - p.z) < 4000) aaGuns++;
    }
    return { enemyGround, nearFront, balloon, aaGuns };
  }

  /** Let the ground shoot at an aircraft: a shell on its way when one is due, small arms when it is low. */
  function shootAt(c: Combatant, world: WorldQuery, dt: number) {
    const { ac } = c;
    if (ac.damage.destroyed || ac.outcome !== null || ac.state.onGround) return;
    const agl = ac.state.heightAboveGround;
    c.flakTimer -= dt;
    c.groundFireTimer -= dt;

    if (flakEnabled && c.flakTimer <= 0 && agl > 500) {
      const t = threatAssessment(ac, world);
      let interval = 0;
      let sigma = 75 + agl * 0.02;
      if (t.balloon) {
        interval = 2.5 + rng() * 2;
        sigma *= 0.75;
      } else if (t.aaGuns > 0) {
        interval = (3 + rng() * 2) / Math.min(2, t.aaGuns);
      } else if (t.nearFront) {
        interval = 4 + rng() * 3;
      } else if (t.enemyGround) {
        interval = 10 + rng() * 8;
      }
      if (interval === 0) {
        c.flakTimer = 3;
      } else {
        c.flakTimer = interval;
        const tf = 2 + ac.state.position.y / 700;
        const pos = ac.state.position.clone().addScaledVector(ac.state.velocity, tf);
        pos.x += gaussian(rng) * sigma;
        pos.y += gaussian(rng) * sigma * 1.3; // fuse timing error
        pos.z += gaussian(rng) * sigma;
        pending.push({ time: ctx.now + tf, position: pos, firingSide: ac.side === 'allied' ? 'central' : 'allied', lethalRadius: 30 });
      }
    }

    if (groundFireEnabled && c.groundFireTimer <= 0) {
      c.groundFireTimer = 1;
      if (agl < 250) {
        const p = ac.state.position;
        const hostile = world.sideOfFrontAt(p.x, p.z) !== ac.side;
        if (hostile && rng() < 0.05 * (1 - agl / 250)) {
          const zones: DamageZone[] = ['leftWing', 'rightWing', 'fuselage', 'engine', 'tail', 'pilot', 'fuelTank'];
          damageAircraft(ac, zones[Math.floor(rng() * zones.length)], 0.04, null, ctx.now);
        }
      }
    }
  }

  /** Burst the shells whose time has come. */
  function update(airframes: readonly Combatant[]) {
    for (let i = pending.length - 1; i >= 0; i--) {
      const f = pending[i];
      if (f.time > ctx.now) continue;
      pending.splice(i, 1);
      bus.emit({ type: 'flak-burst', position: f.position });
      for (const { ac } of airframes) {
        if (ac.side === f.firingSide) continue;
        const d = ac.state.position.distanceTo(f.position);
        if (d > f.lethalRadius) continue;
        const scale = (1 - d / f.lethalRadius) ** 2;
        const n = Math.floor(8 * scale + rng());
        const zones: DamageZone[] = [
          'leftWing',
          'rightWing',
          'leftWing',
          'rightWing',
          'fuselage',
          'fuselage',
          'tail',
          'engine',
          'fuelTank',
          'controls',
          'pilot',
        ];
        for (let k = 0; k < n; k++) damageAircraft(ac, zones[Math.floor(rng() * zones.length)], 0.03, null, ctx.now);
      }
    }
  }

  return { pending, shootAt, update };
}
