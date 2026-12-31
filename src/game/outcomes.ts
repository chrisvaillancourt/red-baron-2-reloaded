/** What became of an aircraft and the men in it. */
import type { AircraftEntity, AircraftOutcome, PilotFate } from '../core/types';
import { getAerodrome } from '../data/aerodromes';
import type { SessionWorld } from './world';

const DESTROYED_OUTCOMES: ReadonlySet<AircraftOutcome> = new Set([
  'shot-down',
  'crashed',
  'collided',
  'pilot-killed',
  'ditched',
]);
const HOME_RADIUS_M = 2500;
const FATAL_IMPACT_SPEED = 45; // m/s

/** Out of the fight from its own side's perspective (destroyed or forced down behind enemy lines). */
export function isLost(ac: AircraftEntity): boolean {
  return ac.outcome !== null && (DESTROYED_OUTCOMES.has(ac.outcome) || ac.outcome === 'landed-enemy');
}

const overOwnGround = (a: AircraftEntity, w: SessionWorld): boolean => w.sideOfFrontAt(a.state.position.x, a.state.position.z) === a.side;

/** The fate of a lost AI pilot. */
export function lossFate(a: AircraftEntity, w: SessionWorld): PilotFate {
  if (a.damage.pilotKilled || a.damage.onFire || a.damage.structuralFailure || a.outcome === 'collided') return 'killed';
  return overOwnGround(a, w) ? 'wounded' : 'captured';
}

/** The player's fate if the mission ended now. `impactSpeed` is his last speed in flight, m/s. */
export function playerFate(p: AircraftEntity, w: SessionWorld, o: { aborted: boolean; impactSpeed: number }): PilotFate {
  const d = p.damage;
  if (d.pilotKilled || p.outcome === 'pilot-killed') return 'killed';
  const friendlyGround = overOwnGround(p, w);
  const wounded = d.pilotWounded;
  switch (p.outcome) {
    case null:
      if (o.aborted) {
        // Abandoned mid-flight: over enemy ground he comes down a prisoner; over our own
        // lines he puts down wherever he can - not a safe return to the squadron.
        if (!friendlyGround) return 'captured';
        return wounded ? 'wounded' : 'landed-elsewhere';
      }
      return wounded ? 'wounded' : 'returned';
    case 'landed-friendly': {
      if (wounded) return 'wounded';
      const pos = p.state.position;
      const home = getAerodrome(w.mission.homeAerodromeId);
      if (home && Math.hypot(pos.x - home.x, pos.z - home.z) <= HOME_RADIUS_M) return 'returned';
      return 'landed-elsewhere';
    }
    case 'landed-enemy':
      return 'captured';
    case 'disengaged':
      return wounded ? 'wounded' : 'returned';
    case 'ditched':
      return friendlyGround ? 'wounded' : 'captured';
    case 'crashed':
    case 'shot-down':
    case 'collided':
      if (d.onFire || d.structuralFailure || p.outcome === 'collided' || o.impactSpeed > FATAL_IMPACT_SPEED) return 'killed';
      return friendlyGround ? 'wounded' : 'captured';
  }
}
