import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { DEFAULT_SETTINGS } from '../../core/settings';
import type { GameSettings } from '../../core/types';
import { DEFAULT_STICK_BUTTONS } from '../../game/stickButtons';
import { joystickOptions } from './joystickOptions';

const stick = {
  id: 'Logitech Extreme 3D (Vendor: 046d Product: c215)',
  index: 0,
  connected: true,
  mapping: '',
  axes: new Array(10).fill(0),
  buttons: Array.from({ length: 12 }, () => ({ pressed: false, value: 0 })),
};
let pads: unknown[] = [];
let settings: GameSettings;
const toast = vi.fn();
const own = Object.getOwnPropertyDescriptor(navigator, 'getGamepads');

function open(): void {
  document.body.replaceChildren(
    joystickOptions({
      settings: () => settings,
      updateSettings: (mutate) => mutate(settings),
      toast,
      confirm: async () => true,
    }),
  );
}
beforeEach(() => {
  settings = structuredClone(DEFAULT_SETTINGS);
  pads = [];
  toast.mockClear();
  for (const b of stick.buttons) b.pressed = false;
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => pads });
});
afterEach(() => {
  document.body.replaceChildren();
  if (own) Object.defineProperty(navigator, 'getGamepads', own);
  else delete (navigator as { getGamepads?: unknown }).getGamepads;
});
const row = (n: number) => document.querySelector<HTMLElement>(`[data-stick-button="${n}"]`)!;
const select = (n: number) => row(n).querySelector('select')!;

it('shows the layout, says what changes at a gun, and lights the row of a pressed button', async () => {
  open();
  await expect
    .element(page.getByRole('status'))
    .toHaveTextContent('No joystick seen yet. Plug in a Logitech Extreme 3D and press any button on it.');
  expect([1, 2, 7].map((n) => select(n).value)).toEqual(['fire', 'viewToggle', 'nextTarget']);
  expect(row(5).textContent).toContain('At a gun: previous crew station');
  expect(row(2).textContent).toContain('In the bombsight: release bomb');
  pads = [stick];
  stick.buttons[6].pressed = true;
  await expect.element(page.getByRole('status')).toHaveTextContent('Logitech Extreme 3D connected.');
  expect(row(7).classList.contains('pressed')).toBe(true);
  expect(row(8).classList.contains('pressed')).toBe(false);
  settings.controls.gamepadEnabled = false;
  await expect
    .element(page.getByRole('status'))
    .toHaveTextContent('Logitech Extreme 3D connected, but Gamepad is off under Controls, so it won’t fly.');
});

it('a choice is saved, swaps with the button that had it, and keeps the focus', async () => {
  open();
  select(2).focus();
  await userEvent.selectOptions(select(2), 'nextTarget');
  expect(settings.controls.stickButtons!.slice(0, 7)).toEqual([
    'fire',
    'nextTarget',
    'blip',
    'clearJam',
    'viewPadlock',
    'padlockNearest',
    'viewToggle',
  ]);
  expect(select(7).value).toBe('viewToggle');
  expect(row(7).textContent).toContain('In the bombsight: release bomb');
  expect(row(2).textContent).not.toContain('In the bombsight');
  expect(document.activeElement).toBe(select(2));
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Button 7 now has “Switch cockpit / chase view”.'));

  await userEvent.selectOptions(select(3), 'none');
  expect(settings.controls.stickButtons![2]).toBe('none');
});

it('stepping through the options with a controller moves only the action it stops on', () => {
  open();
  /** One D-pad right or left on the focused select, as nav.ts adjusts a native select. */
  const step = (n: number, by: number) => {
    select(n).selectedIndex += by;
    select(n).dispatchEvent(new Event('change', { bubbles: true }));
  };
  select(2).focus();
  while (select(2).value !== 'viewPadlock') step(2, 1);
  const swapped = [...DEFAULT_STICK_BUTTONS];
  [swapped[1], swapped[4]] = ['viewPadlock', 'viewToggle'];
  expect(settings.controls.stickButtons).toEqual(swapped);
  while (select(2).value !== 'viewToggle') step(2, -1);
  expect(settings.controls.stickButtons).toEqual(DEFAULT_STICK_BUTTONS);

  // The next select starts from the layout this one left.
  step(2, 1);
  const left = settings.controls.stickButtons!;
  select(3).focus();
  while (select(3).value !== 'none') step(3, -1);
  expect(settings.controls.stickButtons).toEqual(left.map((a, i) => (i === 2 ? 'none' : a)));
});

it('shows an action this version does not have as nothing', () => {
  settings.controls.stickButtons = ['fire', 'loopTheLoop'];
  open();
  expect(select(2).value).toBe('none');
});

it('restores the default layout', async () => {
  settings.controls.stickButtons = [...DEFAULT_STICK_BUTTONS].reverse();
  open();
  expect(select(1).value).toBe('timeCompress');
  await userEvent.click(page.getByRole('button', { name: 'Restore defaults' }));
  await vi.waitFor(() => expect(select(1).value).toBe('fire'));
  expect(settings.controls.stickButtons).toBeUndefined();
});
