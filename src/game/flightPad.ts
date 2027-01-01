/**
 * The one gamepad or flight stick that flies: which device it is, and whether it may speak yet.
 * Controls held through the launch, a menu, or a change of device do nothing until everything
 * on it has been at rest once ("armed").
 */
import type { ControlSettings } from '../core/types';
import { createStickAxes, isFlightPad, isFlightStick, LeverThrottle, readStickAxes, StickCentre, type PadScheme } from './flightStick';
import {
  createPadFrame,
  isPressed,
  readFlightStick,
  readGamepad,
  STICK_DEADZONE_SCALE,
  type PadContext,
  type PadFrame,
  type PadLike,
} from './padMapping';
import { stickAction, stickButtons } from './stickButtons';

export type PadOwner = Readonly<{ index: number; id: string }>;

/** Standard-mapping X: target cycle, or bomb release in bombsight view. */
const PAD_X = 2;
/** A stick rests within this of its centre even with the dead zone set to nothing. */
const MIN_REST_TOLERANCE = 0.05;

export class FlightPad {
  /** A stick's throttle lever. */
  readonly lever = new LeverThrottle();
  /** Reused by every poll; its `pressed` is also the button history that edges are found from. */
  private readonly frame = createPadFrame();
  private readonly stickAxes = createStickAxes();
  private stickCentre = new StickCentre();
  private _owner: PadOwner | null = null;
  private _scheme: PadScheme = 'pad';
  private _used = false;
  private armed = false;
  private lost = false;
  /** The pad that was flying when it was lost: back again, it takes over from one that has done nothing since. */
  private dropped: PadOwner | null = null;
  /** The bomb button was held when its meaning changed: it waits for release. */
  private bombLatched = false;
  private wasEnabled: boolean | null = null;

  constructor(
    private readonly getControls: () => ControlSettings,
    /** Owns the flight from the start, instead of the first pad or flight stick found. */
    initial: Gamepad | null,
  ) {
    if (initial?.connected && initial.mapping === 'standard') this.adopt(initial);
  }

  get owner(): PadOwner | null {
    return this._owner;
  }

  /** Which control table the owner follows. */
  get scheme(): PadScheme {
    return this._scheme;
  }

  /** The owner has produced input since it armed (held launch controls don't count). */
  get used(): boolean {
    return this._used;
  }

  /** The owner itself, never another pad. */
  current(): Gamepad | null {
    if (!this._owner || typeof navigator === 'undefined' || !navigator.getGamepads) return null;
    for (const pad of navigator.getGamepads()) if (pad?.connected && isFlightPad(pad) && this.owns(pad)) return pad;
    return null;
  }

  onConnected(pad: Gamepad): void {
    if (!this.getControls().gamepadEnabled || !isFlightPad(pad) || !pad.connected) return;
    if (!this._owner || this.canReturn(pad)) this.adopt(pad);
    else if (this.owns(pad)) {
      this.armed = false;
      this.remember(pad);
    }
  }

  onDisconnected(pad: Gamepad): void {
    if (this.owns(pad)) this.lose();
  }

  /** True once after an owner that had been used was lost. An idle one may switch itself off unnoticed. */
  consumeLoss(): boolean {
    const { lost } = this;
    this.lost = false;
    return lost;
  }

  /** Nothing held now counts until it is released. */
  disarm(): void {
    this.armed = false;
    this.bombLatched = false;
    const pad = this.current();
    if (pad) this.remember(pad);
  }

  /** The bomb button is about to mean something else; if it is held, it waits for release. */
  latchBombButton(): void {
    if (this.bombButtonHeld()) this.bombLatched = true;
  }

  forget(): void {
    this._owner = null;
    this._used = false;
    this.armed = false;
    this.frame.pressed.length = 0;
  }

