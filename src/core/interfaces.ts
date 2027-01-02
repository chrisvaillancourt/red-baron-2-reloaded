/**
 * Module-boundary interfaces. Each subsystem implements the interface(s)
 * named for it; the flight session (src/game) composes them.
 *
 * Ownership (see docs/ARCHITECTURE.md):
 *   src/sim       -> stepFlight, createFlightState, CombatSystem
 *   src/ai        -> AIController factory
 *   src/world     -> terrain height + front lines (pure, no three.js scene code)
 *   src/render    -> WorldRenderer, AircraftVisual factory
 *   src/audio     -> AudioEngine
 *   src/campaign  -> CampaignService, quick-mission builder
 *   src/ui        -> screens, HUD
 *   src/game      -> app bootstrap, FlightSession, input, cameras
 */
import type { Camera, Object3D, Scene, Vector3 } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { DefenseLauncher } from './defense';
import type {
  RendererInfo,
  AircraftEntity,
  AircraftSpec,
  AircraftId,
  BalloonEntity,
  CrewStationId,
  Entity,
  FlightEnvironment,
  GameEvent,
  GameSettings,
  GroundTargetEntity,
  GraphicsQuality,
  GroundTargetType,
  Livery,
  MissionDefinition,
  MissionFlight,
  MissionResult,
  RealismSettings,
  Side,
  TimeOfDay,
  Weather,
} from './types';
import type {
  CareerPilot,
  DebriefReport,
  NewPilotOptions,
  PilotSummary,
  QuickMissionOptions,
  SquadronInfo,
  AceStanding,
} from './campaignTypes';

// ---------------------------------------------------------------------------
// Event bus (implemented in src/core/events.ts)
// ---------------------------------------------------------------------------

export type GameEventType = GameEvent['type'];
export type GameEventOf<T extends GameEventType> = Extract<GameEvent, { type: T }>;

export interface EventBus {
  emit(event: GameEvent): void;
  on<T extends GameEventType>(type: T, handler: (e: GameEventOf<T>) => void): () => void;
  onAny(handler: (e: GameEvent) => void): () => void;
}

// ---------------------------------------------------------------------------
// World query: read-only view of the live flight session for AI/combat/HUD.
// ---------------------------------------------------------------------------

export interface WorldQuery {
  /** Mission time in seconds. */
  readonly time: number;
  readonly date: string;
  readonly aircraft: readonly AircraftEntity[];
  readonly balloons: readonly BalloonEntity[];
  readonly groundTargets: readonly GroundTargetEntity[];
  getEntity(id: number): Entity | undefined;
  groundHeightAt(x: number, z: number): number;
  /** Which side holds the ground at (x, z) on the mission date. */
  sideOfFrontAt(x: number, z: number): Side;
  /** Mission flight definition by id (waypoints, task, escort target...). */
  getFlight(flightId: string): MissionFlight | undefined;
  readonly env: FlightEnvironment;
  /**
   * Unit vector toward the sun (world frame) for the mission's date and time of day
   * (src/world/sun.ts). Optional: test worlds may have no sun.
   */
  readonly sunDirection?: Vector3;
  /** Mission weather (cloud layer, visibility, wind). Optional. */
  readonly weather?: Weather;
  /**
   * 0..1 cloud density at a point at the current mission time: the same clouds the
   * renderer draws (src/world/clouds.ts). Optional: absent means no clouds.
   */
  cloudDensityAt?(x: number, y: number, z: number): number;
  /** Fraction of the line of sight between two points that gets through cloud (1 = clear). */
  cloudTransmittance?(from: Vector3, to: Vector3): number;
  /**
   * Centre (and core radius, m) of the nearest cloud big enough to hide in within
   * `maxR` m horizontally of `p`, or null. Under a solid overcast: the deck above/below.
   */
  nearestCloud?(p: Vector3, maxR: number): { position: Vector3; radius: number } | null;
}

// ---------------------------------------------------------------------------
// src/sim
// ---------------------------------------------------------------------------

export interface SimModule {
  /**
   * Build a fresh entity-ready flight state at the given start, trimmed at `massKg` when
   * airborne (default the spec's `massLoaded`; pass `effectiveMass` for an aircraft carrying
   * less than its full bomb load).
   */
  createFlightState(
    spec: AircraftSpec,
    start: { x: number; z: number; altitude: number; heading: number; airspeed: number },
    env: FlightEnvironment,
    onGround: boolean,
    massKg?: number,
  ): AircraftEntity['state'];
  /** Advance one aircraft's rigid-body flight model by dt (fixed step, <= 1/60 s). */
  stepFlight(ac: AircraftEntity, env: FlightEnvironment, realism: RealismSettings, dt: number): void;
}

/** A live bullet, exposed read-only for tracer rendering. */
export interface BulletView {
  readonly position: Vector3;
  readonly velocity: Vector3;
  readonly tracer: boolean;
  readonly side: Side;
  readonly age: number;
}

