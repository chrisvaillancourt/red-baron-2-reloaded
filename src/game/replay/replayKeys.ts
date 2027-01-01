/**
 * The replay's keys. The views keep the flight's keys (F1 cockpit, F2 chase, F3 fly-by), with F4
 * orbit and F5 free for the two the flight doesn't have. Arrows, Tab, Enter and Esc stay with the
 * bar's navigation; Space plays and pauses only while the picture, not a button, has the focus.
 */
import type { ReplayView } from './replayCameras';

export type ReplayKeyAction = 'toggle' | 'back' | 'forward' | 'slower' | 'faster' | 'next' | 'previous' | 'photo' | ReplayView;

const BY_CODE: Record<string, ReplayKeyAction> = {
  KeyK: 'toggle',
  KeyJ: 'back',
  KeyL: 'forward',
  Comma: 'slower',
  Period: 'faster',
  KeyT: 'next',
  KeyP: 'photo',
  F1: 'cockpit',
  F2: 'chase',
  F3: 'flyby',
  F4: 'orbit',
  F5: 'free',
};

/** The action a key press asks for, or null. `onPicture`: the canvas has the focus. */
export function replayKey(
  e: Pick<KeyboardEvent, 'code' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>,
  onPicture: boolean,
): ReplayKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.code === 'Space') return onPicture ? 'toggle' : null;
  const a = BY_CODE[e.code] ?? null;
  if (a === 'next' && e.shiftKey) return 'previous';
  return a;
}

/** The replay's and photo mode's controls, for the Pilot's Notes: key, what it does. */
export const REPLAY_KEYS: readonly [string, string][] = [
  ['K, or Space on the picture', 'Play or pause'],
  ['J / L', 'Back or on 10 seconds'],
  [', / .', 'Slower or faster, ¼× to 4×'],
  ['T / Shift+T, [ / ]', 'Next or previous aircraft'],
  ['F1–F5', 'Cockpit, chase, fly-by, orbit, free camera'],
  ['P', 'Photo mode'],
  ['Drag, wheel or pinch', 'Turn the camera; zoom'],
  ['W A S D, R F', 'Fly the free camera'],
  ['Q / E', 'Roll the photograph'],
  ['Right stick, LT / RT', 'Turn the camera; zoom or fly'],
  ['X / Y, LB / RB', 'Play or pause / camera; aircraft'],
  ['Esc / B', 'Leave photo mode, then the replay'],
];
