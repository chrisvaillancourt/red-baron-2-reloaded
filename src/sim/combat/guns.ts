/** Guns: rate of fire, ammunition, heat and jams, and the pilot's fixed guns. */
import { Vector3 } from 'three';
import type { AircraftEntity, GunState } from '../../core/types';
import { crewStations } from '../../data/crew';
import type { Bullets } from './bullets';
import { inFight, type CombatContext, type Combatant } from './context';

/** Dispersion of a gun laid true, rad. */
export const GUN_DISPERSION = 0.0025;

export type Guns = ReturnType<typeof createGuns>;

export function createGuns(ctx: CombatContext, bullets: Bullets) {
  const { bus, rng } = ctx;

  /** Hold the trigger of a gun for one step, pointing it along `dir` (world, unit). */
  function fire(c: Combatant, index: number, dir: Vector3, dispersion: number) {
    const { ac } = c;
    const g = ac.guns[index];
    const { gun, interval } = c.profile.guns[index];
    const realism = ctx.realism();
    if (g.jammed || g.reloading > 0 || ac.damage.zones.guns >= 1) return;
    if (g.roundsLeft <= 0) {
      if (g.sparesLeft > 0 && gun.drumChangeTime > 0) {
        g.reloading = gun.drumChangeTime;
        g.sparesLeft--;
        bus.emit({ type: 'drum-change', aircraftId: ac.id, mountIndex: index });
      } else if (!c.outOfAmmoReported[index]) {
        c.outOfAmmoReported[index] = true;
        bus.emit({ type: 'out-of-ammo', aircraftId: ac.id, mountIndex: index });
      }
      return;
    }
    if (g.cooldown > 0) return;
    g.cooldown += interval;
    if (realism.limitedAmmo) g.roundsLeft--;
    g.heat = Math.min(1, g.heat + 0.02);
    bullets.spawn(c, index, dir, dispersion);
    if (realism.gunJams) {
      const p = gun.jamChancePerRound * (1 + 8 * g.heat * g.heat) * (1 + 3 * ac.damage.zones.guns);
      if (rng() < p) {
        g.jammed = true;
        g.jamClearProgress = 0;
        bus.emit({ type: 'gun-jammed', aircraftId: ac.id, mountIndex: index });
      }
    }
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

  const aim = new Vector3();
  /** One step of every gun aboard: cooling, drum changes, jams, and the pilot's trigger. */
  function update(c: Combatant, dt: number) {
    const { ac } = c;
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

    // Pilot's fixed guns.
    if (!ac.controls.fireGuns || !inFight(ac)) return;
    const { guns } = c.profile;
    for (let i = 0; i < guns.length; i++) {
      const { line, mount } = guns[i];
      if (!line) continue;
      // Synchronised guns are driven by the engine's interrupter gear.
      if (mount.mount === 'fixed-synchronized' && ac.state.engineRpm < 200) continue;
      fire(c, i, aim.copy(line).applyQuaternion(ac.state.orientation), GUN_DISPERSION);
    }
  }

  return { fire, update };
}
