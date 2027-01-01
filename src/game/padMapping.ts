/** What the buttons and axes of a gamepad or flight stick do in flight. */
import type { ControlSettings } from '../core/types';
import { snapLookFrom, type EdgeAction } from './actions';
import { applyDeadzone, expo } from './axis';
import type { StickAxes } from './flightStick';
import { stickAction, stickButtons } from './stickButtons';

/** Throttle travel per second under a held key or button. */
export const THROTTLE_RATE = 0.5;

/** Minimal slice of the Gamepad API the mapping reads (lets tests pass a virtual pad). */
export interface PadLike {
  axes: readonly number[];
  buttons: readonly { pressed: boolean; value: number }[];
}

/** Whether a button, or an analogue trigger, counts as held. */
export const isPressed = (b: PadLike['buttons'][number]): boolean => b.pressed || b.value > 0.4;

/** What the player is doing, which changes what some buttons mean. */
export interface PadContext {
  readonly stationMode?: boolean;
  readonly bombsightMode?: boolean;
  readonly mapMode?: boolean;
}

export interface PadFrame {
  roll: number;
  pitch: number;
  yaw: number;
  lookYaw: number;
  lookPitch: number;
  fire: boolean;
  blip: boolean;
  clearJam: boolean;
  /** Held X (a stick's bomb button) in bombsight context; the sim consumes its rising edge. */
  releaseBomb: boolean;
  throttleDelta: number;
  /** A stick's throttle lever, 0..1; null without one, or at a gun (the AI pilot's throttle). */
  lever: number | null;
  /** A stick's hat, as the look keys report it. */
  snapLook: { yaw: number; pitch: number } | null;
  commands: EdgeAction[];
  /** Button states to pass back as `prev` next frame (edge detection). */
  pressed: boolean[];
}

/**
 * Standard-mapping gamepad → flight controls. Left stick flies (back = nose
 * up), right stick looks, bumpers are rudder, RT fires, LT is the blip
 * switch, D-pad up/down is throttle, A hammers a jammed gun, X/Y/R3 cycle
 * target / padlock / padlock nearest, B/L3 chase/cockpit view, Back = map,
 * Start = pause, D-pad left/right = time compression off/on. Keep the
 * Flying School card (src/ui/flyingSchool.ts) in step with this table.
 */
export function readGamepad(
  pad: PadLike,
  prev: readonly boolean[],
  cs: ControlSettings,
  dt: number,
  context: PadContext = {},
  out: PadFrame = createPadFrame(),
): PadFrame {
  const dz = cs.gamepadDeadzone;
  let edges = 0;
  for (let i = 0; i < pad.buttons.length; i++) {
    const held = isPressed(pad.buttons[i]);
    if (i < 32 && held && !prev[i]) edges |= 1 << i;
    out.pressed[i] = held;
  }
  out.pressed.length = pad.buttons.length;
  const pressed = out.pressed;
  const commands = out.commands;
  commands.length = 0;
  if (edges & (1 << 2)) commands.push(context.bombsightMode ? 'releaseBomb' : 'nextTarget');
  if (edges & (1 << 3)) commands.push('viewPadlock');
  if (edges & (1 << 11)) commands.push('padlockNearest');
  // Over a map that does not capture flight input, B closes it and does nothing else.
  if (edges & (1 << 1)) commands.push(context.mapMode ? 'map' : context.stationMode ? 'stationPilot' : 'viewChase');
  // A fresh crew B returns control to the pilot, overriding this frame's seat cycling.
  if (context.stationMode && !(edges & (1 << 1))) {
    if (edges & (1 << 4)) commands.push('stationPrev');
    if (edges & (1 << 5)) commands.push('stationNext');
  }
  if (edges & (1 << 10)) commands.push('viewCockpit');
  if (edges & (1 << 8)) commands.push('map');
  if (edges & (1 << 9)) commands.push('pause');
  if (edges & (1 << 14)) commands.push('timeNormal');
  if (edges & (1 << 15)) commands.push('timeCompress');
  out.roll = expo(applyDeadzone(pad.axes[0] ?? 0, dz));
  out.pitch = expo(applyDeadzone(pad.axes[1] ?? 0, dz)) * (cs.invertPitch ? -1 : 1);
  out.yaw = context.stationMode ? 0 : Number(!!pressed[5]) - Number(!!pressed[4]);
  out.lookYaw = -applyDeadzone(pad.axes[2] ?? 0, dz) * 2.5 * dt;
  out.lookPitch = -applyDeadzone(pad.axes[3] ?? 0, dz) * 2.0 * dt;
  out.fire = !!pressed[7];
  out.blip = !!pressed[6];
  out.releaseBomb = !!context.bombsightMode && !!pressed[2];
  out.clearJam = !!(edges & 1);
  out.throttleDelta = (Number(!!pressed[12]) - Number(!!pressed[13])) * THROTTLE_RATE * dt;
  out.lever = null;
  out.snapLook = null;
  return out;
}

