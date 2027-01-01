/**
 * Mission director: objectives, kill credit, radio chatter, end conditions,
 * and the final MissionResult. Listens on the session event bus.
 */
import { Vector3 } from 'three';
import type { EventBus } from '../core/interfaces';
import type { AircraftEntity, AircraftOutcome, MissionObjective, MissionResult, PilotFate, VictoryClaim } from '../core/types';
import { getBombStats } from '../sim';
import { objectiveRule, type ObjectiveRule } from './objectives';
import { isLost, lossFate, playerFate } from './outcomes';
import type { SessionWorld } from './world';

const WITNESS_RANGE_M = 3000;
const END_FLIGHT_SAFE_RANGE_M = 5000;
const ENEMY_SIGHTED_RANGE_M = 5000;
/** Hits by the player's flight on enemy aircraft that count as having engaged them. */
const ENGAGED_HITS = 5;
/** No recall while an enemy is this near. */
const RECALL_SAFE_RANGE_M = 4000;

// tools/dev/scenarios/bomber-pacing.mjs compares old and new checkouts through this module.
export { isLost } from './outcomes';

export type RadioSink = (from: string, text: string) => void;

export interface DirectorOptions {
  /** Delay (s) between the player's flight ending and the mission ending. */
  crashEndDelay?: number;
  landedEndDelay?: number;
  /**
   * Called once when the flight's job is settled (escort charges home or lost, intercept
   * targets down or escaped, balloons lost) and no enemy is near: SimCore orders the
   * player's flight home.
   */
  onRecall?: () => void;
}

