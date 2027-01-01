/** Damage to aircraft: zones, wounds, fire, structural failure, and who gets the credit for a kill. */
import type { AircraftEntity, AircraftOutcome, DamageZone } from '../../core/types';
import { getSimInternal, type FailedPart } from '../flightModel';
import type { CombatContext, Combatant } from './context';

const RECENT_HIT_S = 30;

/** Damage of one round to a zone it passes through. */
export const ZONE_DAMAGE: Record<DamageZone, number> = {
  engine: 0.1,
  fuelTank: 0.09,
  pilot: 0.22,
  gunner: 0.34,
  leftWing: 0.035,
  rightWing: 0.035,
  tail: 0.06,
  fuselage: 0.025,
  controls: 0.08,
  guns: 0.08,
};

export type Damage = ReturnType<typeof createDamage>;

export function createDamage(ctx: CombatContext) {
  const { bus, rng } = ctx;

  const isProtected = (ac: AircraftEntity) => ctx.realism().invulnerable && ac.controller === 'player';

  function destroy(c: Combatant, outcome: AircraftOutcome, killerId: number | null) {
    const { ac } = c;
    ac.damage.destroyed = true;
    if (ac.outcome === null) ac.outcome = outcome;
    c.prevOutcome = ac.outcome;
    if (c.reported) return;
    c.reported = true;
    bus.emit({ type: 'aircraft-destroyed', victimId: ac.id, killerId, outcome: ac.outcome, position: ac.state.position.clone() });
  }

  function creditFor(c: Combatant): number | null {
    return ctx.now - c.lastHitTime <= RECENT_HIT_S ? c.ac.damage.lastAttackerId : null;
  }

  function structuralFailure(ac: AircraftEntity, part: FailedPart) {
    if (ac.damage.structuralFailure) return;
    ac.damage.structuralFailure = true;
    ac.damage.zones[part] = 1;
    const it = getSimInternal(ac);
    it.failedPart = part;
  }

  function damageAircraft(ac: AircraftEntity, zone: DamageZone, amount: number, attackerId: number | null, time: number, index?: number) {
    const d = ac.damage;
    const z = d.zones;
    if (d.destroyed && ac.outcome !== null) {
      z[zone] = Math.min(1, z[zone] + amount);
      return;
    }
    if (isProtected(ac)) return;
    const c = ctx.combatant(ac);
    if (attackerId !== null) {
      d.lastAttackerId = attackerId;
      c.lastHitTime = time;
    }
    z[zone] = Math.min(1, z[zone] + amount);
    if (zone === 'pilot' || zone === 'gunner') {
      // The box is larger than the man: not every round finds him.
      z[zone] = Math.max(0, z[zone] - amount);
      if (rng() > 0.45) return;
      z[zone] = Math.min(1, z[zone] + amount);
    }

    switch (zone) {
      case 'engine':
        hitEngine(c, amount, index);
        break;
      case 'fuelTank':
        if (rng() < 0.35) d.fuelLeak = true;
        // Splinters (flak, ground fire) are smaller than a bullet strike: fewer fires.
        if (rng() < (0.06 + 0.1 * z.fuelTank) * Math.min(1, amount / ZONE_DAMAGE.fuelTank)) startFire(c);
        break;
      case 'pilot':
        woundPilot(c, amount, attackerId);
        break;
      case 'gunner':
        woundGunner(c, amount, index);
        break;
      case 'guns':
        if (rng() < 0.25) jamGun(ac);
        break;
      case 'leftWing':
      case 'rightWing':
      case 'tail':
        if (z[zone] >= 1) structuralFailure(ac, zone);
        break;
      case 'fuselage':
        if (z.fuselage >= 1) structuralFailure(ac, 'tail');
        break;
      default:
        break;
    }
  }

  function hitEngine(c: Combatant, amount: number, index?: number) {
    const { ac } = c;
    const d = ac.damage;
    // Multi-engine types: the hit finds one engine; the zone holds the worst, and the
    // aircraft's engine is dead only when every engine is.
    const n = ac.spec.performance.engineCount ?? 1;
    if (n > 1) {
      const e = (d.engines ??= new Array(n).fill(0));
      const i = index ?? Math.floor(rng() * n);
      if (i >= 0 && i < n) e[i] = Math.min(1, e[i] + amount);
      d.zones.engine = Math.max(...e);
      if (e.every((x) => x >= 1)) d.engineDead = true;
    }
    const damage = d.zones.engine;
    if (damage > 0.3 && !c.engineDamagedReported) {
      c.engineDamagedReported = true;
      bus.emit({ type: 'engine-damaged', aircraftId: ac.id });
    }
    if (damage > 0.4) d.smoking = true;
    if (rng() < 0.04 * Math.min(1, amount / ZONE_DAMAGE.engine)) startFire(c);
    if (n === 1 && damage >= 1) d.engineDead = true;
  }

  function woundPilot(c: Combatant, amount: number, attackerId: number | null) {
    const { ac } = c;
    const d = ac.damage;
    const z = d.zones;
    // Splinters (flak, ground fire) mostly wound; a full bullet strike is likelier to kill.
    const severity = 0.3 + 0.7 * Math.min(1, amount / ZONE_DAMAGE.pilot);
    // Most hits wound. The chance that this one kills grows with the wounds already
    // taken (z.pilot accumulates ~0.22 per bullet; the fifth is certainly fatal).
    const killed = z.pilot >= 1 || rng() < (0.07 + 0.25 * z.pilot) * severity;
    if (killed) {
      z.pilot = 1;
      d.pilotKilled = true;
    }
    d.pilotWounded = true;
    bus.emit({ type: 'pilot-hit', aircraftId: ac.id, killed });
    if (killed) destroy(c, 'pilot-killed', attackerId);
    if (d.crewWounds && ac.spec.crewStations) d.crewWounds[0] = z.pilot;
  }

  function woundGunner(c: Combatant, amount: number, index?: number) {
    const { crewWounds, zones } = c.ac.damage;
    if (crewWounds && c.ac.spec.crewStations) {
      // Explicit stations: the round finds one crew member; the zone holds the worst wound.
      const i = index ?? firstFitGunner(crewWounds);
      if (i > 0 && i < crewWounds.length) {
        crewWounds[i] = Math.min(1, crewWounds[i] + amount);
        if (crewWounds[i] >= 1 || rng() < 0.25) crewWounds[i] = 1;
      }
      zones.gunner = gunnerZone(crewWounds, c);
    } else if (zones.gunner >= 1 || rng() < 0.25) {
      zones.gunner = 1;
      c.gunnerKilled = true;
    }
  }

  function jamGun(ac: AircraftEntity) {
    const g = ac.guns[Math.floor(rng() * ac.guns.length)];
    if (!g || g.jammed || !ctx.realism().gunJams) return;
    g.jammed = true;
    g.jamClearProgress = 0;
    bus.emit({ type: 'gun-jammed', aircraftId: ac.id, mountIndex: g.mountIndex });
  }

  /**
   * Explicit stations: the `gunner` zone is the least-wounded gunner's wound, so it reaches 1
   * only when the last one is down (`zones.gunner >= 1` still means "no gunner left").
   */
  function gunnerZone(cw: number[], c: Combatant): number {
    let best = 1;
    for (const { armed, crewIndex } of c.profile.crew) if (armed > 0) best = Math.min(best, cw[crewIndex] ?? 0);
    return best;
  }

  /** The first crew member after the pilot who isn't dead (the one a stray round finds). */
  function firstFitGunner(cw: number[]): number {
    for (let i = 1; i < cw.length; i++) if (cw[i] < 1) return i;
    return cw.length - 1;
  }

  function startFire(c: Combatant) {
    const { ac } = c;
    if (ac.damage.onFire) return;
    ac.damage.onFire = true;
    ac.damage.smoking = true;
    c.fireTime = 0;
    bus.emit({ type: 'fire-started', aircraftId: ac.id });
  }

  /** One step of what follows from damage: fire, a dead engine, a failed airframe, a crash. */
  function update(c: Combatant, dt: number) {
    const { ac } = c;
    const d = ac.damage;
    const it = getSimInternal(ac);

    if (d.onFire && !(d.destroyed && it.impacted)) {
      c.fireTime += dt;
      d.zones.fuselage = Math.min(1, d.zones.fuselage + dt * 0.02);
      d.zones.fuelTank = Math.min(1, d.zones.fuelTank + dt * 0.03);
      const slipping = Math.abs(ac.state.sideslip) > 0.17;
      if (!d.destroyed && rng() < dt * (0.03 + (slipping ? 0.1 : 0))) {
        d.onFire = false; // blown out
      } else if (!d.destroyed && c.fireTime > c.burnLimit && !isProtected(ac)) {
        d.pilotKilled = true;
        d.zones.pilot = 1;
        destroy(c, 'shot-down', creditFor(c));
      }
    }
    if (d.engineDead && !c.prevEngineDead) {
      c.prevEngineDead = true;
      bus.emit({ type: 'engine-dead', aircraftId: ac.id });
    }
    if (d.structuralFailure && !c.reported) {
      bus.emit({ type: 'structural-failure', aircraftId: ac.id, part: it.failedPart ?? 'tail' });
      const killer = creditFor(c);
      destroy(c, killer !== null ? 'shot-down' : 'crashed', killer);
    }
    // Sim set a ground outcome (crashed / ditched): a victory for whoever forced it down.
    if (ac.outcome !== c.prevOutcome) {
      c.prevOutcome = ac.outcome;
      if ((ac.outcome === 'crashed' || ac.outcome === 'ditched') && !c.reported) destroy(c, ac.outcome, creditFor(c));
    }
    if (it.impacted && !c.impactReported) {
      c.impactReported = true;
      bus.emit({ type: 'explosion', position: ac.state.position.clone(), size: d.onFire ? 1.5 : 1 });
    }
  }

  return { isProtected, damageAircraft, destroy, structuralFailure, update };
}
