/** Guns: rate of fire, ammunition, heat and jams, and the pilot's fixed guns. */
import { Vector3 } from 'three';
import type { AircraftEntity, GunMount, GunState } from '../../core/types';
import { GUNS } from '../../data/aircraft';
import { crewStations } from '../../data/crew';
import { G } from '../atmosphere';
import type { Bullets } from './bullets';
import { inFight, type CombatContext } from './context';

const CONVERGENCE = 150;

export type Guns = ReturnType<typeof createGuns>;

export function createGuns(ctx: CombatContext, { spawnBullet }: Bullets) {
  const { bus, rng, mem } = ctx;

  function fixedGunDirection(ac: AircraftEntity, m: GunMount, out: Vector3): Vector3 {
    // Converge on the sight line (eye ~0.8 m above CG) at CONVERGENCE metres, with drop allowance.
    const drop = 0.5 * G * (CONVERGENCE / GUNS[m.type].muzzleVelocity) ** 2;
    return out
      .set(-m.position[0], 0.8 + drop - m.position[1], -CONVERGENCE - m.position[2])
      .normalize()
      .applyQuaternion(ac.state.orientation);
  }

  function tryFire(ac: AircraftEntity, index: number, dir: Vector3, dispersion: number, rpm: number): boolean {
    const g = ac.guns[index];
    const m = ac.spec.guns[index];
    const realism = ctx.realism();
    if (g.jammed || g.reloading > 0 || ac.damage.zones.guns >= 1) return false;
    if (g.roundsLeft <= 0) {
      if (g.sparesLeft > 0 && GUNS[m.type].drumChangeTime > 0) {
        g.reloading = GUNS[m.type].drumChangeTime;
        g.sparesLeft--;
        bus.emit({ type: 'drum-change', aircraftId: ac.id, mountIndex: index });
      } else if (!mem(ac).outOfAmmoReported[index]) {
        mem(ac).outOfAmmoReported[index] = true;
        bus.emit({ type: 'out-of-ammo', aircraftId: ac.id, mountIndex: index });
      }
      return false;
    }
    if (g.cooldown > 0) return false;
    g.cooldown += 60 / rpm;
    if (realism.limitedAmmo) g.roundsLeft--;
    g.heat = Math.min(1, g.heat + 0.02);
    spawnBullet(ac, index, dir, dispersion);
    if (realism.gunJams) {
      const p = GUNS[m.type].jamChancePerRound * (1 + 8 * g.heat * g.heat) * (1 + 3 * ac.damage.zones.guns);
      if (rng() < p) {
        g.jammed = true;
        g.jamClearProgress = 0;
        bus.emit({ type: 'gun-jammed', aircraftId: ac.id, mountIndex: index });
      }
    }
    return true;
  }

  /** One blow of the hammer at a jammed gun (~5 clear it). */
  function hammer(ac: AircraftEntity, g: GunState | undefined) {
    if (!g?.jammed) return;
    g.jamClearProgress += 0.16 + rng() * 0.12;
    if (g.jamClearProgress >= 1) {
      g.jammed = false;
      g.jamClearProgress = 0;
      bus.emit({ type: 'gun-cleared', aircraftId: ac.id, mountIndex: g.mountIndex });
    }
  }

  const gunLine = new Vector3();
  /** One step of every gun aboard: cooling, drum changes, jams, and the pilot's trigger. */
  function updateGuns(ac: AircraftEntity, dt: number) {
    for (const g of ac.guns) {
      g.cooldown = Math.max(-0.05, g.cooldown - dt);
      g.heat = Math.max(0, g.heat - dt * 0.08);
      if (g.reloading > 0) {
        g.reloading -= dt;
        if (g.reloading <= 0) {
          g.reloading = 0;
          g.roundsLeft = ac.spec.guns[g.mountIndex].rounds;
        }
      }
    }
    if (ac.controls.clearJam) {
      for (const g of ac.guns) hammer(ac, g);
      ac.controls.clearJam = false; // edge-triggered: one press per input edge
    }
    // The player at a gunner's station hammers his own guns (edge-triggered, consumed like the pilot's).
    const sIn = ac.stationInputs;
    if (sIn?.clearJam) {
      const st = crewStations(ac.spec).find((x) => x.id === sIn.station);
      for (const gi of st?.guns ?? []) hammer(ac, ac.guns[gi]);
      sIn.clearJam = false;
    }
    if (!inFight(ac)) return;

    // Pilot's fixed guns.
    if (ac.controls.fireGuns) {
      for (let i = 0; i < ac.spec.guns.length; i++) {
        const mount = ac.spec.guns[i];
        if (mount.mount === 'flexible') continue;
        // Synchronised guns are driven by the engine's interrupter gear.
        if (mount.mount === 'fixed-synchronized' && ac.state.engineRpm < 200) continue;
        const spec = GUNS[mount.type];
        const rpm = mount.mount === 'fixed-synchronized' ? spec.rpmSynchronized : spec.rpmFree;
        fixedGunDirection(ac, mount, gunLine);
        let guard = 0;
        while (guard++ < 4 && tryFire(ac, i, gunLine, 0.0025, rpm)) {
          if (ac.guns[i].cooldown > 0) break;
        }
      }
    }
  }

  return { tryFire, updateGuns };
}