export function clockPosition(from: AircraftEntity, target: Vector3): { clock: number; elevation: 'high' | 'low' | 'level' } {
  const s = from.state;
  const fwd = new Vector3(0, 0, -1).applyQuaternion(s.orientation);
  const heading = Math.atan2(fwd.x, -fwd.z);
  const dx = target.x - s.position.x;
  const dz = target.z - s.position.z;
  const bearing = Math.atan2(dx, -dz);
  let rel = bearing - heading;
  rel = ((rel % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  let clock = Math.round((rel / (Math.PI * 2)) * 12);
  if (clock === 0) clock = 12;
  const dy = target.y - s.position.y;
  const horiz = Math.hypot(dx, dz);
  const elevation = dy > horiz * 0.15 ? 'high' : dy < -horiz * 0.15 ? 'low' : 'level';
  return { clock, elevation };
}

export class MissionDirector {
  readonly claims: VictoryClaim[] = [];
  readonly completedObjectives = new Set<string>();
  readonly failedObjectives = new Set<string>();
  private readonly objectives: readonly { readonly def: MissionObjective; readonly rule: ObjectiveRule }[];
  /** Hits scored by the player's flight on enemy aircraft, and aircraft it has brought down. */
  private flightHits = 0;
  private flightKills = 0;
  private settled = false;
  private recalled = false;
  private readonly onRecall?: () => void;
  roundsFired = 0;
  hits = 0;
  ended = false;
  endedByPlayer = false;
  aborted = false;
  /** Seconds until the mission ends after the player's flight is over. */
  private endCountdown: number | null = null;
  private attackers = new Map<number, Set<number>>();
  /** Destructions already reported (so outcome-transition detection doesn't double count). */
  private reported = new Set<number>();
  private seenOutcome = new Map<number, AircraftOutcome | null>();
  private sightedFlights = new Set<string>();
  private wingmanKills = new Map<string, number>();
  private lastPlayerSpeed = 0;
  private unsub: (() => void)[] = [];
  private readonly crashEndDelay: number;
  private readonly landedEndDelay: number;

  constructor(
    private readonly world: SessionWorld,
    private readonly bus: EventBus,
    private readonly radio: RadioSink,
    opts: DirectorOptions = {},
  ) {
    this.crashEndDelay = opts.crashEndDelay ?? 5;
    this.landedEndDelay = opts.landedEndDelay ?? 3;
    this.onRecall = opts.onRecall;
    const context = { world, engaged: () => this.engaged };
    this.objectives = world.mission.objectives.map((def) => ({ def, rule: objectiveRule(def, context) }));
    const player = world.player;
    this.unsub.push(
      bus.on('gun-fired', (e) => {
        if (player && e.shooterId === player.id) this.roundsFired++;
      }),
      bus.on('bullet-hit', (e) => {
        if (player && e.shooterId === player.id) this.hits++;
        if (player) {
          const shooter = world.getEntity(e.shooterId);
          const target = world.getEntity(e.targetId);
          if (
            shooter?.kind === 'aircraft' &&
            shooter.flightId === player.flightId &&
            target?.kind === 'aircraft' &&
            target.side !== player.side
          )
            this.flightHits++;
        }
        let set = this.attackers.get(e.targetId);
        if (!set) this.attackers.set(e.targetId, (set = new Set()));
        set.add(e.shooterId);
      }),
      bus.on('aircraft-destroyed', (e) => this.onAircraftDestroyed(e.victimId, e.killerId, e.position)),
      bus.on('balloon-destroyed', (e) => this.onBalloonDestroyed(e.balloonId, e.killerId, e.position)),
      bus.on('gun-jammed', (e) => {
        if (player && e.aircraftId === player.id) this.radio('', 'Gun jammed! Hammer the breech (clear jam) to free it.');
      }),
      bus.on('out-of-ammo', (e) => {
        if (player && e.aircraftId === player.id) this.radio('', 'Out of ammunition on that gun.');
      }),
      bus.on('fire-started', (e) => {
        if (player && e.aircraftId === player.id) this.radio('', 'Fire! Side-slip to keep the flames off you and get down fast.');
      }),
      bus.on('engine-dead', (e) => {
        if (player && e.aircraftId === player.id) this.radio('', 'Engine has quit. Find a field.');
      }),
    );
  }

  dispose(): void {
    this.unsub.forEach((u) => u());
    this.unsub = [];
  }

  private onAircraftDestroyed(victimId: number, killerId: number | null, position: Vector3): void {
    if (this.reported.has(victimId)) return;
    this.reported.add(victimId);
    const victim = this.world.getEntity(victimId);
    if (!victim || victim.kind !== 'aircraft') return;
    const player = this.world.player;
    const credit = killerId ?? victim.damage.lastAttackerId;
    const killer = credit !== null ? this.world.getEntity(credit) : undefined;

    if (player && victim.side === player.side && victim.id !== player.id && victim.flightId === player.flightId) {
      this.radio(victim.callsign, `${victim.callsign} is going down!`);
    }
    if (!killer || killer.kind !== 'aircraft' || killer.side === victim.side) return;
    if (player && killer.flightId === player.flightId) this.flightKills++;

    if (player && killer.id === player.id) {
      const shooters = this.attackers.get(victimId) ?? new Set<number>();
      const shared = [...shooters].some((sid) => {
        const s = this.world.getEntity(sid);
        return sid !== player.id && s?.kind === 'aircraft' && s.side === player.side;
      });
      this.claims.push({
        time: this.world.time,
        victimAircraftId: victim.spec.id,
        victimName: victim.aceId ? `${victim.callsign} (${victim.spec.name})` : victim.spec.name,
        victimAceId: victim.aceId,
        victimSide: victim.side,
        x: position.x,
        z: position.z,
        witnessed: this.isWitnessed(position),
        shared,
      });
      const mate = this.nearestFlightMate();
      this.radio(mate ?? 'Wingman', victim.aceId ? `You got ${victim.callsign}! Magnificent!` : "Good shooting! He's going down!");
    } else if (player && killer.flightId === player.flightId) {
      this.wingmanKills.set(killer.callsign, (this.wingmanKills.get(killer.callsign) ?? 0) + 1);
      this.radio(killer.callsign, `${killer.callsign}: got one!`);
    }
  }

  private onBalloonDestroyed(balloonId: number, killerId: number | null, position: Vector3): void {
    const player = this.world.player;
    const b = this.world.getEntity(balloonId);
    if (!player || !b || b.kind !== 'balloon' || killerId !== player.id || b.side === player.side) return;
    this.claims.push({
      time: this.world.time,
      victimAircraftId: 'balloon',
      victimName: 'Observation balloon',
      victimSide: b.side,
      x: position.x,
      z: position.z,
      witnessed: this.isWitnessed(position),
      shared: false,
    });
    this.radio('', 'The balloon is burning!');
  }

  private isWitnessed(pos: Vector3): boolean {
    const player = this.world.player;
    if (!player) return false;
    if (this.world.sideOfFrontAt(pos.x, pos.z) === player.side) return true;
    return this.world.aircraft.some(
      (a) => a.id !== player.id && a.side === player.side && a.outcome === null && a.state.position.distanceTo(pos) <= WITNESS_RANGE_M,
    );
  }

  private nearestFlightMate(): string | null {
    const p = this.world.player;
    if (!p) return null;
    const mates = this.world.aircraft.filter((a) => a.flightId === p.flightId && a.id !== p.id && a.outcome === null);
    return mates[0]?.callsign ?? null;
  }

  /** Nearest live enemy aircraft distance to the player (Infinity if none). */
  nearestEnemyDistance(): number {
    const p = this.world.player;
    if (!p) return Infinity;
    let best = Infinity;
    for (const a of this.world.aircraft) {
      if (a.side === p.side || a.outcome !== null) continue;
      best = Math.min(best, a.state.position.distanceTo(p.state.position));
    }
    return best;
  }

  canEndFlight(): { ok: boolean; reason?: string } {
    const p = this.world.player;
    if (!p) return { ok: true };
    if (p.outcome !== null) return { ok: true };
    if (this.nearestEnemyDistance() < END_FLIGHT_SAFE_RANGE_M)
      return { ok: false, reason: 'Enemy aircraft are too close to end the flight.' };
    if (this.world.sideOfFrontAt(p.state.position.x, p.state.position.z) !== p.side)
      return { ok: false, reason: 'You are over enemy lines. Cross back to our side first.' };
    return { ok: true };
  }

  requestEndFlight(): boolean {
    const r = this.canEndFlight();
    if (!r.ok) {
      this.radio('', r.reason!);
      return false;
    }
    this.endedByPlayer = true;
    this.ended = true;
    return true;
  }

  /** Quit immediately regardless of danger (pause menu "Abandon mission"). */
  abort(): void {
    this.aborted = true;
    this.ended = true;
  }

  /** Called every sim tick (or at least every frame). */
  update(dt: number): void {
    if (this.ended) return;
    const w = this.world;
    const player = w.player;

    // Outcome transitions not already reported via events.
    for (const ac of w.aircraft) {
      const prev = this.seenOutcome.get(ac.id) ?? null;
      if (ac.outcome !== prev) {
        this.seenOutcome.set(ac.id, ac.outcome);
        if (ac.outcome && isLost(ac) && !this.reported.has(ac.id)) {
          this.bus.emit({
            type: 'aircraft-destroyed',
            victimId: ac.id,
            killerId: ac.damage.lastAttackerId,
            outcome: ac.outcome,
            position: ac.state.position.clone(),
          });
        }
      }
    }

    if (player) {
      if (player.outcome === null) this.lastPlayerSpeed = player.state.velocity.length();
      // Enemy sighted calls.
      if (player.outcome === null) {
        for (const a of w.aircraft) {
          if (a.side === player.side || a.outcome !== null || this.sightedFlights.has(a.flightId)) continue;
          if (a.state.position.distanceTo(player.state.position) < ENEMY_SIGHTED_RANGE_M) {
            this.sightedFlights.add(a.flightId);
            const { clock, elevation } = clockPosition(player, a.state.position);
            const n = w.aircraft.filter((x) => x.flightId === a.flightId && x.outcome === null).length;
            const what = a.spec.role === 'fighter' ? (n > 1 ? `${n} scouts` : 'a scout') : n > 1 ? `${n} two-seaters` : 'a two-seater';
            this.radio(this.nearestFlightMate() ?? 'Observer', `Enemy aircraft! ${what}, ${clock} o'clock ${elevation}.`);
          }
        }
      }
    }

    // Objectives that can complete (or become impossible) during flight.
    for (const { def, rule } of this.objectives) {
      if (this.isDecided(def)) continue;
      rule.watch?.(dt);
      if (rule.failed?.()) {
        this.failedObjectives.add(def.id);
        this.bus.emit({ type: 'objective-failed', objectiveId: def.id });
        this.radio('', `Objective failed: ${def.description}`);
      } else if (rule.achieved?.()) {
        this.completedObjectives.add(def.id);
        this.bus.emit({ type: 'objective-complete', objectiveId: def.id });
        this.radio('', `Objective complete: ${def.description}`);
      }
    }
    this.checkSettled();

    // End conditions.
    if (player && player.outcome !== null && this.endCountdown === null) {
      const landed = player.outcome === 'landed-friendly' || player.outcome === 'landed-enemy' || player.outcome === 'disengaged';
      this.endCountdown = landed ? this.landedEndDelay : this.crashEndDelay;
      if (player.outcome === 'landed-friendly') this.radio('', 'Landed safely.');
      else if (player.outcome === 'landed-enemy') this.radio('', 'You have landed behind enemy lines...');
    }
    if (this.endCountdown !== null) {
      this.endCountdown -= dt;
      if (this.endCountdown <= 0) this.ended = true;
    }
  }

  private isDecided(o: MissionObjective): boolean {
    return this.completedObjectives.has(o.id) || this.failedObjectives.has(o.id);
  }

  /** The player's flight has fought the enemy: enough hits, or a kill. */
  private get engaged(): boolean {
    return this.flightHits >= ENGAGED_HITS || this.flightKills > 0;
  }

  /** How far the objectives have got, for the measurement tools (tools/dev/scenarios/bomber-pacing.mjs). */
  progress(): { stationTime: Map<string, number>; engaged: boolean } {
    const times = this.objectives.map(({ def, rule }): [string, number] => [def.id, rule.stationTime?.() ?? 0]);
    return { stationTime: new Map(times.filter(([, s]) => s > 0)), engaged: this.engaged };
  }

  /**
   * Once every primary objective is decided, tell the player; when the flight's job was tied to
   * other aircraft or balloons (escort, intercept, balloon defence) and no enemy is near, send
   * the flight home.
   */
  private checkSettled(): void {
    const primary = this.objectives.filter((o) => o.def.primary);
    if (!primary.length) return;
    const player = this.world.player;
    if (!player || player.outcome !== null) return;
    if (!this.settled) {
      if (!primary.every((o) => this.isDecided(o.def))) return;
      this.settled = true;
      const failed = primary.some((o) => this.failedObjectives.has(o.def.id));
      this.radio('', failed ? 'The mission has failed. Return to base.' : 'All objectives complete. Return to base.');
    }
    if (this.recalled || !primary.some((o) => o.rule.recalls)) return;
    if (this.nearestEnemyDistance() < RECALL_SAFE_RANGE_M) return;
    this.recalled = true;
    this.onRecall?.();
  }

  playerFate(): PilotFate {
    const p = this.world.player;
    return p ? playerFate(p, this.world, { aborted: this.aborted, impactSpeed: this.lastPlayerSpeed }) : 'returned';
  }

  buildResult(): MissionResult {
    const w = this.world;
    const player = w.player;
    const fate = player ? this.playerFate() : undefined;
    const objectives = this.objectives.map(({ def, rule }) => ({
      id: def.id,
      completed: this.completedObjectives.has(def.id) || (!this.failedObjectives.has(def.id) && rule.achievedAtEnd(fate)),
    }));
    const primary = w.mission.objectives.filter((o) => o.primary);
    const missionSuccess = !this.aborted && primary.every((o) => objectives.find((x) => x.id === o.id)!.completed);
    const all = w.allAircraft();
    const friendlyLosses = player
      ? all
          .filter((a) => a.flightId === player.flightId && a.id !== player.id && isLost(a))
          .map((a) => ({ name: a.callsign, aceId: a.aceId, fate: lossFate(a, w) }))
      : [];
    const enemyLosses = player ? all.filter((a) => a.side !== player.side && isLost(a)).length : 0;
    return {
      missionId: w.mission.id,
      playerFate: this.playerFate(),
      playerOutcome: player?.outcome ?? 'in-flight',
      endedByPlayer: this.endedByPlayer,
      claims: [...this.claims],
      objectives,
      missionSuccess,
      friendlyLosses,
      enemyLosses,
      flightTimeS: w.time,
      roundsFired: this.roundsFired,
      hits: this.hits,
      wingmanClaims: [...this.wingmanKills].map(([pilotName, count]) => ({ pilotName, count })),
      aborted: this.aborted || undefined,
      // Only for a sortie that carried bombs (or dropped one), so every other result is unchanged.
      // Combat keeps the counts (src/sim/bombs.ts): hits are bursts that damaged an enemy target.
      ...bombCounts(player),
      acesDown: all
        .filter((a) => a.aceId && a !== player && isLost(a))
        .map((a) => ({ aceId: a.aceId!, side: a.side, fate: lossFate(a, w) })),
    };
  }
}

/** `MissionResult.bombsDropped` / `bombHits` for a player who carried bombs or dropped one; else nothing. */
function bombCounts(player: AircraftEntity | null | undefined): { bombsDropped?: number; bombHits?: number } {
  if (!player) return {};
  const s = getBombStats(player);
  return player.bombs || s.dropped > 0 ? { bombsDropped: s.dropped, bombHits: s.hits } : {};
}
