/**
 * Controller prompts for flight. The hint sentences, the Flying Manual's controller tables
 * and the Flying School's pad lines are all built from `PAD_PROMPTS` (standard controllers)
 * and `stickPrompts` (the Logitech Extreme 3D, with the player's own button layout). Each row also records the effect it claims,
 * which flightPrompts.test.ts checks against `readGamepad` and `readFlightStick`
 * (src/game/padMapping.ts), so the text cannot drift from the mapping.
 */
import type { EdgeAction } from './actions';
import { stickAction, stickActionLabel, stickButtonFor, stickButtonName, type StickAction } from './stickButtons';

/** What a control claims to do; checked against the mapping's output. */
export type PadEffect =
  /** One edge command per button in `buttons`, in order. */
  | { commands: EdgeAction[] }
  /** A held PadFrame flag. */
  | { held: 'fire' | 'blip' | 'releaseBomb' | 'clearJam' }
  /** Left stick: roll and pitch, or a gun's swing (station aim); right stick: look. */
  | { stick: 'flight' | 'aim' | 'look' }
  /** A flight stick's own axes: twist is rudder, the lever sets the throttle, the hat looks. */
  | { axis: 'twist' | 'lever' | 'hat' }
  /** The first button moves the value by `first`'s sign, the second the other way. */
  | { signed: 'yaw' | 'throttleDelta'; first: -1 | 1 };

export interface PadPrompt {
  /** Glyph shown in tables: 'RT', 'LB / RB', 'Left stick'. */
  glyph: string;
  /** The control's name in a sentence: 'RT', 'LB/RB', 'left stick'. */
  name: string;
  /** Button indices: standard-mapping, or a flight stick's printed number less one. None for an axis. */
  buttons: number[];
  /** A stick button's action. */
  action?: StickAction;
  /** Sentence fragment after `name` in the pilot's seat ('fires'). */
  pilot: string;
  /** At a gun; undefined means the same as the pilot, null means nothing to say there. */
  gunner?: string | null;
  /** In bombsight view (either seat), replacing the seat's fragment. */
  bombsight?: string;
  /** Description for the Flying Manual's table. */
  doc: string;
  effect: { pilot: PadEffect; gunner?: PadEffect; bombsight?: PadEffect };
}

export const PAD_PROMPTS: readonly PadPrompt[] = [
  {
    glyph: 'Left stick',
    name: 'left stick',
    buttons: [],
    pilot: 'flies',
    gunner: 'aims',
    doc: 'Pilot: pitch & roll. At a gun: aim the gun.',
    effect: { pilot: { stick: 'flight' }, gunner: { stick: 'aim' } },
  },
  { glyph: 'Right stick', name: 'right stick', buttons: [], pilot: 'looks', doc: 'Look around', effect: { pilot: { stick: 'look' } } },
  {
    glyph: 'LB / RB',
    name: 'LB/RB',
    buttons: [4, 5],
    pilot: 'steer rudder',
    gunner: 'change crew station',
    doc: 'Pilot: left / right rudder. At a gun: previous / next crew station.',
    effect: { pilot: { signed: 'yaw', first: -1 }, gunner: { commands: ['stationPrev', 'stationNext'] } },
  },
  { glyph: 'RT', name: 'RT', buttons: [7], pilot: 'fires', doc: 'Fire the guns while held', effect: { pilot: { held: 'fire' } } },
  {
    glyph: 'LT',
    name: 'LT',
    buttons: [6],
    pilot: 'blips',
    gunner: null,
    doc: 'Blip switch while held',
    effect: { pilot: { held: 'blip' } },
  },
  { glyph: 'A', name: 'A', buttons: [0], pilot: 'clears a jam', doc: 'Hammer a jammed gun', effect: { pilot: { held: 'clearJam' } } },
  {
    glyph: 'X',
    name: 'X',
    buttons: [2],
    pilot: 'cycles target',
    bombsight: 'held releases a bomb instead of cycling target',
    doc: 'Cycle target. In bombsight view: hold to release a bomb.',
    effect: { pilot: { commands: ['nextTarget'] }, bombsight: { held: 'releaseBomb' } },
  },
  { glyph: 'Y', name: 'Y', buttons: [3], pilot: 'padlocks', doc: 'Padlock view', effect: { pilot: { commands: ['viewPadlock'] } } },
  {
    glyph: 'R3',
    name: 'R3',
    buttons: [11],
    pilot: 'padlocks the nearest enemy',
    doc: 'Padlock nearest enemy',
    effect: { pilot: { commands: ['padlockNearest'] } },
  },
  {
    glyph: 'B',
    name: 'B',
    buttons: [1],
    pilot: 'selects chase view',
    gunner: 'returns to the pilot',
    doc: 'Pilot: chase view. At a gun: return to the pilot. On a pause card: back.',
    effect: { pilot: { commands: ['viewChase'] }, gunner: { commands: ['stationPilot'] } },
  },
  {
    glyph: 'L3',
    name: 'L3',
    buttons: [10],
    pilot: 'selects cockpit view',
    gunner: 'looks along the gun',
    doc: 'Pilot: cockpit view. At a gun: look along the gun.',
    effect: { pilot: { commands: ['viewCockpit'] }, gunner: { commands: ['viewCockpit'] } },
  },
  {
    glyph: 'View / Back',
    name: 'View',
    buttons: [8],
    pilot: 'opens the map',
    doc: 'Open or close the map. B also closes it.',
    effect: { pilot: { commands: ['map'] } },
  },
  {
    glyph: 'Menu / Start',
    name: 'Menu',
    buttons: [9],
    pilot: 'pauses',
    doc: 'Pause. The pause card’s Flight actions lists the other commands.',
    effect: { pilot: { commands: ['pause'] } },
  },
  {
    glyph: 'D-pad ↑ / ↓',
    name: 'D-pad up/down',
    buttons: [12, 13],
    pilot: 'changes throttle',
    gunner: null,
    doc: 'Throttle up / down',
    effect: { pilot: { signed: 'throttleDelta', first: 1 } },
  },
  {
    glyph: 'D-pad ← / →',
    name: 'D-pad left/right',
    buttons: [14, 15],
    pilot: 'changes time compression',
    doc: 'Normal time / compress time',
    effect: { pilot: { commands: ['timeNormal', 'timeCompress'] } },
  },
];

