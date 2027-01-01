/**
 * The player's input in flight, once per rendered frame: keyboard, mouse, touch (touchInput.ts)
 * and one gamepad or flight stick (flightPad.ts) become an InputFrame; the session copies its
 * `controls` into the player.
 */
import { Vector3 } from 'three';
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity, ControlInputs, ControlSettings, FlightModelLevel } from '../core/types';
import { actionsForCode, EDGE_ACTIONS, resolveHeldActions, snapLookFrom, type EdgeAction } from './actions';
import { applyDeadzone, approach, clamp, expo } from './axis';
import { FlightPad, type PadOwner } from './flightPad';
import type { PadScheme } from './flightStick';
import { createMouseAimState, mouseAimAssist, mouseAimControls } from './mouseAim';
import { THROTTLE_RATE, type PadFrame } from './padMapping';
import type { TouchInputState } from './touchInput';

export type { EdgeAction } from './actions';

export interface InputFrame {
  controls: ControlInputs;
  commands: EdgeAction[];
  /** Snap head direction from held look keys/hat (radians; yaw + = left, pitch + = up), or null. */
  snapLook: { yaw: number; pitch: number } | null;
  /** Free-look mouse/stick deltas this frame (radians). */
  lookDelta: { yaw: number; pitch: number };
  /** Mouse-aim target direction in world space (unit), when mouse-aim is active. */
  aimDirection: Vector3 | null;
  /** True when keys/pad override the instructor, or touch owns the pilot's controls (even centred). */
  manualOverride: boolean;
  /**
   * At a gunner's station (`InputManager.stationMode`): how far to swing the gun this frame,
   * radians, azimuth + = right, elevation + = up. The flight controls are the AI pilot's then.
   */
  stationAim?: { azimuth: number; elevation: number };
}

/** Degrees per second a gun swings at full key or stick deflection. */
export const STATION_KEY_AIM_RATE_DEG = 60;
/** Radians per mouse pixel at sensitivity 1 (the mouse-aim instructor's scale). */
const MOUSE_AIM_RAD_PER_PX = 0.0022;

/**
 * A gunner's aim swing for one frame from the mouse (pixels; moved right and up swings right
 * and up), the keys and the stick (-1..1 each: right and up positive).
 */
export function stationAimDelta(
  i: { mouseDX: number; mouseDY: number; keyAz: number; keyEl: number; padAz: number; padEl: number },
  cs: Pick<ControlSettings, 'mouseSensitivity' | 'invertPitch'>,
  dt: number,
): { azimuth: number; elevation: number } {
  const inv = cs.invertPitch ? -1 : 1;
  const rate = (STATION_KEY_AIM_RATE_DEG * Math.PI) / 180;
  return {
    azimuth: i.mouseDX * MOUSE_AIM_RAD_PER_PX * cs.mouseSensitivity + (i.keyAz + i.padAz) * rate * dt,
    elevation: (-i.mouseDY * MOUSE_AIM_RAD_PER_PX * cs.mouseSensitivity + (i.keyEl + i.padEl) * rate * dt) * inv,
  };
}

const KEY_AXIS_RATE = 3.5; // per s toward full deflection
const KEY_AXIS_RETURN = 6;
// Same full-deflection camera rates as the gamepad, in radians per second.
const TOUCH_LOOK_YAW_RATE = 2.5;
const TOUCH_LOOK_PITCH_RATE = 2.0;
/** Looking around with the mouse, radians per pixel: while it also flies, and with mouse flying off. */
const LOOK_RAD_PER_PX = 0.003;
const DRAG_LOOK_RAD_PER_PX = 0.004;
const DIRECT_STICK_PER_PX = 0.004;
const THROTTLE_PER_WHEEL = 0.0008;

const EDGES: ReadonlySet<string> = new Set(EDGE_ACTIONS);
const WORLD_UP = new Vector3(0, 1, 0);

/** Stick and rudder, -1..1 each. */
interface Axes {
  pitch: number;
  roll: number;
  yaw: number;
}
const CENTRED: Readonly<Axes> = { pitch: 0, roll: 0, yaw: 0 };