/** A falling bomb, exposed read-only for rendering (bombers wave; see docs/sim.md "Bombs"). */
export interface BombView {
  readonly position: Vector3;
  readonly velocity: Vector3;
  /** Index into the releasing aircraft's `spec.bombs`. */
  readonly storeIndex: number;
  readonly massKg: number;
  /** The aircraft that released it. */
  readonly shooterId: number;
  readonly side: Side;
  /** Seconds since release. */
  readonly age: number;
}

export interface CombatSystem {
  readonly bullets: readonly BulletView[];
  /** Bombs in flight (optional: absent means the system carries none). */
  readonly bombs?: readonly BombView[];
  /** Fire guns per controls, move bullets, resolve hits/damage/jams/collisions, emit events. */
  update(world: WorldQuery, dt: number): void;
  /** Flak/AA bursts owned by combat too (ground AA guns fire at enemies in range). */
}

// ---------------------------------------------------------------------------
// src/ai
// ---------------------------------------------------------------------------

export type WingmanCommand = 'attack-my-target' | 'engage-at-will' | 'form-up' | 'cover-me' | 'return-home';

export interface AIController {
  readonly entityId: number;
  /** Write self.controls for this frame. Called at the sim rate or lower. */
  update(self: AircraftEntity, world: WorldQuery, dt: number): void;
  command(cmd: WingmanCommand, targetId?: number): void;
  /** Short state label for debug overlay: "pursue #4", "evade", "rtb"... */
  readonly debugState: string;
}

// ---------------------------------------------------------------------------
// src/render
// ---------------------------------------------------------------------------

export interface WorldRenderer {
  readonly scene: Scene;
  /** three's WebGPURenderer: native WebGPU or its WebGL 2 fallback (src/render/gpuRenderer.ts). */
  readonly renderer: WebGPURenderer;
  /** Which backend and depth buffer it runs on (optional; for flight reports). */
  readonly info?: RendererInfo;
  /**
   * Called once if the graphics device or WebGL context is lost (optional). Nothing is drawn after
   * that: three can't restore either backend, so a flight ends or starts a new renderer.
   */
  onDeviceLost?: ((message: string) => void) | null;
  /** True once the graphics device or context is lost (optional): a loss before onDeviceLost was set shows here too. */
  readonly lost?: boolean;
  /** Recommended camera clip planes (optional; defaults 0.2 / 60000). */
  readonly near?: number;
  readonly far?: number;
  /** Resolves once terrain around the last update() camera has streamed in (optional). */
  whenReady?(): Promise<void>;
  /**
   * Draw everything in `scene` once, so no shader is compiled mid-flight (optional). Call it last
   * behind the loading screen, whether or not whenReady() came in time.
   */
  prewarm?(camera: Camera): void | Promise<void>;
  /** Swap a ground-target visual to its wrecked state (optional). */
  setGroundTargetDestroyed?(obj: Object3D): void;
  /** Configure sky/sun/fog/clouds for date & weather. */
  setEnvironment(date: string, timeOfDay: TimeOfDay, weather: Weather): void;
  /**
   * Stream terrain tiles and update effects around the camera. `bombs` (optional): the
   * combat system's bombs in flight (`CombatSystem.bombs`), drawn as they fall. `cameraMoved`
   * (optional): the camera moves while time stands still (photo mode, a paused replay), so tracers
   * are drawn without the eye's persistence; an ordinary pause leaves it false.
   */
  update(
    dt: number,
    camera: Camera,
    world: WorldQuery,
    bullets: readonly BulletView[],
    bombs?: readonly BombView[],
    cameraMoved?: boolean,
  ): void;
  /** Feed game events to the effects system (explosions, smoke, hits, flak). */
  handleEvent(e: GameEvent): void;
  /**
   * Take away every effect in flight and on the ground: smoke, fire, flashes, tracers' trails and
   * bomb craters (optional). A replay that jumps calls it, so nothing from the time it left is left;
   * `keepCraters` (a jump forward) keeps the craters already made, which the new time still has.
   */
  clearEffects?(keepCraters?: boolean): void;
  /**
   * Seconds of flight in each second of `update`'s dt (optional; 1 until told): the flight's time compression. The
   * effects take a step longer than the fastest aircraft flies in that time for a jump, not flight, and lay no trail
   * over it.
   */
  setTimeScale?(scale: number): void;
  render(camera: Camera): void;
  /**
   * Display-space post effects applied by render() (optional; absent or null when the
   * preset has none). Diagnostics that judge the scene itself, such as pixel sampling,
   * turn `enabled` off for their frame: grain and vignette vary every pixel.
   */
  readonly post?: { enabled: boolean } | null;
  resize(width: number, height: number): void;
  /** Visuals for balloons and ground targets. */
  createBalloonVisual(b: BalloonEntity): Object3D;
  createGroundTargetVisual(type: GroundTargetType, side: Side): Object3D;
  dispose(): void;
}

