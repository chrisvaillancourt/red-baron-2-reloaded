/**
 * FlightSession: the in-flight loop. Builds the world from a mission,
 * composes sim/combat/AI/render/audio/HUD from `GameModules`, runs a fixed
 * 120 Hz simulation (AI at 30 Hz) with time compression and pause, and
 * resolves a MissionResult when the flight ends.
 */
import { Vector3, type PerspectiveCamera } from 'three';
import { createEventBus } from '../core/events';
import type { AircraftVisual, AudioEngine, CombatSystem, EventBus, FlightLauncher, GameServices, WorldRenderer } from '../core/interfaces';
import type { AircraftEntity, CrewStationId, GameEvent, GameSettings, MissionDefinition, MissionResult } from '../core/types';
import { crewStations } from '../data/crew';
import { PlayerCrew } from './playerCrew';
import { getAerodrome } from '../data/aerodromes';
import { CameraRig, type CameraMode } from './cameras';
import { RenderInterpolator } from './renderInterp';
import { advanceWaypoint, buildHudView } from './hudView';
import type { EdgeAction } from './actions';
import { InputManager } from './input';
import { stickButtons } from './stickButtons';
import { getActiveDefense } from './activeDefense';
import type { MissionDirector } from './missionDirector';
import type { GameModules } from './moduleTypes';
import type { Hud } from '../ui/hud/types';
import { buildMapView } from './mapView';
import { createTouchControls } from '../ui/touchControls';
import { connectedPad } from '../ui/gamepad';
import type { TouchControls } from './touchInput';
import { pilotGTolerance } from '../sim';
import { stepGEffect } from './gEffect';
import { TimeCompression } from './timeCompression';
import { FlightAudio } from './flightAudio';
import { eventMessage } from './flightMessages';
import { FlightScene, loadAircraftVisuals } from './flightScene';
import { PixelSampler, type PixelStats } from './pixelSampler';
import { viewCommand } from './viewCommands';
import { WingmanOrders } from './wingmanOrders';
import { FlightRecorder } from './flightRecorder';
import { lastTape, startTaping, type FlightTaping } from './replay/lastTape';
import { ReplaySession } from './replay/replaySession';
import { livePhotoFocus, openLivePhoto } from './replay/livePhoto';
import type { PhotoMode } from './replay/photoMode';
import { findBattery, flightDisplay, type Battery } from './flightDisplay';
import { PlayerAwareness } from './playerAwareness';
import { SimCore, SIM_HZ } from './simCore';
import type { SessionWorld } from './world';
import { getErrorOverlay, showFlightInterrupted } from './errorOverlay';
import { bindFlightController, ControllerHint } from './flightController';
import { markErrorReported } from '../core/flightErrors';
import { getActiveFlight, setActiveFlight } from './activeFlight';
import { RendererRecovery } from './rendererRecovery';

const MAX_FRAME_DT = 0.1;
const DEFAULT_EYE = new Vector3(0, 1, 0);
const START_HINT = 'Mouse to steer · Space fire · +/− throttle · F1–F5 views · P padlock · O orders · M map · Esc menu';
/** Added to the start hint in an aircraft with more than one crew station. */
const CREW_HINT = ' · C/V crew seat · F pilot';
const _eye = new Vector3();

export interface SessionDebug {
  readonly time: number;
  readonly timeScale: number;
  readonly paused: boolean;
  readonly cameraMode: CameraMode;
  /** The player's crew station ('pilot' unless he took a gun or the bombsight). */
  readonly station: CrewStationId;
  readonly player: AircraftEntity | null;
  readonly world: SessionWorld;
  readonly frames: number;
  /** Resolves after the next rendered frame with canvas pixel statistics. */
  samplePixels(): Promise<PixelStats>;
  command(action: EdgeAction): void;
  endFlight(): boolean;
  abandon(): void;
  /** QA hooks (polish-flight): camera rig, aircraft visuals, silent sim freeze. */
  readonly rig: CameraRig;
  readonly visuals: Map<number, AircraftVisual>;
  freeze(frozen: boolean): void;
  /** Photo mode's camera while it is open (QA). */
  readonly photoCamera: PerspectiveCamera | null;
  /** AI behaviour label of an aircraft ("formation", "engage #4"...), for tests. */
  aiState(id: number): string | undefined;
  /** Test hook: set the player down, stopped, on the home aerodrome (to exercise landing rules). */
  placeAtHome(): boolean;
  /**
   * Robustness hooks: lose the graphics device or WebGL context. The flight builds a new renderer; with
   * `recoverable` false that fails too, as when no graphics device is left. Throw inside the next frame.
   */
  simulateContextLoss(recoverable: boolean, opts?: { loseNext?: number }): void;
  /** New renderers this flight has started after losing its graphics device. */
  readonly rendererStarts: number;
  throwNextFrame(message: string): void;
}

declare global {
  interface Window {
    __rb2?: { session: SessionDebug | null; services?: GameServices };
  }
}

const PAD_LOST = 'The controller disconnected. Reconnect it, or carry on with the keyboard and mouse.';
/** How long a new renderer may take to start after the graphics device is lost. */
const CONTEXT_RESTORE_TIMEOUT_MS = 8000;
/** How long the terrain around the aircraft may take to stream into a new renderer. */
export const RECOVER_TERRAIN_MS = 6000;
/** New renderers one flight may start after losing its graphics device; another loss then ends the flight. */
const MAX_RENDERER_STARTS = 4;

