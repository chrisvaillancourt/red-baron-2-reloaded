/** The state an aircraft is in, as its own pilot or an enemy would judge it: damage and ammunition left. */
import type { AircraftEntity } from '../core/types';

/** Damage summed over the zones: 0 is untouched, and each zone counts up to 1. */
export function damageSum(ac: AircraftEntity): number {
  let s = 0;
  for (const k in ac.damage.zones) s += ac.damage.zones[k as keyof typeof ac.damage.zones];
  return s;
}

/** Rounds remaining across fixed (forward) guns, counting spare drums. */
export function fixedAmmo(ac: AircraftEntity): number {
  let n = 0;
  for (const gs of ac.guns) {
    const m = ac.spec.guns[gs.mountIndex];
    if (!m || m.mount === 'flexible') continue;
    n += gs.roundsLeft + gs.sparesLeft * m.rounds;
  }
  return n;
}

/** Fixed-gun rounds left as a fraction of a full load (1 = full). */
export function fixedAmmoFraction(ac: AircraftEntity): number {
  let full = 0;
  for (const m of ac.spec.guns) if (m.mount !== 'flexible') full += m.rounds * (1 + m.spareDrums);
  return full > 0 ? fixedAmmo(ac) / full : 0;
}