export interface AircraftVisual {
  readonly object: Object3D;
  /** Pilot eye point in body frame (metres), for the cockpit camera. */
  readonly eyePoint: Vector3;
  /**
   * Eye points of the other crew stations (body frame), from the model's `EyePoint_<id>`
   * empties. A station missing here falls back to `CrewStation.eye`, then to the default
   * in src/data/crew.ts.
   */
  readonly stationEyes?: ReadonlyMap<CrewStationId, Vector3>;
  /** Swing a station's gun ring and barrels to point along `aimBody` (body-frame unit vector). */
  setStationAim?(station: CrewStationId, aimBody: Vector3): void;
  /** Put a station's guns back to that station's own rest pose (an aft gun rests facing aft). */
  stowStation?(station: CrewStationId): void;
  /**
   * The camera is at this crew station's eye (null: at none): hide the figure of the crew
   * member who works it, as `setCockpitView` hides the pilot. Other figures stay visible.
   */
  setStationView?(station: CrewStationId | null): void;
  /** Sync transform, propeller spin, control surfaces, damage decals, smoke emitters. */
  update(ac: AircraftEntity, dt: number): void;
  /** When true: show the 3D cockpit + instruments, hide the pilot head/parts that clip the camera. */
  setCockpitView(enabled: boolean): void;
  dispose(): void;
}

/** Quality is optional for existing adapters; the renderer's compatibility finish is high. */
export type AircraftVisualFactory = (spec: AircraftSpec, livery: Livery, quality?: GraphicsQuality) => Promise<AircraftVisual>;

// ---------------------------------------------------------------------------
// src/audio
// ---------------------------------------------------------------------------

export type MusicCue = 'menu' | 'briefing' | 'flight' | 'victory' | 'defeat' | 'medal' | 'none';

export interface AudioEngine {
  /** Must be called from a user gesture (browser autoplay policy). */
  resume(): Promise<void>;
  setVolumes(master: number, music: number, effects: number): void;
  playMusic(cue: MusicCue): void;
  playUi(sound: 'click' | 'hover' | 'confirm' | 'back' | 'typewriter' | 'stamp'): void;
  /** Render every flight sound ahead of time (behind the loading screen), so none is made mid-flight. */
  warmUp?(): Promise<void>;
  /** Called every frame in flight. listener = active camera. */
  updateFlight(listener: Camera, player: AircraftEntity | null, world: WorldQuery, dt: number, cockpitView: boolean): void;
  /** The bullets in flight, every frame after updateFlight: the enemy's are heard going past the listener. */
  updateBullets?(bullets: readonly BulletView[]): void;
  handleEvent(e: GameEvent, listenerPos: Vector3): void;
  /** Fall silent: stop all in-flight loops (engine drones, wind) and the one-shots still to be heard. */
  stopFlight(): void;
}

// ---------------------------------------------------------------------------
// src/campaign
// ---------------------------------------------------------------------------

export interface CampaignService {
  listPilots(): PilotSummary[];
  createPilot(opts: NewPilotOptions): CareerPilot;
  loadPilot(id: string): CareerPilot | null;
  savePilot(p: CareerPilot): void;
  deletePilot(id: string): void;
  /** Squadrons the nation fielded on the date (for pilot creation / transfer). */
  squadronsFor(nation: CareerPilot['nation'], date: string): SquadronInfo[];
  getSquadron(id: string): SquadronInfo | undefined;
  /** Aircraft the pilot's squadron can offer on the current date (first = standard issue). */
  availableAircraft(p: CareerPilot): AircraftId[];
  /** Build the next mission for this pilot. Deterministic for a given pilot state. */
  generateMission(p: CareerPilot, aircraftChoice?: AircraftId): MissionDefinition;
  /** Discharge a pilot from hospital (status -> active). The debrief already advanced the date past the stay. */
  returnToDuty(p: CareerPilot): void;
  /** Apply a result: confirm claims, promotions, medals, wounds, date advance. Mutates & saves p. */
  applyMissionResult(p: CareerPilot, mission: MissionDefinition, result: MissionResult): DebriefReport;
  /** Leaderboard of historical aces + the player on the pilot's current date. */
  aceStandings(p: CareerPilot): AceStanding[];
  /** Quick / single mission builder (not recorded in a career). */
  buildQuickMission(opts: QuickMissionOptions): MissionDefinition;
}

// ---------------------------------------------------------------------------
// src/game — the flight session contract used by the UI
// ---------------------------------------------------------------------------

export interface FlightLauncher {
  /** Mount a flight in the container and resolve with the result when it ends. */
  fly(mission: MissionDefinition, settings: GameSettings, container: HTMLElement): Promise<MissionResult>;
  /** The last flight that ended, on tape (optional: tools without it offer no replay). */
  readonly replay?: ReplayLauncher;
}

/** Watching the last flight again (src/game/replay). */
export interface ReplayLauncher {
  /** Is there a flight to watch? */
  available(): boolean;
  /** Mount the replay in the container; resolves when the player leaves it. */
  watch(settings: GameSettings, container: HTMLElement): Promise<void>;
}

/** Service locator handed to UI screens. */
export interface GameServices {
  readonly campaign: CampaignService;
  readonly audio: AudioEngine;
  readonly launcher: FlightLauncher;
  /** Optional for flight-only tooling; the production app always supplies it. */
  readonly defense?: DefenseLauncher;
  getSettings(): GameSettings;
  saveSettings(s: GameSettings): void;
}
