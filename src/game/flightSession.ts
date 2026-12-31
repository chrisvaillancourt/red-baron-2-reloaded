/**
 * FlightSession: the in-flight loop. Builds the world from a mission,
 * composes sim/combat/AI/render/audio/HUD from `GameModules`, runs a fixed
 * 120 Hz simulation (AI at 30 Hz) with time compression and pause, and
 * resolves a MissionResult when the flight ends.
 */
import { Vector3, type Object3D } from 'three';
import { createEventBus } from '../core/events';
import type {
  AircraftVisual,
  AudioEngine,
  CombatSystem,
  EventBus,
  FlightLauncher,
  GameServices,
  WingmanCommand,
  WorldRenderer,
} from '../core/interfaces';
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
// Read-only gunner state for the rear-gun visuals (pure sim helper, no composition needed).
import { getGunnerTarget, pilotGTolerance } from '../sim';
import { stepGEffect } from './gEffect';
import { COMPRESSION_BLOCK_MESSAGES, COMPRESSION_SAFE_RANGE, compressionBlock, ThreatWatch, type CompressionBlock } from './timeCompression';
import { FlightRecorder } from './flightRecorder';
import { findBattery, flightDisplay, type Battery } from './flightDisplay';
import { PlayerAwareness } from './playerAwareness';
import { SimCore, SIM_HZ } from './simCore';
import type { SessionWorld } from './world';
import { getErrorOverlay, showFlightInterrupted } from './errorOverlay';
import { bindFlightController, ControllerHint } from './flightController';
import { markErrorReported } from '../core/flightErrors';
import { getActiveFlight, setActiveFlight } from './activeFlight';

export { SIM_HZ, AI_EVERY_N_STEPS } from './simCore';
export const TIME_SCALES = [1, 2, 4, 8] as const;
const MAX_FRAME_DT = 0.1;
const DEFAULT_EYE = new Vector3(0, 1, 0);
const START_HINT = 'Mouse to steer · Space fire · +/− throttle · F1–F5 views · P padlock · O orders · M map · Esc menu';
/** Added to the start hint in an aircraft with more than one crew station. */
const CREW_HINT = ' · C/V crew seat · F pilot';
const _eye = new Vector3();
const ORDER_LABELS: Record<WingmanCommand, string> = {
  'attack-my-target': 'Attack',
  'engage-at-will': 'Engage',
  'form-up': 'Form up',
  'cover-me': 'Cover',
  'return-home': 'Home',
};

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
  samplePixels(): Promise<{ distinctColors: number; nonBlack: number; total: number }>;
  command(action: EdgeAction): void;
  endFlight(): boolean;
  abandon(): void;
  /** QA hooks (polish-flight): camera rig, aircraft visuals, silent sim freeze. */
  readonly rig: CameraRig;
  readonly visuals: Map<number, AircraftVisual>;
  freeze(frozen: boolean): void;
  /** AI behaviour label of an aircraft ("formation", "engage #4"...), for tests. */
  aiState(id: number): string | undefined;
  /** Test hook: set the player down, stopped, on the home aerodrome (to exercise landing rules). */
  placeAtHome(): boolean;
  /** Robustness hooks: lose the WebGL context (restore after `restoreAfterMs`, or never if null); throw inside the next frame. */
  simulateContextLoss(restoreAfterMs: number | null): void;
  throwNextFrame(message: string): void;
}

declare global {
  interface Window {
    __rb2?: { session: SessionDebug | null; services?: GameServices };
  }
}

export { abortActiveFlight } from './activeFlight';

/** How long a lost WebGL context may stay lost before the flight is abandoned. */
export const CONTEXT_RESTORE_TIMEOUT_MS = 8000;

export function createFlightLauncher(modules: GameModules, audio: AudioEngine): FlightLauncher {
  return {
    fly(mission, settings, container) {
      if (getActiveDefense()) return Promise.reject(new Error('Another combat session is active'));
      const session = new FlightSession(modules, audio, mission, settings, container);
      return session.run();
    },
  };
}

