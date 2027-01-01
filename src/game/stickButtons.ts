/**
 * What a flight stick's twelve buttons do: the default layout, the player's own (Options →
 * Joystick), and the few actions that change at a gun or through the bombsight. Pure, and free
 * of flight code, so the menus read the same table as the flight.
 */
import type { ControlSettings } from '../core/types';
import { ACTIONS, type ActionGroup, actionLabel } from '../ui/bindings';
import type { EdgeAction } from './actions';

/** An edge command, a held control, or nothing. */
export type StickAction = EdgeAction | 'fire' | 'blip' | 'none';

/** By button: the number printed on the stick, less one. */
export const DEFAULT_STICK_BUTTONS: readonly StickAction[] = [
  'fire',
  'viewToggle',
  'blip',
  'clearJam',
  'viewPadlock',
  'padlockNearest',
  'nextTarget',
  'viewChase',
  'map',
  'pause',
  'timeNormal',
  'timeCompress',
];

/** The layout in force: the player's, or the default until they change it. */
export function stickButtons(cs: Pick<ControlSettings, 'stickButtons'>): readonly StickAction[] {
  return Array.isArray(cs.stickButtons) ? (cs.stickButtons as StickAction[]) : DEFAULT_STICK_BUTTONS;
}

export interface StickContext {
  stationMode?: boolean;
  bombsightMode?: boolean;
}

/** At a gun these pilot's actions give way to the crew's. */
const AT_GUN: Partial<Record<StickAction, StickAction>> = {
  viewPadlock: 'stationPrev',
  padlockNearest: 'stationNext',
  viewChase: 'stationPilot',
};
const IN_BOMBSIGHT: Partial<Record<StickAction, StickAction>> = { viewToggle: 'releaseBomb' };

/**
 * What a button does here. An action that changes with the context keeps its own meaning when
 * the action it would become has a button of its own.
 */
export function stickAction(buttons: readonly StickAction[], button: number, context: StickContext): StickAction {
  const action = buttons[button] ?? 'none';
  const here = (context.bombsightMode ? IN_BOMBSIGHT[action] : undefined) ?? (context.stationMode ? AT_GUN[action] : undefined);
  return here && !buttons.includes(here) ? here : action;
}

/** A new layout with `action` on `button`. The button that had it takes this one's old action. */
export function assignStickButton(buttons: readonly StickAction[], button: number, action: StickAction): StickAction[] {
  const next = DEFAULT_STICK_BUTTONS.map((_, i) => buttons[i] ?? 'none');
  const other = action === 'none' ? -1 : next.indexOf(action);
  if (other !== -1) next[other] = next[button];
  next[button] = action;
  return next;
}

/** A button's name in a sentence: "trigger", "2". */
export function stickButtonName(button: number): string {
  return button === 0 ? 'trigger' : String(button + 1);
}

/** The name of the button an action is on, or null. */
export function stickButtonFor(buttons: readonly StickAction[], action: StickAction): string | null {
  const i = buttons.indexOf(action);
  return i === -1 ? null : stickButtonName(i);
}

export function stickActionLabel(action: StickAction): string {
  return action === 'none' ? 'Nothing' : action === 'viewToggle' ? 'Switch cockpit / chase view' : actionLabel(action);
}

/** Key actions a button can't stand in for: the stick, twist, lever and hat have them. */
const AXIS_ACTIONS = new Set([
  'pitchUp',
  'pitchDown',
  'rollLeft',
  'rollRight',
  'yawLeft',
  'yawRight',
  'throttleUp',
  'throttleDown',
  'lookLeft',
  'lookRight',
  'lookBack',
  'lookUp',
]);

/** Everything a button can do, grouped as the key bindings are. */
export const STICK_ACTION_CHOICES: { group: ActionGroup; actions: StickAction[] }[] = (
  ['Weapons', 'Views', 'Engine', 'Crew', 'Wingmen', 'Game'] as const
).map((group) => ({
  group,
  actions: [
    ...(group === 'Views' ? (['viewToggle'] as const) : []),
    ...ACTIONS.filter((a) => a.group === group && !AXIS_ACTIONS.has(a.id)).map((a) => a.id as StickAction),
  ],
}));
