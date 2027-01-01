/** Whether a gun has fired since an earlier look at it, which is what lights its muzzle flash. */
import type { GunState } from '../../core/types';

export type GunLook = Pick<GunState, 'roundsLeft' | 'cooldown'>;

/**
 * Each shot takes a round and puts the cooldown up again. With unlimited ammunition no round
 * goes, so the cooldown has to tell; over a frame longer than the gun's interval it may not rise.
 */
export function gunFired(before: GunLook, now: GunLook): boolean {
  return now.roundsLeft < before.roundsLeft || now.cooldown > before.cooldown;
}