export class FlightSession {
  private bus: EventBus = createEventBus();
  private core!: SimCore;
  /** Statistics for the debrief's flight report (MissionResult.telemetry). */
  private recorder: FlightRecorder | null = null;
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
  private ordersOpen = false;
  private waypointIndex = 0;
  private wingmanOrders = new Map<number, string>();
  private visuals = new Map<number, AircraftVisual>();
  private interp = new RenderInterpolator();
  private entityObjects = new Map<number, Object3D>();
  private root!: HTMLDivElement;
  private canvas!: HTMLCanvasElement;
  private raf = 0;
  /** Set when setup is done and the first frame is scheduled (errors after this interrupt a flight). */
  private started = false;
  private lastT = 0;
  private accumulator = 0;
  private timeScaleIdx = 0;
  private readonly threats = new ThreatWatch();
  private readonly awareness = new PlayerAwareness();
  private paused = false;
  private hudVisible = true;
  private gEffect = 0;
  private frames = 0;
  private pixelRequests: ((s: { distinctColors: number; nonBlack: number; total: number }) => void)[] = [];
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
  private contextLostAt = 0;
  private throwOnNextFrame: string | null = null;
  /** Audio is not flight-critical: after its first exception it is switched off for this session. */
  private audioFailed = false;
  private resumeAudio = () => {
    if (this.audioFailed) return;
    // Invoke inside the trusted gesture, before any awaited work (Safari autoplay policy).
    void this.audio.resume().catch((e) => console.warn('[flight] audio resume failed', e));
  };
  private onContextLost = (e: Event) => {
    if (this.finished) return;
    e.preventDefault(); // lets the browser restore the context
    this.contextLost = true;
    this.contextLostAt = performance.now();
    this.cancelInputs();
    if (this.input) this.input.enabled = false;
    if (this.touch) this.updateTouch();
    this.hud?.showMessage('Graphics device reset: restoring…', { kind: 'warning', duration: 4 });
  };
  private onContextRestored = () => {
    if (this.finished) return;
    // three.js re-initialises its GL state on restore; every resource re-uploads lazily.
    this.contextLost = false;
    this.lastT = performance.now();
    this.hud?.showMessage('Graphics restored.', { kind: 'info', duration: 2 });
  };

  constructor(
    private readonly modules: GameModules,
    private readonly audio: AudioEngine,
    private readonly mission: MissionDefinition,
    private readonly settings: GameSettings,
    private readonly container: HTMLElement,
  ) {}

  run(): Promise<MissionResult> {
    return new Promise<MissionResult>((resolve, reject) => {
      getActiveFlight()?.abort(new Error('A new flight replaced this one'), true);
      setActiveFlight(this);
      this.resolve = resolve;
      this.reject = reject;
      this.setup().catch((e) => this.fail(e));
    });
  }

  private get timeScale(): number {
    return TIME_SCALES[this.timeScaleIdx];
  }

  private async setup(): Promise<void> {
    const { modules, mission, settings } = this;
    this.root = document.createElement('div');
    this.root.className = 'rb-flight';
    this.root.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#000';
    this.container.appendChild(this.root);
    const loading = document.createElement('div');
    loading.textContent = 'Preparing aircraft…';
    loading.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#efe6cf;font:18px Georgia,serif';
    this.root.appendChild(loading);
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none';
    this.canvas.tabIndex = 0;
    this.root.appendChild(this.canvas);
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);

    this.core = new SimCore(modules, mission, () => settings.realism, { bus: this.bus });
    void findBattery().then((battery) => (this.battery = battery));
    this.recorder = new FlightRecorder(this.core, { playerKnows: (id) => this.awareness.knows(id, this.world.time) });
    this.world = this.core.world;
    this.combat = this.core.combat;
    this.director = this.core.director;
    this.renderer = modules.createWorldRenderer(this.canvas, { quality: settings.graphics, date: mission.date });
    this.renderer.setEnvironment(mission.date, mission.timeOfDay, mission.weather);
    this.hud = modules.createHud(this.root, settings);