export function createPadFrame(): PadFrame {
  return {
    roll: 0,
    pitch: 0,
    yaw: 0,
    lookYaw: 0,
    lookPitch: 0,
    fire: false,
    blip: false,
    releaseBomb: false,
    clearJam: false,
    throttleDelta: 0,
    lever: null,
    snapLook: null,
    commands: [],
    pressed: [],
  };
}

/** A stick's x and y need less dead zone than the thumbsticks the setting is tuned for. */
export const STICK_DEADZONE_SCALE = 0.5;

/** The hat's eight directions as look keys, clockwise from forward. */
const HAT_LOOK = [
  ['lookUp'],
  ['lookUp', 'lookRight'],
  ['lookRight'],
  ['lookRight', 'lookBack'],
  ['lookBack'],
  ['lookBack', 'lookLeft'],
  ['lookLeft'],
  ['lookLeft', 'lookUp'],
].map((actions) => snapLookFrom(new Set(actions)));

/**
 * Logitech Extreme 3D → flight controls. `axes` are already centred. The stick flies (back =
 * nose up), twist is rudder, the lever is throttle, the hat looks around; the buttons do what
 * the layout in the settings says here (stickButtons.ts). `stickPrompts` (flightPrompts.ts)
 * describes the same.
 */
export function readFlightStick(
  pad: Pick<PadLike, 'buttons'>,
  axes: StickAxes,
  prev: readonly boolean[],
  cs: ControlSettings,
  context: PadContext = {},
  out: PadFrame = createPadFrame(),
): PadFrame {
  const commands = out.commands;
  commands.length = 0;
  const buttons = stickButtons(cs);
  out.fire = out.blip = out.releaseBomb = out.clearJam = false;
  for (let i = 0; i < pad.buttons.length; i++) {
    const held = isPressed(pad.buttons[i]);
    const fresh = held && !prev[i];
    out.pressed[i] = held;
    if (!held) continue;
    const action = stickAction(buttons, i, context);
    if (action === 'none') continue;
    else if (action === 'fire') out.fire = true;
    else if (action === 'blip') out.blip = true;
    else if (action === 'clearJam') out.clearJam ||= fresh;
    else {
      if (action === 'releaseBomb') out.releaseBomb = true;
      if (fresh) commands.push(action);
    }
  }
  out.pressed.length = pad.buttons.length;
  const dz = cs.gamepadDeadzone;
  out.roll = expo(applyDeadzone(axes.x, dz * STICK_DEADZONE_SCALE));
  out.pitch = expo(applyDeadzone(axes.y, dz * STICK_DEADZONE_SCALE)) * (cs.invertPitch ? -1 : 1);
  out.yaw = context.stationMode ? 0 : expo(applyDeadzone(axes.twist, dz));
  out.lookYaw = out.lookPitch = out.throttleDelta = 0;
  out.lever = context.stationMode ? null : axes.lever;
  out.snapLook = axes.hat === null ? null : HAT_LOOK[axes.hat];
  return out;
}