  /**
   * This frame's input, or null without a pad. `live` is false while something else has the
   * input: the pad then can't arm. The frame returned is reused by the next poll.
   */
  poll(cs: ControlSettings, dt: number, context: PadContext, live: boolean): PadFrame | null {
    if (this.wasEnabled !== null && this.wasEnabled !== cs.gamepadEnabled) {
      this.armed = false;
      const pad = this.current();
      if (pad) this.remember(pad);
    }
    this.wasEnabled = cs.gamepadEnabled;
    if (!cs.gamepadEnabled || typeof navigator === 'undefined' || !navigator.getGamepads) return null;
    const pad = this.returning() ?? this.current() ?? this.findNew();
    if (!pad) return null;

    const stick = this._scheme === 'stick';
    const axesAtRest = stick ? this.readStick(pad, cs, dt, live) : this.axesAtRest(pad, cs);
    // The mappers read each history slot before overwriting it, so reuse its pressed storage.
    const frame = stick
      ? readFlightStick(pad, this.stickAxes, this.frame.pressed, cs, context, this.frame)
      : readGamepad(pad, this.frame.pressed, cs, dt, context, this.frame);
    if (this.bombLatched) {
      // Held across a change of meaning: the history already blocks its edge.
      if (this.bombButtonHeld()) frame.releaseBomb = false;
      else this.bombLatched = false;
    }
    const anyButton = frame.pressed.includes(true);
    if (this.armed) {
      if (anyButton || (stick ? frame.roll || frame.pitch || frame.yaw || frame.snapLook : !axesAtRest)) this._used = true;
    } else {
      this.armed = live && axesAtRest && !anyButton;
      neutralize(frame);
    }
    return frame;
  }

  private owns(pad: Gamepad): boolean {
    return pad.index === this._owner?.index && pad.id === this._owner.id;
  }

  private adopt(pad: Gamepad): void {
    if (this.canReturn(pad)) this.dropped = null;
    this._owner = Object.freeze({ index: pad.index, id: pad.id });
    this._scheme = isFlightStick(pad) ? 'stick' : 'pad';
    this.stickCentre = new StickCentre();
    this.lever.release();
    this.armed = false;
    this.remember(pad);
  }

  private lose(): void {
    if (this._used) {
      this.lost = true;
      this.dropped = this._owner;
    }
    this.forget();
  }

  private canReturn(pad: Gamepad): boolean {
    return !this._used && pad.index === this.dropped?.index && pad.id === this.dropped.id;
  }

  /** The dropped pad if it is back: the flight is its own again. */
  private returning(): Gamepad | null {
    if (!this.dropped || this._used) return null;
    for (const pad of navigator.getGamepads()) {
      if (!pad?.connected || !isFlightPad(pad) || !this.canReturn(pad)) continue;
      this.adopt(pad);
      return pad;
    }
    return null;
  }

  /** The owner is gone, if there was one: take the first pad or stick that can fly. */
  private findNew(): Gamepad | null {
    if (this._owner) this.lose();
    for (const pad of navigator.getGamepads()) {
      if (!pad?.connected || !isFlightPad(pad)) continue;
      this.adopt(pad);
      return pad;
    }
    return null;
  }

  /** Take its buttons as they are now for history, so none of them is a new press. */
  private remember(pad: PadLike): void {
    const { pressed } = this.frame;
    pressed.length = pad.buttons.length;
    for (let i = 0; i < pad.buttons.length; i++) pressed[i] = isPressed(pad.buttons[i]);
  }

  private bombButtonHeld(): boolean {
    const { pressed } = this.frame;
    if (this._scheme === 'pad') return !!pressed[PAD_X];
    const buttons = stickButtons(this.getControls());
    return pressed.some((held, i) => held && stickAction(buttons, i, { bombsightMode: true }) === 'releaseBomb');
  }

  private axesAtRest(pad: PadLike, cs: ControlSettings): boolean {
    for (let i = 0; i < 4; i++) if (Math.abs(pad.axes[i] ?? 0) > cs.gamepadDeadzone) return false;
    return true;
  }

  /** Read and centre a stick's axes; true if they are at rest (only looked at until it arms). */
  private readStick(pad: PadLike, cs: ControlSettings, dt: number, live: boolean): boolean {
    readStickAxes(pad.axes, this.stickAxes);
    let atRest = true;
    // At rest is learned from the raw axes, so settle before centring them.
    if (!this.armed) {
      const dz = cs.gamepadDeadzone;
      atRest =
        live &&
        this.stickAxes.hat === null &&
        this.stickCentre.settle(
          this.stickAxes,
          Math.max(dz * STICK_DEADZONE_SCALE, MIN_REST_TOLERANCE),
          Math.max(dz, MIN_REST_TOLERANCE),
          dt,
        );
    }
    this.stickCentre.apply(this.stickAxes);
    return atRest;
  }
}

/** An unarmed pad: nothing but a fresh press of pause or map gets through. */
function neutralize(frame: PadFrame): void {
  frame.roll = frame.pitch = frame.yaw = frame.lookYaw = frame.lookPitch = frame.throttleDelta = 0;
  frame.lever = frame.snapLook = null;
  frame.fire = frame.blip = frame.clearJam = frame.releaseBomb = false;
  let count = 0;
  for (const command of frame.commands) if (command === 'pause' || command === 'map') frame.commands[count++] = command;
  frame.commands.length = count;
}