    // Visuals.
    const all = this.world.allAircraft();
    await modules.preloadAircraftModels([...new Set(all.map((a) => a.spec.id))]);
    const vis = await Promise.all(all.map((a) => modules.createAircraftVisual(a.spec, a.livery, settings.graphics)));
    if (this.finished) return;
    all.forEach((a, i) => {
      this.visuals.set(a.id, vis[i]);
      vis[i].update(a, 0);
      vis[i].object.visible = this.world.aircraft.includes(a);
      this.renderer.scene.add(vis[i].object);
    });
    for (const b of this.world.balloons) {
      const o = this.renderer.createBalloonVisual(b);
      o.position.copy(b.position);
      this.renderer.scene.add(o);
      this.entityObjects.set(b.id, o);
    }
    for (const g of this.world.groundTargets) {
      const o = this.renderer.createGroundTargetVisual(g.type, g.side);
      o.position.copy(g.position);
      o.rotation.y = -g.heading;
      this.renderer.scene.add(o);
      this.entityObjects.set(g.id, o);
    }

    // Camera, input, overlays.
    this.rig = new CameraRig(settings.fov, 1, this.renderer.near, this.renderer.far);
    // Inherit the pad that owned menu navigation, so a lower-index pad cannot take the flight.
    this.input = new InputManager(this.canvas, () => this.settings.controls, () => this.world, () => this.settings.realism.flightModel, connectedPad());
    this.input.attach();
    const player = this.world.player;
    this.crew = new PlayerCrew({
      core: this.core,
      rig: this.rig,
      input: this.input,
      message: (text) => this.hud.showMessage(text, { duration: 4 }),
      bindings: () => this.settings.controls.keyBindings,
      visual: () => (this.world.player ? this.visuals.get(this.world.player.id) : undefined),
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
      gesture: this.resumeAudio,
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
    this.unsubs.push(
      this.bus.onAny((e) => this.onEvent(e)),
    );
    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('keydown', this.onMapKey, true);
    this.resize();
    // Everything first used in flight is made now, behind the loading screen: the cockpit's
    // gauges, every sound, and (once the terrain is in) every shader.
    if (player) this.visuals.get(player.id)?.setCockpitView(this.rig.inPilotCockpit && !this.crew.atGun);
    const sounds = this.warmUpAudio();
    await this.warmUpTerrain(loading);
    await sounds;
    if (this.finished) return;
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
    this.bus.emit({ type: 'radio', from: '', text: `${mission.title}. ${this.touchActive ? 'Menu opens flight actions and the map.' : 'Esc for the menu, M for the map.'}` });
    this.lastT = performance.now();
    this.started = true;
    this.raf = requestAnimationFrame(this.frame);
  }

  private debugHandle(): SessionDebug {
    const self = this;
    return {
      get time() {
        return self.world.time;
      },
      get timeScale() {
        return self.timeScale;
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
      samplePixels: () => new Promise((res) => self.pixelRequests.push(res)),
      command: (a) => self.handleCommands([a]),
      endFlight: () => self.director.requestEndFlight(),
      abandon: () => self.director.abort(),
      get rig() {
        return self.rig;
      },
      get visuals() {
        return self.visuals;
      },
      freeze: (f: boolean) => {
        self.paused = f;
      },
      aiState: (id) => self.core.ai.get(id)?.debugState,
      placeAtHome: () => self.placeAtHome(),
      simulateContextLoss: (restoreAfterMs) => {
        const ext = self.renderer.renderer.getContext().getExtension('WEBGL_lose_context');
        if (!ext) return;
        ext.loseContext();
        if (restoreAfterMs !== null) setTimeout(() => ext.restoreContext(), restoreAfterMs);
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
  }

  private get flightHeld(): boolean {
    return this.paused || this.touchCapture || ((this.touchCapable || this.touchActive) && (this.mapOpen || document.hidden));
  }

  private get inputCaptured(): boolean {
    return this.hud.menuOpen || this.touchCapture || this.contextLost || ((this.touchCapable || this.touchActive) && (this.mapOpen || document.hidden));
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
    this.guardAudio(() => this.audio.stopFlight());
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
      this.ordersOpen = false;
      this.hud.showMap(null);
      this.hud.showWingmanMenu(false);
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
      this.resumeAudio();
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

  /** Pause/resume the simulation; `menu` shows the HUD pause card while paused. */
  private setPaused(p: boolean, menu = true): void {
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
      onResume: () => {
        this.resumeAudio();
        this.setPaused(false);
      },
      onEndFlight: () => this.promptEndFlight(true),
      onQuit: () => {
        this.director.abort();
        this.setPaused(false);
      },
    });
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
    const parked = this.modules.sim.createFlightState(p.spec, { x: home.x, z: home.z, altitude: this.world.groundHeightAt(home.x, home.z), heading, airspeed: 0 }, this.world.env, true);
    Object.assign(p.state, parked);
    p.controls.throttle = 0;
    this.input.setThrottle(0);
    return true;
  }

  /** Swing a two-seater's rear gun (visual only) toward whatever its gunner is engaging. */
  private aimGunnerVisual(ac: AircraftEntity, v: AircraftVisual): void {
    const ext = v as AircraftVisual & { aimFlexibleGun?: (p: Vector3 | null) => void };
    if (!ext.aimFlexibleGun) return;
    const tid = ac.outcome === null ? getGunnerTarget(ac) : null;
    const t = tid !== null ? this.world.getEntity(tid) : undefined;
    const live = t?.kind === 'aircraft' && t.outcome === null && t.state.position.distanceTo(ac.state.position) < 1200;
    ext.aimFlexibleGun(live ? t.state.position : null);
  }

  /** Render the flight's sounds; without them the flight still works, so a failure only warns. */
  private async warmUpAudio(): Promise<void> {
    try {
      await this.audio.warmUp?.();
    } catch (e) {
      console.warn('[flight] audio warm-up failed', e);
    }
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
    let ready = false;
    void this.renderer.whenReady().then(() => (ready = true));
    const deadline = performance.now() + 12000;
    while (!ready && !this.finished && performance.now() < deadline) {
      this.renderer.update(0, cam, this.world, []);
      this.renderer.render(cam);
      await new Promise((r) => requestAnimationFrame(r));
    }
    // After the wait, not as part of it: if the terrain is late, this still happens before take-off.
    if (!this.finished) this.renderer.prewarm?.(cam);
  }

  private onEvent(e: GameEvent): void {
    this.renderer.handleEvent(e);
    this.guardAudio(() => this.audio.handleEvent(e, this.rig.camera.position));
    const player = this.world.player;
    if (player) {
      this.threats.onEvent(e, player, this.world.time);
      this.awareness.onEvent(e, player, this.world.time);
    }
    if (e.type === 'radio') this.hud.showMessage(e.text, { from: e.from || undefined, kind: e.from ? 'radio' : 'info' });
    else if (e.type === 'bullet-hit' && player && e.targetId === player.id) this.hud.setDamageFlash(0.35);
    else if (e.type === 'ground-destroyed') {
      const o = this.entityObjects.get(e.targetId);
      if (o) this.renderer.setGroundTargetDestroyed?.(o);
    }
    else if (e.type === 'objective-complete') this.hud.showMessage('Objective complete.', { kind: 'objective' });
    else if (e.type === 'objective-failed') this.hud.showMessage('Objective failed.', { kind: 'warning' });
    else if (player && e.type === 'aircraft-destroyed' && e.killerId === player.id && e.victimId !== player.id) {
      const v = this.world.getEntity(e.victimId);
      this.hud.showMessage(`${v && v.kind === 'aircraft' ? v.spec.name : 'Enemy'} going down!`, { kind: 'victory' });
    } else if (player && e.type === 'balloon-destroyed' && e.killerId === player.id) this.hud.showMessage('Balloon flamed!', { kind: 'victory' });
    else if (player && e.type === 'gun-jammed' && e.aircraftId === player.id) this.hud.showMessage('Gun jammed! Hammer the clear-jam key.', { kind: 'warning', duration: 3 });
  }

  /** Why time compression must be off right now, or null (see timeCompression.ts). */
  private compressionBlock(): CompressionBlock {
    const p = this.world.player;
    const nearestEnemyAir = this.director.nearestEnemyDistance();
    if (!p || p.outcome !== null) return nearestEnemyAir < COMPRESSION_SAFE_RANGE ? 'enemy-air' : null;
    const pos = p.state.position;
    return compressionBlock({
      playerSide: p.side,
      position: pos,
      agl: p.state.heightAboveGround,
      sideOfGround: this.world.sideOfFrontAt(pos.x, pos.z),
      groundTargets: this.world.groundTargets,
      nearestEnemyAir,
      secondsSinceThreat: this.threats.secondsSince(this.world.time),
    });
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
      switch (c) {
        case 'pause':
          this.setPaused(!this.paused);
          break;
        case 'viewCockpit':
          if (this.rig.mode === 'cockpit') this.rig.centreHead();
          this.rig.setMode('cockpit');
          break;
        case 'viewChase':
          this.rig.setMode(this.rig.mode === 'chase' ? 'orbit' : 'chase');
          break;
        case 'viewPadlock':
          if (this.rig.mode === 'padlock') this.rig.setMode('cockpit');
          else this.rig.setMode('padlock', this.world, player);
          break;
        case 'viewFlyby':
          this.rig.setMode('flyby');
          break;
        case 'viewTarget':
          if (player && this.rig.targetId === null) this.rig.cycleTarget(this.world, player);
          this.rig.setMode('target');
          break;
        case 'nextTarget':
          if (player) this.rig.cycleTarget(this.world, player);
          break;
        case 'padlockNearest':
          if (player) {
            this.rig.padlockNearest(this.world, player);
            this.rig.setMode('padlock', this.world, player);
          }
          break;
        case 'timeCompress':
          {
            const block = this.compressionBlock();
            if (block) this.hud.showMessage(COMPRESSION_BLOCK_MESSAGES[block].refused);
            else this.timeScaleIdx = Math.min(TIME_SCALES.length - 1, this.timeScaleIdx + 1);
          }
          break;
        case 'timeNormal':
          this.timeScaleIdx = 0;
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
        case 'wingmenMenu':
          this.ordersOpen = !this.ordersOpen;
          this.hud.showWingmanMenu(this.ordersOpen);
          break;
        case 'toggleHud':
          this.hudVisible = !this.hudVisible;
          this.hud.setVisible(this.hudVisible);
          break;
        case 'wingmenAttack':
          this.orderWingmen('attack-my-target', 'Attacking your target!');
          break;
        case 'wingmenEngage':
          this.orderWingmen('engage-at-will', 'Engaging at will.');
          break;
        case 'wingmenFormUp':
          this.orderWingmen('form-up', 'Forming up on you.');
          break;
        case 'wingmenCover':
          this.orderWingmen('cover-me', 'Covering you.');
          break;
        case 'wingmenHome':
          this.orderWingmen('return-home', 'Returning to the aerodrome.');
          break;
        default:
          break;
      }
    }
  }

  private orderWingmen(cmd: WingmanCommand, ack: string): void {
    const p = this.world.player;
    if (!p) return;
    const mates = this.core.playerWingmen();
    if (mates.length === 0) {
      this.hud.showMessage('You have no wingmen with you.');
      return;
    }
    const target = cmd === 'attack-my-target' ? (this.rig.targetId ?? this.rig.padlockId ?? undefined) : undefined;
    if (cmd === 'attack-my-target' && target === undefined) {
      this.hud.showMessage('Select a target first (T).');
      return;
    }
    const label = ORDER_LABELS[cmd];
    this.core.orderWingmen(cmd, target);
    for (const m of mates) this.wingmanOrders.set(m.id, label);
    if (this.ordersOpen) {
      this.ordersOpen = false;
      this.hud.showWingmanMenu(false);
    }
    this.bus.emit({ type: 'radio', from: mates[0].callsign, text: ack });
  }

  private frame = (now: number): void => {
    if (this.finished) return;
    if (this.contextLost) {
      // Nothing can be drawn; hold the simulation still until the browser restores the context.
      this.lastT = now;
      if (now - this.contextLostAt > CONTEXT_RESTORE_TIMEOUT_MS) {
        this.fail(new Error('The graphics device was lost and did not recover.'));
        return;
      }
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
      this.tick(now);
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
    this.recorder?.frame(dtRaw, dtReal, this.flightHeld ? 1 : this.timeScale);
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
    const held = this.flightHeld;
    if (player && player.outcome === null && !held && station === this.core.playerStation) {
      // At a gun the AI pilot owns the controls; the player's input swings and fires the gun.
      this.crew.pilotControls(inp, player.controls);
      this.crew.applyInput(inp);
    }

    if (player && player.outcome === null) {
      this.threats.update(player, this.combat.bullets, world.time);
      this.awareness.update(player, world);
    }
    if (this.timeScale > 1) {
      const block = this.compressionBlock();
      if (block) {
        this.timeScaleIdx = 0;
        this.hud.showMessage(COMPRESSION_BLOCK_MESSAGES[block].cut);
      }
    }

    if (!held) {
      const h = 1 / SIM_HZ;
      this.accumulator += dtReal * this.timeScale;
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
    // Through the bombsight the aimer looks past his own airframe: hide it rather than stare at the wing.
    const hideOwn = this.rig.mode === 'bombsight';
    for (const ac of world.aircraft) {
      const v = this.visuals.get(ac.id);
      if (!v) continue;
      v.object.visible = !(hideOwn && ac === player);
      v.update(ac, held ? 0 : dtReal);
      if (ac === player && this.crew.aimsFlexibleGun) this.crew.syncVisual();
      else if (ac.spec.guns.some((g) => g.mount === 'flexible')) this.aimGunnerVisual(ac, v);
    }
    for (const b of world.balloons) this.entityObjects.get(b.id)?.position.copy(b.position);

    if (player) {
      const vis = this.visuals.get(player.id);
      // The 3D cockpit (pilot hidden) only from the pilot's seat; a gunner sees the pilot ahead of him.
      vis?.setCockpitView(this.rig.inPilotCockpit && !this.crew.atGun);
      this.crew.frame();
      this.rig.update(dtReal, player, world, vis ? this.crew.eye(_eye) : DEFAULT_EYE, inp);
    }
    this.renderer.update(held ? 0 : dtReal, this.rig.camera, world, this.combat.bullets, this.combat.bombs);
    this.renderer.render(this.rig.camera);
    this.interp.restore();
    if (this.pixelRequests.length) this.samplePixels();
    this.guardAudio(() => this.audio.updateFlight(this.rig.camera, player, world, held ? 0 : dtReal, this.rig.inCockpit));
    if (player) {
      this.waypointIndex = advanceWaypoint(player, world, this.waypointIndex);
      this.hud.update(
        buildHudView({
          player,
          world,
          camera: this.rig.camera,
          settings: this.settings,
          timeScale: this.timeScale,
          cameraMode: this.rig.mode,
          padlockId: this.rig.mode === 'padlock' ? this.rig.padlockId : null,
          padlockObstructed: this.rig.padlockObstructed,
          targetId: this.rig.targetId,
          aimDirection: inp.aimDirection,
          waypointIndex: this.waypointIndex,
          wingmanOrders: this.wingmanOrders,
          hint: this.flightHint(player, world.time),
          knowsEnemy: (id) => this.awareness.knows(id, world.time),
          crew: this.crew.hud(this.rig.camera),
        }),
      );
      this.hud.setGEffect(this.gEffect);
    }
    if (this.mapOpen && now >= this.mapRedrawAt) {
      this.mapRedrawAt = now + 200;
      this.hud.showMap(buildMapView({ world: this.world, mission: this.mission, units: this.settings.units, waypointIndex: this.waypointIndex }));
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
    return this.touchActive ? 'Touch stick to steer · FIRE shoots · MENU for views, crew and orders' : START_HINT + (crewStations(player.spec).length > 1 ? CREW_HINT : '');
  }

  private step(h: number): void {
    for (const ac of this.core.step(h)) {
      const v = this.visuals.get(ac.id);
      if (v) v.object.visible = true;
    }
    this.recorder?.afterStep();
  }

  private updateGEffect(dt: number): void {
    const p = this.world.player;
    if (!p || !this.settings.realism.gEffects) {
      this.gEffect = 0;
      return;
    }
    this.gEffect = stepGEffect(this.gEffect, p.state.gLoad, pilotGTolerance(p), dt);
  }

  private samplePixels(): void {
    // Judge the scene, not the film grain: re-render this frame without post effects.
    const post = this.renderer.post;
    if (post?.enabled) {
      post.enabled = false;
      this.renderer.render(this.rig.camera);
      post.enabled = true;
    }
    const gl = this.renderer.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const hgt = gl.drawingBufferHeight;
    const n = 32;
    const buf = new Uint8Array(4);
    const colors = new Set<number>();
    let nonBlack = 0;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        gl.readPixels(Math.floor(((i + 0.5) / n) * w), Math.floor(((j + 0.5) / n) * hgt), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        colors.add((buf[0] << 16) | (buf[1] << 8) | buf[2]);
        if (buf[0] + buf[1] + buf[2] > 24) nonBlack++;
      }
    const stats = { distinctColors: colors.size, nonBlack, total: n * n };
    const reqs = this.pixelRequests;
    this.pixelRequests = [];
    reqs.forEach((r) => r(stats));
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
        result.telemetry = { ...this.recorder.telemetry(), display: flightDisplay(view, this.battery) };
      }
    } catch (e) {
      console.error('[flight] flight recorder failed', e);
    }
    this.teardown();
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

  /** Run a non-critical audio call; the first exception switches audio off for this flight. */
  private guardAudio(fn: () => void): void {
    if (this.audioFailed) return;
    try {
      fn();
    } catch (e) {
      this.audioFailed = true;
      console.error('[flight] audio failed; continuing silently', e);
      try {
        this.audio.stopFlight();
      } catch {
        /* already broken */
      }
    }
  }

  /**
   * Release everything. Each step is isolated: a throwing dispose must never
   * stop the rest, or the fly() promise would never settle and the UI would
   * stay in its "flying" state for good.
   */
  private teardown(): void {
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
    step('canvas listeners', () => {
      this.canvas?.removeEventListener('webglcontextlost', this.onContextLost);
      this.canvas?.removeEventListener('webglcontextrestored', this.onContextRestored);
    });
    step('event subscriptions', () => this.unsubs.forEach((u) => u()));
    this.unsubs = [];
    step('input', () => this.input?.detach());
    step('audio', () => this.audio.stopFlight());
    step('director', () => this.director?.dispose());
    step('recorder', () => this.recorder?.dispose());
    // Renderer first, while aircraft visuals are still in its scene: its dispose sweeps
    // every geometry/material/texture in the scene, including shared model caches, so
    // none of them keeps this flight's WebGL context alive (src/render/releaseGpu.ts).
    step('renderer', () => this.renderer?.dispose());
    this.visuals.forEach((v) =>
      step('aircraft visual', () => {
        v.object.removeFromParent();
        v.dispose();
      }),
    );
    this.visuals.clear();
    this.entityObjects.clear();
    this.interp = new RenderInterpolator();
    this.pixelRequests = [];
    step('controller binding', () => this.unbindController?.());
    this.unbindController = null;
    step('hud', () => this.hud?.dispose());
    step('root', () => this.root?.remove());
    if (window.__rb2) window.__rb2.session = null;
  }
}