/** The Logitech Extreme 3D's axes, which no setting changes. */
const STICK_AXES: readonly PadPrompt[] = [
  {
    glyph: 'Stick',
    name: 'stick',
    buttons: [],
    pilot: 'flies',
    gunner: 'aims',
    doc: 'Pilot: pitch & roll. At a gun: aim the gun.',
    effect: { pilot: { stick: 'flight' }, gunner: { stick: 'aim' } },
  },
  {
    glyph: 'Twist',
    name: 'twist',
    buttons: [],
    pilot: 'steers rudder',
    gunner: null,
    doc: 'Left / right rudder',
    effect: { pilot: { axis: 'twist' } },
  },
  {
    glyph: 'Lever',
    name: 'lever',
    buttons: [],
    pilot: 'sets throttle',
    gunner: null,
    doc: 'Throttle, forward for full. Takes effect once you move it.',
    effect: { pilot: { axis: 'lever' } },
  },
  {
    glyph: 'Hat',
    name: 'hat',
    buttons: [],
    pilot: 'looks around',
    doc: 'Look around while held, from the cockpit or a gun',
    effect: { pilot: { axis: 'hat' } },
  },
];

/** What a button does, as a sentence fragment after its name; then at a gun, where that differs. */
const STICK_VERBS: Record<Exclude<StickAction, 'none'>, [pilot: string, gunner?: string | null]> = {
  fire: ['fires'],
  blip: ['blips', null],
  throttleFull: ['sets full throttle', null],
  throttleCut: ['cuts the throttle', null],
  clearJam: ['clears a jam'],
  viewCockpit: ['selects cockpit view', 'looks along the gun'],
  viewChase: ['selects chase or orbit view'],
  viewToggle: ['switches cockpit/chase view', 'switches gun/chase view'],
  viewPadlock: ['padlocks the target'],
  viewTarget: ['selects target view'],
  viewFlyby: ['selects fly-by view'],
  nextTarget: ['cycles target'],
  padlockNearest: ['padlocks the nearest enemy'],
  timeCompress: ['compresses time'],
  timeNormal: ['returns to normal time'],
  pause: ['pauses'],
  map: ['opens the map'],
  endFlight: ['ends the flight'],
  wingmenMenu: ['shows wingman orders'],
  wingmenAttack: ['sends wingmen at your target'],
  wingmenEngage: ['lets wingmen engage'],
  wingmenFormUp: ['forms wingmen up'],
  wingmenCover: ['calls wingmen to cover you'],
  wingmenHome: ['sends wingmen home'],
  toggleHud: ['shows or hides the HUD'],
  stationNext: ['takes the next crew station'],
  stationPrev: ['takes the previous crew station'],
  stationPilot: ['returns to the pilot'],
  releaseBomb: ['held releases a bomb'],
  viewBombsight: ['opens or closes the bombsight'],
};

