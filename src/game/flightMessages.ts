/** What the HUD says about an event of the flight. */
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, GameEvent } from '../core/types';
import type { HudMessageOptions } from '../ui/hud/types';

/** The message for `e`, or null when it needs none. */
export function eventMessage(
  e: GameEvent,
  player: AircraftEntity | null,
  world: Pick<WorldQuery, 'getEntity'>,
): { text: string; opts: HudMessageOptions } | null {
  switch (e.type) {
    case 'radio':
      return { text: e.text, opts: { from: e.from || undefined, kind: e.from ? 'radio' : 'info' } };
    case 'objective-complete':
      return { text: 'Objective complete.', opts: { kind: 'objective' } };
    case 'objective-failed':
      return { text: 'Objective failed.', opts: { kind: 'warning' } };
    case 'aircraft-destroyed': {
      if (!player || e.killerId !== player.id || e.victimId === player.id) return null;
      const v = world.getEntity(e.victimId);
      return { text: `${v?.kind === 'aircraft' ? v.spec.name : 'Enemy'} going down!`, opts: { kind: 'victory' } };
    }
    case 'balloon-destroyed':
      return player && e.killerId === player.id ? { text: 'Balloon flamed!', opts: { kind: 'victory' } } : null;
    case 'gun-jammed':
      return player && e.aircraftId === player.id
        ? { text: 'Gun jammed! Hammer the clear-jam key.', opts: { kind: 'warning', duration: 3 } }
        : null;
    default:
      return null;
  }
}