/** The mouse's movement (pixels) and buttons over one frame. */
interface Mouse {
  dx: number;
  dy: number;
  left: boolean;
  right: boolean;
}

/** What the mouse asks of the aircraft. */
interface MouseFlying {
  stick: Readonly<Axes>;
  fires: boolean;
  aimDirection: Vector3 | null;
}

export class InputManager {
  private held = new Set<string>();
  private pressedQueue: string[] = [];
  private commandQueue: EdgeAction[] = [];
  private mouseDX = 0;
  private mouseDY = 0;
  private wheel = 0;
  private mouseButtons = 0;
  /** Where the mouse has put the stick, in direct-stick mode. */
  private stickX = 0;
  private stickY = 0;
  /** The flight keys, eased toward full deflection and back. */
  private readonly keys: Axes = { pitch: 0, roll: 0, yaw: 0 };
  private throttle = 0.85;
  private readonly pad: FlightPad;
  /** The flight stick has the controls, even centred: the mouse only looks until it clicks. */
  private stickFlies = false;
  private aim: Vector3 | null = null;
  private aimState = createMouseAimState();
  private detachFns: (() => void)[] = [];
  private lastMouseMode: ControlSettings['mouseMode'] | null = null;
  private _enabled = true;
  private _touchActive = false;
  private _stationMode = false;
  private _bombsightMode = false;
  private readonly touch: TouchInputState = { stickX: 0, stickY: 0, rudder: 0, lookX: 0, lookY: 0, fire: false, blip: false };

  /** The map is open without capturing flight input: B closes it (readGamepad context). */
  mapMode = false;

  constructor(
    private readonly element: HTMLElement,
    private readonly getControls: () => ControlSettings,
    /** Live world + realism for the model-aware mouse-aim instructor (legacy law without them). */
    private readonly getWorld: () => WorldQuery | null = () => null,
    private readonly getLevel: () => FlightModelLevel = () => 'standard',
    /** The standard pad that owned menu navigation at launch: the flight inherits it. */
    initialPad: Gamepad | null = null,
  ) {
    this.pad = new FlightPad(getControls, initialPad);
  }

  get enabled(): boolean {
    return this._enabled;
  }
  set enabled(value: boolean) {
    if (this._enabled === value) return;
    this._enabled = value;
    this.cancelTransientInput();
  }

  get touchActive(): boolean {
    return this._touchActive;
  }
  set touchActive(value: boolean) {
    if (this._touchActive === value) return;
    this._touchActive = value;
    this.cancelTransientInput();
  }

  /**
   * The player works a gun, not the controls: the mouse, the flight keys and the left stick
   * swing the gun (`InputFrame.stationAim`), the left button and fire key fire it, and the
   * right button drags the view. Flight controls come from the AI pilot meanwhile.
   */
  get stationMode(): boolean {
    return this._stationMode;
  }
  set stationMode(value: boolean) {
    if (this._stationMode === value) return;
    this._stationMode = value;
    this.cancelTransientInput();
  }

  /**
   * Camera context is independent of whether the player occupies a gunner seat. It only
   * changes what X (or a stick's bomb button) means, so a change disturbs nothing else: one held
   * across it waits for release (no bomb, no target cycle), while keys, mouse, aim, sticks and
   * triggers carry on.
   */
  get bombsightMode(): boolean {
    return this._bombsightMode;
  }
  set bombsightMode(value: boolean) {
    if (this._bombsightMode === value) return;
    this._bombsightMode = value;
    this.pad.latchBombButton();
  }

  /** The owning pad has produced input since it armed (held launch controls don't count). */
  get padUsed(): boolean {
    return this.pad.used;
  }

  get gamepadOwner(): PadOwner | null {
    return this.pad.owner;
  }

  /** Which control table the owning pad follows. */
  get padScheme(): PadScheme {
    return this.pad.scheme;
  }

  /** Current pinned pad, for a session-scoped menu (never another pad). */
  getGamepad(): Gamepad | null {
    return this.pad.current();
  }

  /** True once after the pad that was flying is lost; the session decides what to do about it. */
  consumeGamepadLoss(): boolean {
    return this.pad.consumeLoss();
  }

