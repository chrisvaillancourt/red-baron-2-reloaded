/**
 * What the parts of an AI pilot share (docs/ai.md "Inside a pilot"): the `Pilot` each
 * behaviour works for, the `PilotStatus` other pilots can see, and the register that finds
 * an aircraft's pilot.
 */
import type { WingmanCommand } from '../core/interfaces';
import type { AircraftEntity, CrewStationId, FlightRole, MissionFlight, RealismSettings, SkillLevel } from '../core/types';
import type { AceTactics } from '../data/aces';
import type { AIPilot } from './controller';
import type { HumanAim, HumanPilotParams } from './humanAim';
import { forgetPerception, type Perception } from './perception';
import type { SkillProfile } from './skill';
import type { TacticsProfile } from './tactics';
import type { AircraftTraits } from './traits';

export interface AIControllerOptions {
  role: FlightRole;
  task: MissionFlight['task'];
  skill: SkillLevel;
  /** Entity id of the flight leader (omit for the leader; inferred from flightId if absent). */
  leaderId?: number;
  /** 1-based slot in the leader's vic (odd = right, even = left). */
  formationSlot?: number;
  realism: RealismSettings;
  /**
   * Hook into src/sim combat: point this aircraft's flexible gun(s) at a target (src/sim
   * `setGunnerTarget`). With a station, only the man at that station (several gunners aboard).
   */
  setGunnerTarget?: (ac: AircraftEntity, targetId: number | null, station?: CrewStationId) => void;
  /** Where to land when the mission is done (defaults to nearest friendly field). */
  homeAerodromeId?: string;
  /** RNG seed (defaults to the entity id) for reproducible behaviour. */
  seed?: number;
  /**
   * Control law: `sim` (default) inverts src/sim's stick laws using its coefficients;
   * `generic` is a model-agnostic PID law (used with the point-mass test model).
   */
  controlLaw?: 'sim' | 'generic';
  /** Steer clear of other aircraft (default true). False stands in for a human pilot in tests. */
  avoidCollisions?: boolean;
  /** Named ace flying this aircraft (src/data/aces.ts): sets his tactical signature. */
  aceId?: string;
  /** Tactical signature override (tests); defaults to the ace's own, else generic for the skill. */
  tactics?: AceTactics;
  /**
   * Aim and fire like a human mouse-aim player (humanAim.ts) instead of the skill's computed
   * lead. The autoplayer's human-like pursuer; tactics are still the AI's own.
   */
  human?: HumanPilotParams;
}

export type AIPhase =
  | 'takeoff'
  | 'mission'
  | 'formation'
  | 'escort'
  | 'patrol'
  | 'engage'
  | 'extend'
  | 'defend'
  | 'attack-balloon'
  | 'attack-ground'
  /** A bomber's straight and level run over its 'bomb' waypoint (bombRun.ts). */
  | 'bomb-run'
  | 'rtb'
  | 'landing'
  | 'landed'
  | 'out';

export interface AIStats {
  /** Seconds with a true (noise-free) guns solution on the current target. */
  gunsSolutionTime: number;
  firingTime: number;
  defendTime: number;
  /** Seconds in engage/extend (fighting), and of those, seconds in stall recovery. */
  engageTime: number;
  engageRecoverTime: number;
  /** Seconds actually stalled (state.stalled), any phase. */
  stalledTime: number;
}

/**
 * Every reason a pilot heads home, and whether it is a choice (true) or a necessity
 * (false). A voluntary RTB lets a fit fighter fight back, a bomber still lead, and skips
 * the cloud escape. A new reason must be added here, which forces that decision.
 */
const RTB_VOLUNTARY = {
  'ordered home': true,
  'mission complete': true,
  'escort complete': true,
  'engine dead': false,
  'on fire': false,
  'engine damaged': false,
  'airframe damaged': false,
  wounded: false,
  'low fuel': false,
  'out of ammunition': false,
} as const satisfies Record<string, boolean>;

/** Why a pilot is heading home. */
export type RtbReason = keyof typeof RTB_VOLUNTARY;

export const isVoluntaryRtb = (r: RtbReason | null): boolean => r !== null && RTB_VOLUNTARY[r];

/** What other pilots can see of one: what he is doing, at whom, and how far along his route he is. */
export interface PilotStatus {
  readonly phase: AIPhase;
  readonly targetId: number | null;
  /** Why he is heading home, if he is. */
  readonly homeReason: RtbReason | null;
  /** Index of the waypoint he is flying to. */
  readonly waypoint: number;
}

/** The pilot a behaviour works for: who he is, what he knows and what he is doing. */
export interface Pilot {
  readonly opts: AIControllerOptions;
  readonly traits: AircraftTraits;
  readonly profile: SkillProfile;
  readonly tactics: TacticsProfile;
  readonly perception: Perception;
  /** His decisions' random numbers. The order of draws is part of how he flies. */
  readonly rng: () => number;
  /** Human-like aim (opts.human), else null. */
  readonly human: HumanAim | null;
  readonly stats: AIStats;
  /** World time and time step of the current update, s. */
  readonly now: number;
  readonly dt: number;
  /** When he was last hit, s. */
  readonly hitAt: number;
  readonly order: WingmanCommand | 'default';
  /** What he is doing. A behaviour that has the controls sets it; other pilots read it. */
  phase: AIPhase;
  /** The aircraft he is fighting. */
  targetId: number | null;
}

/** Pilots by aircraft, so wingmen can see what their leader is doing. */
const PILOTS = new WeakMap<AircraftEntity, AIPilot>();

export function registerPilot(ac: AircraftEntity, pilot: AIPilot): void {
  PILOTS.set(ac, pilot);
}

/** The AI flying `ac`, as the others see him. */
export function pilotOf(ac: AircraftEntity): PilotStatus | undefined {
  return PILOTS.get(ac);
}

export function getAIPilot(ac: AircraftEntity): AIPilot | undefined {
  return PILOTS.get(ac);
}

/**
 * Forget the controller that flew `ac`, when the player takes the controls back from the AI
 * that flew while he worked a gun (src/game). Other AIs then stop reading its frozen phase and
 * target, and nothing reads its contacts as the player's.
 */
export function releaseAIPilot(ac: AircraftEntity): void {
  PILOTS.delete(ac);
  forgetPerception(ac);
}
