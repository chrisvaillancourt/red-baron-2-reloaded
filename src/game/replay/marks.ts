/**
 * The marks on the replay's bar, from the tape's events: the player's hits (a burst counts once),
 * what his side destroyed, and his side's losses, the player's own included.
 */
import type { Side } from '../../core/types';
import { eventCode, type EventFields } from './eventCodec';
import type { FlightTape } from './tape';

export type MarkKind = 'hit' | 'kill' | 'loss';

export interface TapeMark {
  t: number;
  kind: MarkKind;
  label: string;
}

/** Hits closer together than this are one mark. */
const BURST_S = 2;

export function tapeMarks(tape: FlightTape): TapeMark[] {
  const { cast } = tape;
  const player = cast.aircraft.find((a) => a.id === cast.playerId);
  if (!player) return [];
  const sideOf = new Map<number, { side: Side; name: string }>();
  for (const a of cast.aircraft) sideOf.set(a.id, { side: a.side, name: a.callsign });
  for (const b of cast.balloons) sideOf.set(b.id, { side: b.side, name: 'Balloon' });
  for (const g of cast.groundTargets) sideOf.set(g.id, { side: g.side, name: 'Ground target' });
  const codes = {
    hit: eventCode('bullet-hit'),
    downed: eventCode('aircraft-destroyed'),
    balloon: eventCode('balloon-destroyed'),
    ground: eventCode('ground-destroyed'),
  };
  const marks: TapeMark[] = [];
  const f: EventFields = { type: 0, a: 0, b: 0, c: 0, d: 0, n: 0, x: 0, y: 0, z: 0 };
  let lastHit = -Infinity;
  for (let i = tape.firstEvent; i < tape.eventCount; i++) {
    const t = tape.readEvent(i, f);
    if (t < tape.startTime) continue;
    if (f.type === codes.hit && f.b === player.id) {
      if (t - lastHit > BURST_S) marks.push({ t, kind: 'hit', label: `Hit on ${sideOf.get(f.a)?.name ?? 'a target'}` });
      lastHit = t;
    } else if (f.type === codes.downed || f.type === codes.balloon || f.type === codes.ground) {
      const victim = sideOf.get(f.a);
      if (!victim) continue;
      const kind: MarkKind = victim.side === player.side ? 'loss' : 'kill';
      marks.push({ t, kind, label: `${victim.name} ${kind === 'loss' ? 'lost' : 'destroyed'}` });
    }
  }
  return marks;
}