function stickEffect(action: StickAction): PadEffect {
  return action === 'fire' || action === 'blip' || action === 'clearJam' || action === 'releaseBomb'
    ? { held: action }
    : { commands: [action as EdgeAction] };
}

function stickButtonPrompt(buttons: readonly StickAction[], i: number): PadPrompt | null {
  const action = stickAction(buttons, i, {});
  if (action === 'none' || !STICK_VERBS[action]) return null; // unknown: from another version's settings
  const gun = stickAction(buttons, i, { stationMode: true }) as keyof typeof STICK_VERBS;
  const bombs = stickAction(buttons, i, { bombsightMode: true }) !== action;
  const [pilot, gunner] = STICK_VERBS[action];
  const name = stickButtonName(i);
  return {
    glyph: i === 0 ? 'Trigger' : name,
    name,
    buttons: [i],
    action,
    pilot,
    gunner: gun === action ? gunner : STICK_VERBS[gun][0],
    bombsight: bombs ? 'held releases a bomb instead' : undefined,
    doc: `${stickActionLabel(action)}${gun === action ? '' : `. At a gun: ${stickActionLabel(gun).toLowerCase()}`}${bombs ? '. In bombsight view: hold to release a bomb' : ''}`,
    effect: {
      pilot: stickEffect(action),
      gunner: gun === action ? undefined : stickEffect(gun),
      bombsight: bombs ? { held: 'releaseBomb' } : undefined,
    },
  };
}

let built: { buttons: readonly StickAction[]; prompts: readonly PadPrompt[] } | null = null;

/** The Logitech Extreme 3D's prompts for a button layout. The last one is kept: the HUD asks every frame. */
export function stickPrompts(buttons: readonly StickAction[]): readonly PadPrompt[] {
  if (built?.buttons !== buttons) {
    built = { buttons, prompts: [...STICK_AXES, ...buttons.map((_, i) => stickButtonPrompt(buttons, i)).filter((p) => p !== null)] };
  }
  return built.prompts;
}

/** How to reach every other command: pause, whose card has Flight actions. */
export function flightActionsPath(stick: readonly StickAction[] | null = null): string {
  return stick
    ? `For other actions, press ${stickButtonFor(stick, 'pause') ?? 'Esc'} and choose Flight actions with the trigger; 2 backs out.`
    : 'For other actions, press Menu and choose Flight actions; B backs out.';
}

/** The fragment a row contributes in a context, or null when it has none there. */
export function padPromptText(p: PadPrompt, atGun: boolean, bombsight: boolean): string | null {
  if (bombsight && p.bombsight) return p.bombsight;
  return atGun && p.gunner !== undefined ? p.gunner : p.pilot;
}

/** The effect a row claims in a context (the one its text describes). */
export function padPromptEffect(p: PadPrompt, atGun: boolean, bombsight: boolean): PadEffect {
  if (bombsight && p.bombsight && p.effect.bombsight) return p.effect.bombsight;
  return (atGun && p.effect.gunner) || p.effect.pilot;
}

const prefix = (atGun: boolean, bombsight: boolean) =>
  bombsight ? (atGun ? 'At the gunner’s bombsight' : 'Pilot in bombsight view') : atGun ? 'Gunner' : 'Pilot';

/** The controller hint for the current flight control context; `stick` is a flight stick's button layout. */
export function controllerFlightHint(atGun: boolean, bombsight: boolean, stick: readonly StickAction[] | null = null): string {
  const parts: string[] = [];
  for (const p of stick ? stickPrompts(stick) : PAD_PROMPTS) {
    const text = padPromptText(p, atGun, bombsight);
    if (text) parts.push(`${p.name} ${text}`);
  }
  return `${prefix(atGun, bombsight)}: ${parts.join('; ')}. ${flightActionsPath(stick)}`;
}