/** Lose `r`'s graphics device or WebGL context, as the browser would (test hooks). */
function loseDevice(r: WorldRenderer): void {
  const backend = r.renderer.backend as { gl?: WebGL2RenderingContext; device?: { destroy(): void } };
  const ext = backend.gl?.getExtension('WEBGL_lose_context');
  if (ext) {
    ext.loseContext();
    return;
  }
  // three ignores a device lost to destroy(), so report this one as a real loss would be.
  r.renderer.onDeviceLost({ api: 'WebGPU', message: 'simulated', reason: null, originalEvent: null });
  backend.device?.destroy();
}

export function createFlightLauncher(modules: GameModules, audio: AudioEngine): FlightLauncher {
  return {
    fly(mission, settings, container) {
      if (getActiveDefense()) return Promise.reject(new Error('Another combat session is active'));
      const session = new FlightSession(modules, audio, mission, settings, container);
      return session.run();
    },
    replay: {
      available: () => lastTape() !== null,
      watch(settings, container) {
        const tape = lastTape();
        if (!tape) return Promise.reject(new Error('No flight to watch'));
        return new ReplaySession(modules, audio, tape, settings, container).run();
      },
    },
  };
}

export class FlightSession {
  private bus: EventBus = createEventBus();
  private core!: SimCore;
  /** Statistics for the debrief's flight report (MissionResult.telemetry). */
  private recorder: FlightRecorder | null = null;
  /** The flight on tape, for the replay (src/game/replay). */
  private taping: FlightTaping | null = null;
  private battery: Battery | null = null;
  private world!: SessionWorld;
  private renderer!: WorldRenderer;
  private combat!: CombatSystem;
  private director!: MissionDirector;
  private hud!: Hud;
  private input!: InputManager;
  private touch: TouchControls | null = null;
  /** Clears this session's HUD controller options (set once the flight is ready). */
  private unbindController: (() => void) | null = null;
  private readonly controllerHint = new ControllerHint();
  private touchCapable = false;
  private touchActive = false;
  private touchCapture = false;
  private rig!: CameraRig;
  private crew!: PlayerCrew;
  private mapOpen = false;
  private mapRedrawAt = 0;
  private waypointIndex = 0;
  private readonly orders = new WingmanOrders({
    hud: () => this.hud,
    hasPlayer: () => this.world.player !== null,
    wingmen: () => this.core.playerWingmen(),
    target: () => this.rig.targetId ?? this.rig.padlockId ?? undefined,
    send: (command, target) => this.core.orderWingmen(command, target),
    radio: (from, text) => this.bus.emit({ type: 'radio', from, text }),
  });
  private scene: FlightScene | null = null;
  /** Photo mode over the paused flight, while it is open. */
  private photo: PhotoMode | null = null;
  private interp = new RenderInterpolator();
  private root!: HTMLDivElement;
  private canvas!: HTMLCanvasElement;
  private raf = 0;
  /** Set when setup is done and the first frame is scheduled (errors after this interrupt a flight). */
  private started = false;
  private lastT = 0;
  private accumulator = 0;
  private readonly compression = new TimeCompression({
    world: () => this.world,
    nearestEnemyAir: () => this.director.nearestEnemyDistance(),
    message: (text) => this.hud.showMessage(text),
  });
  private readonly awareness = new PlayerAwareness();
  private paused = false;
  private hudVisible = true;
  private gEffect = 0;
  private frames = 0;
  private readonly pixels = new PixelSampler();
  private unsubs: (() => void)[] = [];
  private resolve!: (r: MissionResult) => void;
  private reject!: (e: unknown) => void;
  private finished = false;
  private onResize = () => this.resize();
  private onVisibility = () => {
    if (document.hidden) this.interruptTouch();
    else this.lastT = performance.now(); // nothing is drawn in a hidden tab: that is not a late frame
  };
  private onBlur = () => this.interruptTouch();
  private onMapKey = (event: KeyboardEvent) => {
    // The map holds touch-capable flights, but has no modal keyboard handler.
    if ((!this.touchCapable && !this.touchActive) || !this.canCloseMap || event.repeat) return;
    const bindings = this.settings.controls.keyBindings;
    if (!bindings.map?.includes(event.code) && !bindings.pause?.includes(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    this.touchCommand('pause');
  };
  private contextLost = false;
  private throwOnNextFrame: string | null = null;
  private readonly audio: FlightAudio;
  /**
   * The graphics device (WebGPU) or WebGL context is gone, and three restores neither. The flight holds still
   * with a message while a new renderer and world are built on a new canvas (recoverRenderer), and ends only
   * if that fails.
   */
  private onContextLost = () => {
    if (this.finished || this.contextLost) return;
    this.contextLost = true;
    // Photo mode draws with the renderer that is gone: back to the pause card, which waits for the new one.
    if (this.photo) this.closePhoto();
    this.cancelInputs();
    if (this.input) this.input.enabled = false;
    if (this.touch) this.updateTouch();
    this.hud?.showMessage('Graphics device reset: restoring…', { kind: 'warning', duration: 4 });
    // Before take-off, setup() recovers once its loading work is done (the camera and aircraft exist then).
    if (this.started) void this.recoverRenderer();
  };
  /** Test hooks: how many of the next renderer starts fail (no graphics device left), or lose their device at once. */
  private refuseStarts = 0;
  private loseStarts = 0;
  /** Set when the flight ended because no renderer could be brought back (MissionResult.graphicsLost). */
  private graphicsLost = false;
  private recovery: RendererRecovery | null = null;

  /**
   * Replace the lost renderer (rendererRecovery.ts): a new canvas beneath the input surface, a new world renderer from
   * the same mission, the same aircraft visuals, terrain streamed in and every pipeline built again, then the flight
   * goes on. If that can't be done, the flight ends there with its result (endForGraphics).
   */
  private async recoverRenderer(): Promise<boolean> {
    const { mission, settings } = this;
    this.recovery ??= new RendererRecovery(
      {
        surface: this.canvas,
        ended: () => this.finished,
        start: (canvas) => {
          if (this.refuseStarts > 0) {
            this.refuseStarts--;
            return Promise.reject(new Error('simulated: no graphics device left'));
          }
          const started = this.modules.createWorldRenderer(canvas, { quality: settings.graphics, date: mission.date });
          if (this.loseStarts <= 0) return started;
          this.loseStarts--;
          // On the next frame: while the new renderer streams the terrain in and builds its pipelines.
          return started.then((r) => (requestAnimationFrame(() => loseDevice(r)), r));
        },
        adopt: (next) => {
          next.setEnvironment(mission.date, mission.timeOfDay, mission.weather);
          // The old renderer first, while the aircraft are in its scene, so none of their resources keeps it alive.
          const old = this.renderer;
          old.onDeviceLost = null;
          old.dispose();
          this.renderer = next;
          this.scene?.rebind(next);
          this.resize();
        },
        prepare: (next) => this.streamAndPrewarm(next, RECOVER_TERRAIN_MS),
      },
      { timeoutMs: CONTEXT_RESTORE_TIMEOUT_MS, maxStarts: MAX_RENDERER_STARTS },
    );
    let next: WorldRenderer | null;
    try {
      next = await this.recovery.recover();
    } catch (e) {
      console.error('[flight] renderer recovery failed', e);
      if (this.started) this.endForGraphics();
      return false;
    }
    if (!next || this.finished) return false;
    next.onDeviceLost = this.onContextLost;
    this.contextLost = false;
    this.lastT = performance.now();
    if (this.input) this.input.enabled = !this.inputCaptured;
    if (this.touch) this.updateTouch();
    if (this.started) this.hud?.showMessage('Graphics restored.', { kind: 'info', duration: 2 });
    return true;
  }

  /**
   * Stream the terrain around the camera into `renderer` (up to `ms`) and build every pipeline. A lost device
   * stops both: the caller sees `renderer.lost`.
   */
  private async streamAndPrewarm(renderer: WorldRenderer, ms: number): Promise<void> {
    const cam = this.rig.camera;
    let ready = !renderer.whenReady;
    void renderer.whenReady?.().then(() => (ready = true));
    const deadline = performance.now() + ms;
    while (!ready && !this.finished && !renderer.lost && performance.now() < deadline) {
      renderer.update(0, cam, this.world, []);
      renderer.render(cam);
      await new Promise((r) => requestAnimationFrame(r));
    }
    // After the wait, not as part of it: if the terrain is late, this still happens before take-off.
    if (!this.finished && !renderer.lost) await renderer.prewarm?.(cam);
  }

  /**
   * No renderer could be brought back: the flight ends there, as if the player had ended it (a safe end where
   * "End flight" would be one, otherwise an abandon), with its debrief, its career entry and every victory scored.
   */
  private endForGraphics(): void {
    if (this.finished) return;
    this.graphicsLost = true;
    if (!this.director.requestEndFlight()) this.director.abort();
    this.finish();
  }

  constructor(
    private readonly modules: GameModules,
    audio: AudioEngine,
    private readonly mission: MissionDefinition,
    private readonly settings: GameSettings,
    private readonly container: HTMLElement,
  ) {
    this.audio = new FlightAudio(audio);
  }

  run(): Promise<MissionResult> {
    return new Promise<MissionResult>((resolve, reject) => {
      getActiveFlight()?.abort(new Error('A new flight replaced this one'), true);
      setActiveFlight(this);
      this.resolve = resolve;
      this.reject = reject;
      this.setup().catch((e) => this.fail(e));
    });
  }

  private async setup(): Promise<void> {
    const { modules, mission, settings } = this;
    this.root = document.createElement('div');
    this.root.className = 'rb-flight';
    this.root.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#000';
    this.container.appendChild(this.root);
    const loading = document.createElement('div');
    loading.textContent = 'Preparing aircraft…';
    loading.style.cssText =
      'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#efe6cf;font:18px Georgia,serif';
    this.root.appendChild(loading);
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none';
    this.canvas.tabIndex = 0;
    this.root.appendChild(this.canvas);

    this.core = new SimCore(modules, mission, () => settings.realism, { bus: this.bus });
    void findBattery().then((battery) => (this.battery = battery));
    this.recorder = new FlightRecorder(this.core, { playerKnows: (id) => this.awareness.knows(id, this.world.time) });
    this.taping = startTaping(this.core);
    this.world = this.core.world;
    this.combat = this.core.combat;
    this.director = this.core.director;
    // Starting the renderer is asynchronous: a flight canceled meanwhile releases it here, since
    // teardown() ran before there was one to release.
    const renderer = await modules.createWorldRenderer(this.canvas, { quality: settings.graphics, date: mission.date });
    if (this.finished) {
      renderer.dispose();
      return;
    }
    this.renderer = renderer;
    renderer.onDeviceLost = this.onContextLost;
    if (renderer.lost) this.onContextLost();
    this.renderer.setEnvironment(mission.date, mission.timeOfDay, mission.weather);
    this.hud = modules.createHud(this.root, settings);

    const visuals = await loadAircraftVisuals(modules, this.world, settings.graphics);
    if (this.finished) return;
    this.scene = new FlightScene(this.renderer, this.world, visuals);
    this.scene.populate();

    // Camera, input, overlays.
    this.rig = new CameraRig(settings.fov, 1, this.renderer.near, this.renderer.far);
    // Inherit the pad that owned menu navigation, so a lower-index pad cannot take the flight.
    this.input = new InputManager(
      this.canvas,
      () => this.settings.controls,
      () => this.world,
      () => this.settings.realism.flightModel,
      connectedPad(),
    );
    this.input.attach();
    const player = this.world.player;
    this.crew = new PlayerCrew({
      core: this.core,
      rig: this.rig,
      input: this.input,
      message: (text) => this.hud.showMessage(text, { duration: 4 }),
      bindings: () => this.settings.controls.keyBindings,
      visual: () => (this.world.player ? this.scene?.visuals.get(this.world.player.id) : undefined),
    });
    if (player) {
      this.input.setThrottle(player.controls.throttle);
      this.input.resetAim(player);
      this.crew.start();
    } else {
      this.rig.setMode('chase');
    }
    this.touchCapable = navigator.maxTouchPoints > 0 || window.matchMedia('(any-pointer: coarse)').matches;
    this.touchActive = this.touchCapable;
    this.input.touchActive = this.touchActive;
    this.touch = createTouchControls(this.root, {
      state: (change) => this.input.setTouchState(change),
      throttle: (value) => {
        if (!this.inputCaptured) this.input.setThrottle(value);
      },
      command: (action) => this.touchCommand(action),
      cancel: () => {
        if (this.touchActive) {
          this.input.cancelTransientInput();
          this.crew.cancelInput();
        }
      },
      gesture: this.audio.resume,
      capture: (open) => {
        this.touchCapture = open;
        this.input.enabled = !this.inputCaptured;
        if (!open && !this.inputCaptured) this.canvas.focus();
      },
      active: (active) => {
        this.cancelInputs();
        this.touchActive = active;
        this.input.touchActive = active;
        if (!this.inputCaptured) this.canvas.focus();
      },
    });
    this.updateTouch();
    // Event fan-out.
    this.unsubs.push(this.bus.onAny((e) => this.onEvent(e)));
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('keydown', this.onMapKey, true);
    this.resize();
    // Everything first used in flight is made now, behind the loading screen: the cockpit's
    // gauges, every sound, and (once the terrain is in) every shader.
    if (player) this.scene.visuals.get(player.id)?.setCockpitView(this.rig.inPilotCockpit && !this.crew.atGun);
    const sounds = this.audio.warmUp();
    await this.warmUpTerrain(loading);
    await sounds;
    if (this.finished) return;
    // Lost while loading: a new renderer now, behind the loading screen, or a clean end (nothing was flown yet).
    if (this.contextLost && !(await this.recoverRenderer())) {
      if (!this.finished) this.fail(new Error('The graphics device was lost and did not recover.'));
      return;
    }
    loading.remove();
    this.canvas.focus();

    window.__rb2 = { ...window.__rb2, session: this.debugHandle() };
    this.unbindController = bindFlightController({
      hud: this.hud,
      owner: () => this.input.gamepadOwner,
      dispatch: (action) => this.controllerAction(action),
      foregroundOverlay: getErrorOverlay,
      mapCapturesInput: () => this.mapCaptures,
    });
    this.bus.emit({
      type: 'radio',
      from: '',
      text: `${mission.title}. ${this.touchActive ? 'Menu opens flight actions and the map.' : 'Esc for the menu, M for the map.'}`,
    });
    this.lastT = performance.now();
    this.started = true;
    this.raf = requestAnimationFrame(this.frame);
  }

  private debugHandle(): SessionDebug {
    const self = this;
    const { visuals } = this.scene!;
    return {
      get time() {
        return self.world.time;
      },
      get timeScale() {
        return self.compression.scale;
      },
      get paused() {
        return self.paused;
      },
      get cameraMode() {
        return self.rig.mode;
      },
      get station() {
        return self.core.playerStation;
      },
      get player() {
        return self.world.player;
      },
      get world() {
        return self.world;
      },
      get frames() {
        return self.frames;
      },
      samplePixels: () => self.pixels.request(),
      command: (a) => self.handleCommands([a]),
      endFlight: () => self.director.requestEndFlight(),
      abandon: () => self.director.abort(),
      get rig() {
        return self.rig;
      },
      visuals,
      freeze: (f: boolean) => {
        self.paused = f;
      },
      get photoCamera() {
        return self.photo?.cameras.camera ?? null;
      },
      aiState: (id) => self.core.ai.get(id)?.debugState,
      placeAtHome: () => self.placeAtHome(),
      simulateContextLoss: (recoverable, opts) => {
        self.refuseStarts = recoverable ? 0 : MAX_RENDERER_STARTS;
        self.loseStarts = opts?.loseNext ?? 0;
        loseDevice(self.renderer);
      },
      get rendererStarts() {
        return self.recovery?.starts ?? 0;
      },
      throwNextFrame: (message) => {
        self.throwOnNextFrame = message;
      },
    };
  }

  private viewSize(): { width: number; height: number } {
    return { width: this.root.clientWidth || window.innerWidth, height: this.root.clientHeight || window.innerHeight };
  }

  private resize(): void {
    this.cancelInputs();
    const { width, height } = this.viewSize();
    this.renderer.resize(width, height);
    this.rig.setAspect(width / Math.max(1, height));
    this.photo?.setAspect(width / Math.max(1, height));
  }

  private get flightHeld(): boolean {
    return this.paused || this.touchCapture || ((this.touchCapable || this.touchActive) && (this.mapOpen || document.hidden));
  }

  private get inputCaptured(): boolean {
    return (
      this.hud.menuOpen ||
      this.touchCapture ||
      this.contextLost ||
      ((this.touchCapable || this.touchActive) && (this.mapOpen || document.hidden))
    );
  }

  /** A touch-capable flight holds still under the map; a desktop pilot flies on under it. */
  private get mapCaptures(): boolean {
    return this.touchCapable || this.touchActive;
  }

  private get canCloseMap(): boolean {
    return this.mapOpen && !this.hud.menuOpen && !this.touchCapture && !this.contextLost && !document.hidden;
  }

  private cancelInputs(): void {
    this.touch?.cancel();
    this.input?.cancelTransientInput();
    this.crew?.cancelInput();
  }

  private interruptTouch(): void {
    if ((!this.touchCapable && !this.touchActive) || !this.started || this.finished) return;
    this.cancelInputs();
    this.setPaused(true);
    this.lastT = performance.now();
    this.audio.pause();
  }

  private updateTouch(): void {
    const player = this.world.player;
    this.touch?.update({
      active: !this.finished,
      blocked: this.mapOpen || this.hud.menuOpen || document.hidden || this.contextLost,
      throttle: this.input.throttleValue,
      stationLabel: this.crew.station?.label ?? 'Pilot',
      hasCrew: !!player && crewStations(player.spec).length > 1,
      hasBombs: !!player?.bombs?.length,
    });
  }

  private touchCommand(action: EdgeAction): void {
    if (this.finished || this.contextLost || document.hidden) return;
    if (action === 'pause' && (this.mapOpen || this.hud.menuOpen)) {
      this.mapOpen = false;
      this.hud.showMap(null);
      this.orders.closeCard();
      this.hud.hideEndFlightPrompt();
      this.setPaused(false);
    } else if (!this.mapOpen && !this.hud.menuOpen) {
      this.input.queueCommand(action);
    }
    this.updateTouch();
  }

  /**
   * A command from the HUD's controller menus: the Flight actions card (which closed itself
   * and leaves resuming to us) or B on the map. It joins the touch/keyboard edge path, so
   * the next frame's handleCommands runs it exactly once.
   */
  private controllerAction(action: EdgeAction): void {
    if (this.finished || this.contextLost) return;
    // Resume first: a Flight actions choice made over an open map must not leave the
    // flight paused with no card.
    if (this.paused) {
      this.audio.resume();
      this.setPaused(false);
    }
    if (action === 'map' && this.mapOpen) {
      // Map close bypasses input capture, as the View button's edge does (handleCommands).
      if (this.canCloseMap) this.handleCommands(['map']);
      this.updateTouch();
      return;
    }
    this.input.queueCommand(action);
    this.updateTouch();
  }

  /** Pause/resume the simulation; `menu` shows the HUD pause card while paused, with the `reason` if the player didn't ask for it. */
  private setPaused(p: boolean, menu = true, reason?: string): void {
    // Anything that pauses again or resumes (focus lost, the pause key, the card) ends photo mode.
    this.dropPhoto();
    this.cancelInputs();
    this.paused = p;
    if (p && document.pointerLockElement) document.exitPointerLock?.();
    if (!p) {
      this.hud.hidePauseMenu();
      this.hud.setVisible(this.hudVisible);
      this.input.enabled = !this.inputCaptured;
      this.canvas.focus();
      return;
    }
    this.input.enabled = false;
    this.hud.setVisible(true);
    if (!menu) return;
    this.hud.showPauseMenu({
      reason,
      onResume: () => {
        this.audio.resume();
        this.setPaused(false);
      },
      onEndFlight: () => this.promptEndFlight(true),
      onPhotoMode: livePhotoFocus(this.world) ? () => this.openPhoto() : undefined,
      onQuit: () => {
        this.director.abort();
        this.setPaused(false);
      },
    });
  }

  /** From the pause card: the flight stays paused, the HUD goes, and photo mode has the screen. */
  private openPhoto(): void {
    if (this.finished) return;
    // No picture to take until the graphics are back, and the card closed when this was chosen: show it again.
    if (this.contextLost) return this.setPaused(true);
    this.dropPhoto(); // one at most
    this.photo = openLivePhoto({
      root: this.root,
      canvas: this.canvas,
      renderer: this.renderer,
      world: this.world,
      combat: this.combat,
      camera: this.rig.camera,
      pad: () => this.input.getGamepad(),
      gamepadEnabled: () => this.settings.controls.gamepadEnabled,
      onLeave: () => this.closePhoto(),
    });
    if (!this.photo) return this.setPaused(true);
    // Seen from outside: the whole aircraft, not the cockpit (the next flight frame puts the view back).
    const vis = this.scene?.visuals.get(this.world.player!.id);
    vis?.setCockpitView(false);
    if (vis) vis.object.visible = true;
    this.hud.setVisible(false);
    this.touch?.update({ active: false, blocked: true, throttle: 0, stationLabel: '', hasCrew: false, hasBombs: false });
    // The world stands still, and so does its sound (the pause card's frames bring it back).
    this.audio.pause();
  }

  /** Back from photo mode to the pause card, at the same moment. */
  private closePhoto(): void {
    this.dropPhoto();
    this.lastT = performance.now();
    this.setPaused(true);
  }

  private dropPhoto(): void {
    const photo = this.photo;
    this.photo = null;
    photo?.dispose();
  }

  private photoFrame(now: number): void {
    const dt = Math.min(MAX_FRAME_DT, Math.max(0, (now - this.lastT) / 1000));
    this.lastT = now;
    const cam = this.photo!.frame(dt);
    this.renderer.update(0, cam, this.world, this.combat.bullets, this.combat.bombs, true);
    this.renderer.render(cam);
  }

  /**
   * "End flight" (N or pause menu): confirm with the HUD card. Safe ends are
   * recorded as returned; unsafe ends are an abandon (captured if over enemy lines).
   */
  private promptEndFlight(fromPause = false): void {
    const r = this.director.canEndFlight();
    this.setPaused(true, false);
    this.hud.showEndFlightPrompt({
      safe: r.ok,
      reason: r.reason,
      onConfirm: () => {
        if (!this.director.requestEndFlight()) this.director.abort();
        this.setPaused(false);
      },
      onCancel: () => (fromPause ? this.setPaused(true) : this.setPaused(false)),
    });
  }

  /** Debug/test hook: park the player on the home aerodrome's strip, stopped. */
  private placeAtHome(): boolean {
    const p = this.world.player;
    const home = getAerodrome(this.mission.homeAerodromeId);
    if (!p || !home || p.outcome !== null) return false;
    const heading = (home.runwayHeadingDeg * Math.PI) / 180;
    const parked = this.modules.sim.createFlightState(
      p.spec,
      { x: home.x, z: home.z, altitude: this.world.groundHeightAt(home.x, home.z), heading, airspeed: 0 },
      this.world.env,
      true,
    );
    Object.assign(p.state, parked);
    p.controls.throttle = 0;
    this.input.setThrottle(0);
    return true;
  }

  /** Stream terrain around the start position behind the loading screen (max ~12 s). */
  private async warmUpTerrain(loading: HTMLElement): Promise<void> {
    if (!this.renderer.whenReady) return;
    loading.textContent = 'Surveying the lines…';
    loading.style.zIndex = '2';
    const focus = this.world.player ?? this.world.allAircraft()[0];
    const cam = this.rig.camera;
    if (focus) {
      cam.position.copy(focus.state.position);
      cam.quaternion.copy(focus.state.orientation);
    }
    await this.streamAndPrewarm(this.renderer, 12000);
  }

  private onEvent(e: GameEvent): void {
    this.renderer.handleEvent(e);
    this.audio.handleEvent(e, this.rig.camera.position);
    this.compression.onEvent(e);
    const player = this.world.player;
    if (player) this.awareness.onEvent(e, player, this.world.time);
    if (e.type === 'bullet-hit' && player && e.targetId === player.id) this.hud.setDamageFlash(0.35);
    else if (e.type === 'ground-destroyed') this.scene?.groundTargetDestroyed(e.targetId);
    const message = eventMessage(e, player, this.world);
    if (message) this.hud.showMessage(message.text, message.opts);
  }

  private handleCommands(cmds: EdgeAction[]): void {
    const player = this.world.player;
    for (const cmd of cmds) {
      // One button for both views: out to chase from any inside view, back in from any other.
      const c = cmd !== 'viewToggle' ? cmd : this.rig.inCockpit ? 'viewChase' : 'viewCockpit';
      if (c === 'map' && this.inputCaptured && !this.canCloseMap) continue;
      // Seats, the bombsight, bomb release, and F1 at a gun (the gunner's view).
      const station = this.core.playerStation;
      if (this.crew.command(c, this.waypointIndex)) {
        if (station !== this.core.playerStation) {
          // syncTo already restored desktop handback; do not erase its stick/aim.
          this.touch?.cancel();
          this.crew.cancelInput();
        }
        continue;
      }
      if (viewCommand(c, this.rig, this.world, player) || this.orders.command(c)) continue;
      switch (c) {
        case 'pause':
          this.setPaused(!this.paused);
          break;
        case 'timeCompress':
          this.compression.faster();
          break;
        case 'timeNormal':
          this.compression.normal();
          break;
        case 'map':
          // Only a map that captures input (touch-capable) holds the flight; on the desktop
          // the pilot flies on beneath it, so held keys, mouse and pad carry through.
          if (this.mapCaptures) this.cancelInputs();
          this.mapOpen = !this.mapOpen;
          if (!this.mapOpen) this.hud.showMap(null);
          break;
        case 'endFlight':
          this.promptEndFlight();
          break;
        case 'toggleHud':
          this.hudVisible = !this.hudVisible;
          this.hud.setVisible(this.hudVisible);
          break;
        default:
          break;
      }
    }
  }

  private frame = (now: number): void => {
    if (this.finished) return;
    if (this.contextLost) {
      // Nothing can be drawn; hold the simulation still while recoverRenderer() builds a new renderer.
      this.lastT = now;
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    try {
      if (this.throwOnNextFrame !== null) {
        const msg = this.throwOnNextFrame;
        this.throwOnNextFrame = null;
        throw new Error(msg);
      }
      const began = performance.now();
      if (this.photo) this.photoFrame(now);
      else this.tick(now);
      this.recorder?.frameWork(performance.now() - began);
    } catch (e) {
      this.fail(e);
      return;
    }
    if (!this.finished) this.raf = requestAnimationFrame(this.frame);
  };

  private tick(now: number): void {
    const dtRaw = Math.max(0, (now - this.lastT) / 1000);
    const dtReal = Math.min(MAX_FRAME_DT, dtRaw);
    // fps from the raw frame time (real hitches count); compression from what the sim advanced.
    this.recorder?.frame(dtRaw, dtReal, this.flightHeld ? 1 : this.compression.scale);
    this.lastT = now;
    this.frames++;
    const world = this.world;
    const player = world.player;

    // Modal capture blocks input; a silent simulation freeze still permits commands.
    this.updateTouch();
    this.input.enabled = !this.inputCaptured;
    // X releases bombs instead of cycling targets in bombsight view (readGamepad context).
    this.input.bombsightMode = this.rig.mode === 'bombsight';
    this.input.mapMode = this.mapOpen && !this.mapCaptures;
    const station = this.core.playerStation;
    const inp = this.input.update(dtReal, player && player.outcome === null ? player : null, this.rig.mouseSteers);
    this.handleCommands(inp.commands);
    // Nobody is flying: wait for him to reconnect or find the keyboard.
    if (this.input.consumeGamepadLoss() && player?.outcome === null && !this.paused) this.setPaused(true, true, PAD_LOST);
    const held = this.flightHeld;
    if (player && player.outcome === null && !held && station === this.core.playerStation) {
      // At a gun the AI pilot owns the controls; the player's input swings and fires the gun.
      this.crew.pilotControls(inp, player.controls);
      this.crew.applyInput(inp);
    }

    if (player && player.outcome === null) this.awareness.update(player, world);
    this.compression.update(this.combat.bullets);
    this.renderer.setTimeScale?.(this.compression.scale);

    if (!held) {
      const h = 1 / SIM_HZ;
      this.accumulator += dtReal * this.compression.scale;
      let first = true;
      while (this.accumulator >= h) {
        this.accumulator -= h;
        this.interp.capture(world.aircraft);
        this.crew.beforeStep(first);
        this.step(h);
        if (first) {
          if (player && !this.crew.atGun) player.controls.clearJam = false; // edge: one step only
          first = false;
        }
        if (this.director.ended) break;
      }
      this.updateGEffect(dtReal);
    }

    // Visual sync (poses blended between sim steps; see renderInterp.ts).
    this.interp.apply(world.aircraft, held ? 1 : this.accumulator * SIM_HZ);
    this.scene?.sync({
      dt: held ? 0 : dtReal,
      player,
      hidePlayer: this.rig.mode === 'bombsight',
      aimPlayerGun: this.crew.aimsFlexibleGun ? () => this.crew.syncVisual() : undefined,
    });

    if (player) {
      const vis = this.scene?.visuals.get(player.id);
      // The 3D cockpit (pilot hidden) only from the pilot's seat; a gunner sees the pilot ahead of him.
      vis?.setCockpitView(this.rig.inPilotCockpit && !this.crew.atGun);
      this.crew.frame();
      this.rig.update(dtReal, player, world, vis ? this.crew.eye(_eye) : DEFAULT_EYE, inp);
    }
    this.renderer.update(held ? 0 : dtReal, this.rig.camera, world, this.combat.bullets, this.combat.bombs);
    this.renderer.render(this.rig.camera);
    this.interp.restore();
    this.pixels.answer(this.renderer, this.rig.camera);
    this.audio.update(this.rig.camera, player, world, held ? 0 : dtReal, this.rig.inCockpit);
    if (!held) this.audio.updateBullets(this.combat.bullets);
    if (player) {
      this.waypointIndex = advanceWaypoint(player, world, this.waypointIndex);
      this.hud.update(
        buildHudView({
          player,
          world,
          camera: this.rig.camera,
          settings: this.settings,
          timeScale: this.compression.scale,
          cameraMode: this.rig.mode,
          padlockId: this.rig.mode === 'padlock' ? this.rig.padlockId : null,
          padlockObstructed: this.rig.padlockObstructed,
          targetId: this.rig.targetId,
          aimDirection: inp.aimDirection,
          waypointIndex: this.waypointIndex,
          wingmanOrders: this.orders.given,
          hint: this.flightHint(player, world.time),
          knowsEnemy: (id) => this.awareness.knows(id, world.time),
          crew: this.crew.hud(this.rig.camera),
        }),
      );
      this.hud.setGEffect(this.gEffect);
    }
    if (this.mapOpen && now >= this.mapRedrawAt) {
      this.mapRedrawAt = now + 200;
      this.hud.showMap(
        buildMapView({ world: this.world, mission: this.mission, units: this.settings.units, waypointIndex: this.waypointIndex }),
      );
    }

    if (this.director.ended) this.finish();
  }

  /**
   * The tutorial hint line: the controller or flight-stick hint once the pinned pad has produced
   * input this flight; until then (an idle pad, a keyboard pilot) the keyboard or touch hint.
   */
  private flightHint(player: AircraftEntity, time: number): string | null {
    if (!this.settings.showTutorialHints) return null;
    const pad = this.settings.controls.gamepadEnabled && this.input.padUsed && this.input.getGamepad() !== null;
    const stick = this.input.padScheme === 'stick' ? stickButtons(this.settings.controls) : null;
    const padHint = this.controllerHint.update(time, pad, this.input.stationMode, this.input.bombsightMode, stick);
    if (pad) return padHint;
    if (time >= 20) return null;
    return this.touchActive
      ? 'Touch stick to steer · FIRE shoots · MENU for views, crew and orders'
      : START_HINT + (crewStations(player.spec).length > 1 ? CREW_HINT : '');
  }

  private step(h: number): void {
    for (const ac of this.core.step(h)) this.scene?.show(ac);
    this.recorder?.afterStep();
    this.taping?.afterStep();
  }

  private updateGEffect(dt: number): void {
    const p = this.world.player;
    if (!p || !this.settings.realism.gEffects) {
      this.gEffect = 0;
      return;
    }
    this.gEffect = stepGEffect(this.gEffect, p.state.gLoad, pilotGTolerance(p), dt);
  }

  private finish(): void {
    if (this.finished) return;
    let result: MissionResult;
    try {
      result = this.director.buildResult();
    } catch (e) {
      this.fail(e);
      return;
    }
    // The report is a convenience: a recorder failure must never cost the player the debrief.
    try {
      if (this.recorder) {
        const view = { ...this.viewSize(), pixelRatio: this.renderer.renderer.getPixelRatio() };
        const display = flightDisplay(view, this.battery);
        if (this.renderer.info) display.renderer = { ...this.renderer.info };
        result.telemetry = { ...this.recorder.telemetry(), display };
      }
    } catch (e) {
      console.error('[flight] flight recorder failed', e);
    }
    if (this.graphicsLost) result.graphicsLost = true;
    this.teardown(true);
    try {
      this.bus.emit({ type: 'mission-end', result });
    } catch (e) {
      console.error('[flight] mission-end handler failed', e);
    }
    this.resolve(result);
  }

  private fail(e: unknown, silent = false): void {
    if (this.finished) return;
    console.error('Flight session failed', e);
    this.teardown();
    if (!silent) {
      showFlightInterrupted(e, this.started ? 'flight' : 'setup');
      e = markErrorReported(e);
    }
    this.reject(e);
  }

  /** Stop this flight with an error (see abortActiveFlight). */
  abort(e: unknown, silent: boolean): void {
    this.fail(e, silent);
  }

  /**
   * Release everything. Each step is isolated: a throwing dispose must never
   * stop the rest, or the fly() promise would never settle and the UI would
   * stay in its "flying" state for good.
   */
  private teardown(keepTape = false): void {
    this.finished = true;
    if (getActiveFlight() === this) setActiveFlight(null);
    const step = (label: string, fn: () => void) => {
      try {
        fn();
      } catch (e) {
        console.error(`[flight] teardown: ${label} failed`, e);
      }
    };
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('keydown', this.onMapKey, true);
    step('touch controls', () => this.touch?.dispose());
    step('event subscriptions', () => this.unsubs.forEach((u) => u()));
    this.unsubs = [];
    step('input', () => this.input?.detach());
    step('audio', () => this.audio.stop());
    step('director', () => this.director?.dispose());
    step('recorder', () => this.recorder?.dispose());
    step('photo mode', () => this.photo?.dispose());
    step('replay tape', () => this.taping?.stop(keepTape));
    // Renderer first, while aircraft visuals are still in its scene: its dispose sweeps
    // every geometry/material/texture in the scene, including shared model caches, so
    // none of them keeps this flight's WebGL context alive (src/render/releaseGpu.ts).
    step('renderer', () => this.renderer?.dispose());
    this.scene?.dispose(step);
    this.interp = new RenderInterpolator();
    step('controller binding', () => this.unbindController?.());
    this.unbindController = null;
    step('hud', () => this.hud?.dispose());
    step('root', () => this.root?.remove());
    if (window.__rb2) window.__rb2.session = null;
  }
}