  attach(): void {
    if (this.detachFns.length) return;
    const listen = <E extends Event>(target: EventTarget, type: string, handler: (e: E) => void, options?: AddEventListenerOptions) => {
      target.addEventListener(type, handler as EventListener, options);
      this.detachFns.push(() => target.removeEventListener(type, handler as EventListener));
    };
    const mouseLive = () => this.enabled && !this.touchActive;
    listen(window, 'keydown', (e: KeyboardEvent) => {
      // Cancellation is not a physical key-up: repeats cannot revive discarded holds.
      if (!this.enabled || (e.repeat && !this.held.has(e.code))) return;
      if (e.code === 'Tab' || e.code.startsWith('F') || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) this.pressedQueue.push(e.code);
      this.held.add(e.code);
    });
    listen(window, 'keyup', (e: KeyboardEvent) => this.held.delete(e.code));
    listen(window, 'blur', () => this.cancelTransientInput());
    listen(document, 'visibilitychange', () => {
      if (document.hidden) this.cancelTransientInput();
    });
    listen(window, 'gamepadconnected', (e: GamepadEvent) => this.pad.onConnected(e.gamepad));
    listen(window, 'gamepaddisconnected', (e: GamepadEvent) => this.pad.onDisconnected(e.gamepad));
    listen(this.element, 'mousemove', (e: MouseEvent) => {
      if (!mouseLive()) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    listen(this.element, 'mousedown', (e: MouseEvent) => {
      if (!mouseLive()) return;
      this.mouseButtons = e.buttons;
      if (this.getControls().mouseMode !== 'off' && document.pointerLockElement !== this.element) {
        this.element.requestPointerLock?.()?.catch?.(() => {});
      }
    });
    listen(window, 'mouseup', (e: MouseEvent) => {
      if (mouseLive()) this.mouseButtons = e.buttons;
    });
    listen(
      this.element,
      'wheel',
      (e: WheelEvent) => {
        if (!mouseLive()) return;
        this.wheel += e.deltaY;
        e.preventDefault();
      },
      { passive: false },
    );
    listen(this.element, 'contextmenu', (e) => e.preventDefault());
  }

  detach(): void {
    this.cancelTransientInput();
    this.detachFns.forEach((f) => f());
    this.detachFns = [];
    this.pad.forget();
    if (typeof document !== 'undefined' && document.pointerLockElement === this.element) document.exitPointerLock?.();
  }

  setThrottle(t: number): void {
    this.throttle = clamp(t, 0, 1);
    this.pad.lever.release();
  }

  get throttleValue(): number {
    return this.throttle;
  }

  /** The UI supplies normalized intent, never synthetic keyboard/mouse events. */
  setTouchState(change: Partial<TouchInputState>): void {
    if (!this.enabled || !this.touchActive) return;
    Object.assign(this.touch, change);
  }

  /** An on-screen action follows the same edge path as a fresh keyboard press. */
  queueCommand(action: EdgeAction): void {
    if (this.enabled) this.commandQueue.push(action);
  }

  /** Neutralize interrupted gestures and held inputs without changing the authoritative throttle. */
  cancelTransientInput(): void {
    this.held.clear();
    this.pressedQueue.length = 0;
    this.commandQueue.length = 0;
    this.mouseDX = this.mouseDY = this.wheel = this.mouseButtons = 0;
    this.stickX = this.stickY = 0;
    Object.assign(this.keys, CENTRED);
    this.touch.stickX = this.touch.stickY = this.touch.rudder = this.touch.lookX = this.touch.lookY = 0;
    this.touch.fire = this.touch.blip = false;
    this.pad.disarm();
    this.aim = null;
    this.aimState = createMouseAimState();
  }

  /** Reset mouse-aim to the aircraft's current heading (e.g. after a view change or spawn). */
  resetAim(ac: AircraftEntity): void {
    this.aim = new Vector3(0, 0, -1).applyQuaternion(ac.state.orientation);
  }

  /**
   * Take over from the AI pilot without a jolt: the throttle and the mouse stick where the AI
   * left them, key axes centred, the mouse-aim point on the nose and its instructor fresh.
   */
  syncTo(ac: AircraftEntity): void {
    this.cancelTransientInput();
    this.setThrottle(ac.controls.throttle);
    this.stickX = clamp(ac.controls.roll, -1, 1);
    this.stickY = clamp(ac.controls.pitch, -1, 1);
    this.resetAim(ac);
  }

  /**
   * Build this frame's input. `mouseSteers` should be true in views where mouse movement
   * steers (chase/cockpit); orbit/padlock use it for look.
   */
  update(dt: number, player: AircraftEntity | null, mouseSteers: boolean): InputFrame {
    const cs = this.getControls();
    if (this.lastMouseMode !== null && this.lastMouseMode !== cs.mouseMode) this.cancelTransientInput();
    this.lastMouseMode = cs.mouseMode;
    if (!this.enabled) return this.capturedFrame(cs);

    const actions = resolveHeldActions(this.held, cs.keyBindings);
    const commands = this.takeCommands(cs);
    const clearJam = commands.includes('clearJam');
    const pad = this.pad.poll(cs, dt, this, true);
    this.moveThrottle(actions, commands, pad, dt);
    if (pad) commands.push(...pad.commands);

    const keysPushed = this.moveKeys(actions, dt);
    const stick: Readonly<Axes> = pad ?? CENTRED;
    const touch = this.touchActive ? this.touchAxes(cs) : CENTRED;
    const lookDelta = this.turnHead(pad, cs, dt);
    const mouse = this.takeMouse();
    const look = (radPerPx: number) => {
      lookDelta.yaw -= mouse.dx * radPerPx * cs.mouseSensitivity;
      lookDelta.pitch -= mouse.dy * radPerPx * cs.mouseSensitivity;
    };
    this.shareWithStick(pad, mouse.left);
    const inv = cs.invertPitch ? -1 : 1;
    let stationAim: InputFrame['stationAim'];
    let flown: MouseFlying;
    if (this.stationMode) {
      const pushed = {
        keyAz: keysPushed.roll,
        keyEl: keysPushed.pitch,
        padAz: stick.roll + touch.roll,
        // readGamepad has applied invert pitch to the pad already; stationAimDelta applies it once.
        padEl: stick.pitch * inv - touch.pitch,
      };
      stationAim = this.swingGun(mouse, pushed, cs, dt, look);
      flown = { stick: CENTRED, fires: mouse.left && cs.mouseMode !== 'off', aimDirection: null };
    } else flown = this.flyByMouse(mouse, cs, dt, player, mouseSteers, look);

    // At a gun the keys and stick aim it; they don't fly (and don't reset the mouse-aim point).
    const { keys } = this;
    const manualOverride = !this.stationMode && (this.touchActive || deflected(keys) || deflected(stick) || this.stickFlies);
    if (cs.mouseMode === 'mouse-aim' && !this.stickFlies && manualOverride) {
      flown.stick = CENTRED;
      if (player && !this.touchActive) this.resetAim(player); // re-sync aim with the nose after desktop manual flying
    }
    const axes: Readonly<Axes> = this.stationMode
      ? CENTRED
      : {
          pitch: clamp(keys.pitch * inv + stick.pitch + flown.stick.pitch + touch.pitch * inv, -1, 1),
          roll: clamp(keys.roll + stick.roll + flown.stick.roll + touch.roll, -1, 1),
          yaw: clamp(keys.yaw + stick.yaw + flown.stick.yaw + touch.yaw, -1, 1),
        };
    return {
      controls: {
        ...axes,
        throttle: this.throttle,
        blip: actions.has('blip') || (this.touchActive && this.touch.blip) || !!pad?.blip,
        fireGuns: actions.has('fire') || (this.touchActive && this.touch.fire) || !!pad?.fire || flown.fires,
        clearJam: clearJam || !!pad?.clearJam,
        // Held, not an edge (lead decision): the sim drops one bomb per rising edge.
        releaseBomb: actions.has('releaseBomb') || !!pad?.releaseBomb,
      },
      commands,
      snapLook: snapLookFrom(actions) ?? pad?.snapLook ?? null,
      lookDelta,
      aimDirection: flown.aimDirection,
      manualOverride,
      stationAim,
    };
  }

  /** How far the pad and the touch screen turn the head this frame. */
  private turnHead(pad: PadFrame | null, cs: ControlSettings, dt: number): InputFrame['lookDelta'] {
    const by = { yaw: pad?.lookYaw ?? 0, pitch: pad?.lookPitch ?? 0 };
    if (this.touchActive) {
      by.yaw -= applyDeadzone(clamp(this.touch.lookX, -1, 1), cs.gamepadDeadzone) * TOUCH_LOOK_YAW_RATE * dt;
      by.pitch -= applyDeadzone(clamp(this.touch.lookY, -1, 1), cs.gamepadDeadzone) * TOUCH_LOOK_PITCH_RATE * dt;
    }
    return by;
  }

  /** What the mouse did since the last frame. It rests while the screen is touched. */
  private takeMouse(): Mouse {
    const { mouseDX: dx, mouseDY: dy, mouseButtons } = this;
    this.mouseDX = this.mouseDY = 0;
    if (this.touchActive) return { dx: 0, dy: 0, left: false, right: false };
    return { dx, dy, left: (mouseButtons & 1) !== 0, right: (mouseButtons & 2) !== 0 };
  }

  /** At a gunner's station every mouse mode aims the gun (the right button drags the view instead). */
  private swingGun(
    { dx, dy, left, right }: Mouse,
    pushed: { keyAz: number; keyEl: number; padAz: number; padEl: number },
    cs: ControlSettings,
    dt: number,
    look: (radPerPx: number) => void,
  ): InputFrame['stationAim'] {
    const aims = !right && cs.mouseMode !== 'off';
    if (!aims && (cs.mouseMode !== 'off' || left || right)) look(LOOK_RAD_PER_PX);
    return stationAimDelta({ mouseDX: aims ? dx : 0, mouseDY: aims ? dy : 0, ...pushed }, cs, dt);
  }

  /** The mouse in the pilot's seat: it swings the aim point, moves the stick or looks around. */
  private flyByMouse(
    mouse: Mouse,
    cs: ControlSettings,
    dt: number,
    player: AircraftEntity | null,
    mouseSteers: boolean,
    look: (radPerPx: number) => void,
  ): MouseFlying {
    const { dx, dy, left, right } = mouse;
    const mode = this.touchActive || this.stickFlies ? 'off' : cs.mouseMode;
    if (mode === 'mouse-aim' && player) {
      if (!this.aim) this.resetAim(player);
      if (mouseSteers && !right) this.swingAim(this.aim!, dx, dy, cs);
      else look(LOOK_RAD_PER_PX);
      const aimDirection = this.aim!.clone();
      return { stick: this.instructor(player, this.aim!, dt), fires: left, aimDirection };
    }
    if (mode === 'direct-stick') {
      if (right || !mouseSteers) look(LOOK_RAD_PER_PX);
      else {
        this.stickX = clamp(this.stickX + dx * DIRECT_STICK_PER_PX * cs.mouseSensitivity, -1, 1);
        this.stickY = clamp(this.stickY + dy * DIRECT_STICK_PER_PX * cs.mouseSensitivity * (cs.invertPitch ? -1 : 1), -1, 1);
      }
      // Mouse pulled back (down, +dy) = stick back = nose up.
      return { stick: { pitch: this.stickY, roll: this.stickX, yaw: 0 }, fires: left, aimDirection: null };
    }
    // Mouse off: drag to look around.
    if (left || right) look(DRAG_LOOK_RAD_PER_PX);
    return { stick: CENTRED, fires: false, aimDirection: null };
  }

  /**
   * Something else has the input: keep navigation edges while discarding flight intent. The
   * session decides whether the current overlay allows pause or map-close.
   */
  private capturedFrame(cs: ControlSettings): InputFrame {
    const pad = this.pad.poll(cs, 0, this, false);
    return {
      controls: { ...CENTRED, throttle: this.throttle, blip: false, fireGuns: false, clearJam: false, releaseBomb: false },
      commands: pad?.commands.filter((command) => command === 'pause' || command === 'map') ?? [],
      snapLook: null,
      lookDelta: { yaw: 0, pitch: 0 },
      aimDirection: null,
      manualOverride: false,
    };
  }

  /** Every command queued by the UI or pressed on the keyboard since the last frame. */
  private takeCommands(cs: ControlSettings): EdgeAction[] {
    const commands = this.commandQueue.splice(0);
    for (const code of this.pressedQueue.splice(0)) {
      for (const a of actionsForCode(code, cs.keyBindings)) if (EDGES.has(a)) commands.push(a as EdgeAction);
    }
    return commands;
  }

  /** Ease the flight keys' axes toward what is held; returns that. */
  private moveKeys(actions: ReadonlySet<string>, dt: number): Axes {
    const axis = (plus: string, minus: string) => Number(actions.has(plus)) - Number(actions.has(minus));
    const pushed = { pitch: axis('pitchUp', 'pitchDown'), roll: axis('rollRight', 'rollLeft'), yaw: axis('yawRight', 'yawLeft') };
    for (const a of ['pitch', 'roll', 'yaw'] as const) {
      this.keys[a] = approach(this.keys[a], pushed[a], pushed[a] === 0 ? KEY_AXIS_RETURN : KEY_AXIS_RATE, dt);
    }
    return pushed;
  }

  private moveThrottle(actions: ReadonlySet<string>, commands: readonly EdgeAction[], pad: PadFrame | null, dt: number): void {
    let t = this.throttle;
    if (actions.has('throttleUp')) t += THROTTLE_RATE * dt;
    if (actions.has('throttleDown')) t -= THROTTLE_RATE * dt;
    if (commands.includes('throttleFull')) t = 1;
    if (commands.includes('throttleCut')) t = 0;
    t -= this.wheel * THROTTLE_PER_WHEEL;
    this.wheel = 0;
    if (pad) t += pad.throttleDelta;
    t = clamp(t, 0, 1);
    this.throttle = pad && pad.lever !== null ? this.pad.lever.update(pad.lever, t) : t;
  }

  /**
   * Screen down pulls the pilot's stick back; at a gun it lowers the aim. Shaped with the same
   * dead zone and response as the pad; pitch inversion applies only at use.
   */
  private touchAxes(cs: ControlSettings): Axes {
    const shape = (v: number) => applyDeadzone(clamp(v, -1, 1), cs.gamepadDeadzone);
    return { pitch: expo(shape(this.touch.stickY)), roll: expo(shape(this.touch.stickX)), yaw: shape(this.touch.rudder) };
  }

  /**
   * Moving a flight stick takes the aircraft from the mouse for good, so that centring the
   * stick means centred controls and not the instructor's. A left click gives it back.
   */
  private shareWithStick(pad: PadFrame | null, leftDown: boolean): void {
    if (!pad || this.pad.scheme !== 'stick') this.stickFlies = false;
    else if (!this.stationMode) {
      const moved = pad.pitch !== 0 || pad.roll !== 0;
      if (!moved && !leftDown) return;
      if (this.stickFlies !== moved) {
        this.aim = null;
        this.stickX = this.stickY = 0;
      }
      this.stickFlies = moved;
    }
  }

  /** Rotate the aim direction: yaw about world up, pitch about the aim's right axis. */
  private swingAim(aim: Vector3, dx: number, dy: number, cs: ControlSettings): void {
    const sens = cs.mouseSensitivity;
    aim.applyAxisAngle(WORLD_UP, -dx * MOUSE_AIM_RAD_PER_PX * sens);
    const right = new Vector3().crossVectors(aim, WORLD_UP).normalize();
    const next = aim.clone().applyAxisAngle(right, -dy * MOUSE_AIM_RAD_PER_PX * sens * (cs.invertPitch ? -1 : 1));
    if (Math.abs(next.y) < 0.97) aim.copy(next);
    aim.normalize();
  }

  /** Stick and rudder that bring the nose to the aim point. */
  private instructor(player: AircraftEntity, aim: Vector3, dt: number): Axes {
    const out = { pitch: 0, roll: 0, yaw: 0 };
    const world = this.getWorld();
    if (world) mouseAimAssist(player, aim, this.aimState, world, this.getLevel(), dt, out);
    else mouseAimControls(player, aim, this.aimState, dt, out);
    return out;
  }
}

const deflected = (a: Readonly<Axes>): boolean => Math.abs(a.pitch) + Math.abs(a.roll) + Math.abs(a.yaw) > 0.01;
