/** A pilot's place in his flight: who leads him, which slot is his, and whether he keeps to it. */
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import { bombsAboard } from './bombing';
import { isAlive } from './perception';
import { isVoluntaryRtb, pilotOf, type Pilot } from './pilot';
import { TACTICS_FLAGS } from './tactics';

export class Formation {
  constructor(private readonly pilot: Pilot) {}

  /** The man he follows, or null when he leads or flies alone. */
  leader(self: AircraftEntity, world: WorldQuery): AircraftEntity | null {
    const lid = this.pilot.opts.leaderId;
    if (lid != null && lid !== self.id) {
      const l = world.getEntity(lid);
      if (l && l.kind === 'aircraft' && isAlive(l) && this.canLead(l)) return l;
    }
    let lowest: AircraftEntity | null = null;
    for (const a of world.aircraft) {
      if (a.flightId !== self.flightId || !isAlive(a)) continue;
      if (a !== self && !this.canLead(a)) continue;
      if (!lowest || a.id < lowest.id) lowest = a;
    }
    if (!lowest || lowest.id === self.id) return null;
    // A leader that has gone home/landed no longer leads.
    const lc = pilotOf(lowest);
    if (lc && (lc.phase === 'landed' || lc.phase === 'landing') && this.pilot.phase !== 'rtb') return null;
    return lowest;
  }

  /**
   * A bomber doesn't follow a leader who has turned for home hurt before bombing (his bombs
   * still aboard): the next man leads the formation on to the target and home by its route,
   * and it doesn't take him back once it has bombed. A leader going home with the job done
   * still leads. Everyone else follows as before.
   */
  private canLead(a: AircraftEntity): boolean {
    if (this.pilot.opts.task !== 'bomb') return true;
    const c = pilotOf(a);
    return !(c && c.phase === 'rtb' && !isVoluntaryRtb(c.homeReason) && bombsAboard(a) > 0);
  }

  /** 1-based slot in `leader`'s vic. */
  slot(self: AircraftEntity, world: WorldQuery, leader: AircraftEntity): number {
    const { formationSlot, leaderId } = this.pilot.opts;
    if (formationSlot != null && leaderId === leader.id) return formationSlot;
    // Infer: my rank among surviving flight members other than the leader.
    let slot = 1;
    for (const a of world.aircraft) {
      if (a.flightId === self.flightId && a.id !== leader.id && a.id < self.id && isAlive(a)) slot++;
    }
    return slot;
  }

  /**
   * A bomber in formation holds it under attack instead of breaking (its gunners and its
   * formation-mates' cover it), and nobody jinks on the bomb run. Only a bomber alone, 600 m
   * or more from any of his flight, defends himself like a two-seater.
   */
  holds(self: AircraftEntity, world: WorldQuery): boolean {
    if (this.pilot.opts.task !== 'bomb' || !TACTICS_FLAGS.bomberFormation) return false;
    if (this.pilot.phase === 'bomb-run') return true;
    const near = (a: AircraftEntity) => a.state.position.distanceToSquared(self.state.position) < 600 * 600;
    const leader = this.leader(self, world);
    if (leader) return near(leader) && this.pilot.phase !== 'rtb';
    return world.aircraft.some((a) => a !== self && a.flightId === self.flightId && isAlive(a) && near(a) && pilotOf(a)?.phase !== 'rtb');
  }

  /** Leading: no leader of our own, and a flight-mate within 800 m keeping station on us. */
  leads(self: AircraftEntity, world: WorldQuery): boolean {
    return !this.leader(self, world) && hasMateInFormation(self, world, 800);
  }

  /** Landing lane by formation slot: grass fields are wide, so a flight lands abreast (40 m apart). */
  landingLane(self: AircraftEntity, world: WorldQuery): number {
    // Rank within the flight by id (independent of who currently leads: a leader that is
    // already landing no longer "leads", but still occupies lane 0).
    let slot = this.pilot.opts.formationSlot ?? 0;
    if (!slot) for (const a of world.aircraft) if (a.flightId === self.flightId && a.id < self.id) slot++;
    if (!slot) return 0;
    return (slot % 2 === 1 ? 1 : -1) * 40 * Math.ceil(slot / 2);
  }
}

/** Is a live flight-mate within `rangeM` keeping station in formation (and passing `test`)? */
export function hasMateInFormation(
  self: AircraftEntity,
  world: WorldQuery,
  rangeM: number,
  test?: (a: AircraftEntity) => boolean,
): boolean {
  return world.aircraft.some(
    (a) =>
      a !== self &&
      a.flightId === self.flightId &&
      isAlive(a) &&
      (!test || test(a)) &&
      pilotOf(a)?.phase === 'formation' &&
      a.state.position.distanceToSquared(self.state.position) < rangeM * rangeM,
  );
}
