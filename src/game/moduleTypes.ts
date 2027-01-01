/**
 * What the flight session and the app need from each subsystem. `src/game/modules.ts` and
 * `src/game/flightModules.ts` bind the implementations; tests and tools may pass their own.
 */
import type {
  AIController,
  AircraftVisualFactory,
  AudioEngine,
  CampaignService,
  CombatSystem,
  EventBus,
  GameServices,
  SimModule,
  WorldRenderer,
} from '../core/interfaces';
import type {
  AircraftEntity,
  AircraftId,
  GameSettings,
  Weather,
  GraphicsQuality,
  MissionFlight,
  RealismSettings,
  Side,
  SkillLevel,
} from '../core/types';
import type { Hud } from '../ui/hud/types';
import type { HumanPilotParams } from '../ai/humanAim';
import type { SimFlightEnvironment } from '../sim';

export interface WorldRendererOptions {
  quality: GraphicsQuality;
  date: string;
}

export interface AIControllerOptions {
  skill: SkillLevel;
  flight: MissionFlight;
  /** Index of this aircraft within its flight (0 = leader). */
  slot: number;
  /** Entity id of the flight leader (== own id for the leader). */
  leaderId: number;
  realism: RealismSettings;
  /** Aerodrome friendly flights return to (mission.homeAerodromeId for the player's side). */
  homeAerodromeId?: string;
  /** Aim and fire like a human (the autoplayer's human-like pilot, src/ai/humanAim.ts). */
  human?: HumanPilotParams;
}

export interface UiHandle {
  dispose(): void;
}

export interface GameModules {
  sim: SimModule;
  createFlightEnvironment(
    groundHeightAt: (x: number, z: number) => number,
    weather: Weather,
    maxGroundHeight?: number,
  ): SimFlightEnvironment;
  createCombatSystem(bus: EventBus, getRealism: () => RealismSettings): CombatSystem;
  /** Tell combat which entity a flexible (rear) gun should engage; null to hold fire. */
  setGunnerTarget(ac: AircraftEntity, targetId: number | null): void;
  /** Starts the renderer (asynchronously) and resolves when it can draw; rejects if it can't start. */
  createWorldRenderer(canvas: HTMLCanvasElement, opts: WorldRendererOptions): Promise<WorldRenderer>;
  createAircraftVisual: AircraftVisualFactory;
  preloadAircraftModels(ids: AircraftId[]): Promise<void>;
  createAIController(ac: AircraftEntity, opts: AIControllerOptions): AIController;
  /** Forget the AI controller that flew `ac` (the player's aircraft, handed back to him). */
  releaseAIPilot(ac: AircraftEntity): void;
  createAudioEngine(): AudioEngine;
  createCampaignService(): CampaignService;
  createUi(root: HTMLElement, services: GameServices): UiHandle;
  createHud(container: HTMLElement, settings: GameSettings): Hud;
  terrainHeightAt(x: number, z: number): number;
  /** A height no ground reaches, m (FlightEnvironment.maxGroundHeight). */
  maxTerrainHeight: number;
  sideOfFrontAt(x: number, z: number, date: string): Side;
}

/** Bound at boot: what the menus need (src/game/modules.ts `menuModules`). */
export type MenuModules = Pick<GameModules, 'createAudioEngine' | 'createCampaignService' | 'createUi'>;
/** Loaded with the flight chunk (src/game/flightModules.ts). */
export type FlightOnlyModules = Omit<GameModules, keyof MenuModules>;
