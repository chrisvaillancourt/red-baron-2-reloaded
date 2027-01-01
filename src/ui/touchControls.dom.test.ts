/**
 * What the touch controls show and send. The pointer gestures themselves (pads, holds,
 * captures) are covered by tests/e2e/touch-controls.spec.ts on an emulated touch screen.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { TouchControls, TouchControlView, TouchInputState } from '../game/touchInput';
import { createTouchControls } from './touchControls';

const FLYING: TouchControlView = { active: true, blocked: false, throttle: 0.3, stationLabel: 'Pilot', hasCrew: false, hasBombs: false };

interface Mounted {
  host: HTMLElement;
  controls: TouchControls;
  calls: string[];
  state: TouchInputState;
  update(change?: Partial<TouchControlView>): void;
}
const mounted: Mounted[] = [];

function mount(): Mounted {
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:0;top:0;width:400px;height:800px';
  document.body.append(host);
  const calls: string[] = [];
  const state: TouchInputState = { stickX: 0, stickY: 0, rudder: 0, lookX: 0, lookY: 0, fire: false, blip: false };
  const controls = createTouchControls(host, {
    state: (change) => Object.assign(state, change),
    throttle: (value) => calls.push(`throttle ${value}`),
    command: (action) => calls.push(`command ${action}`),
    cancel: () => {},
    gesture: () => {},
    capture: (open) => calls.push(`capture ${open}`),
    active: (value) => calls.push(`active ${value}`),
  });
  const m: Mounted = { host, controls, calls, state, update: (change) => controls.update({ ...FLYING, ...change }) };
  mounted.push(m);
  return m;
}

afterEach(() => {
  for (const { host, controls } of mounted.splice(0)) {
    controls.dispose();
    host.remove();
  }
});

const part = <T extends HTMLElement = HTMLElement>(m: Mounted, name: string) => m.host.querySelector<T>(`[data-touch="${name}"]`)!;
const action = (m: Mounted, name: string) => m.host.querySelector<HTMLButtonElement>(`[data-touch-action="${name}"]`)!;
/** The page as the pilot meets it: each part that is up, with its text and state. */
function page(m: Mounted): string[] {
  const named = [
    ...m.host.querySelectorAll<HTMLElement>('[data-touch]:not([data-touch="controls"], [data-touch="flight"], [data-touch="sheet"])'),
  ];
  return named
    .filter((e) => e.checkVisibility())
    .map((e) => {
      const state = [
        ...['aria-pressed', 'aria-expanded'].filter((a) => e.getAttribute(a) === 'true').map((a) => a.slice(5)),
        ...((e as HTMLButtonElement).disabled ? ['disabled'] : []),
      ];
      return [`${e.dataset.touch}:`, e instanceof HTMLInputElement ? e.value : e.textContent, ...state].join(' ');
    });
}
/** Turns the controls on, as a pilot without a touch screen does. */
function mountOn(change: Partial<TouchControlView> = {}): Mounted {
  const m = mount();
  m.update(change);
  if (part(m, 'toggle').getAttribute('aria-pressed') !== 'true') part(m, 'toggle').click();
  m.calls.length = 0;
  return m;
}

const PADS = ['stick: Stick / aim', 'rudderLeft: Rudder left', 'rudderRight: Rudder right', 'fire: Fire', 'blip: Blip', 'look: Look'];

describe('touch controls', () => {
  it('come up and go away with the toggle', () => {
    const m = mountOn();
    expect(page(m)).toEqual([
      'menu: Menu',
      'station: Pilot',
      'toggle: Hide touch controls pressed',
      ...PADS,
      'throttle-value: 30%',
      'throttle: 30',
    ]);
    expect(m.host.className).toBe('rb-touch-active rb-touch-menu-available');
    part(m, 'toggle').click();
    m.update();
    expect(page(m).filter((l) => !l.startsWith('menu'))).toEqual(['toggle: Touch controls']);
    expect(m.host.classList.contains('rb-touch-active')).toBe(false);
    expect(m.calls).toEqual(['active false']);
  });

  it('follow the throttle, the crew seat and what the aircraft carries', () => {
    const m = mountOn();
    const usable = () => ['stationNext', 'viewBombsight', 'releaseBomb', 'clearJam'].filter((a) => !action(m, a).disabled);
    expect(usable()).toEqual(['clearJam']);
    m.update({ throttle: 0.756, stationLabel: 'Observer', hasCrew: true, hasBombs: true });
    expect(page(m)).toEqual(expect.arrayContaining(['station: Observer', 'throttle-value: 76%', 'throttle: 76']));
    expect(usable()).toEqual(['stationNext', 'viewBombsight', 'releaseBomb', 'clearJam']);
    m.update({ throttle: 7, hasCrew: true });
    expect(page(m)).toEqual(expect.arrayContaining(['station: Pilot', 'throttle-value: 100%', 'throttle: 100']));
    expect(usable()).toEqual(['stationNext', 'clearJam']);
  });

  it('leave only the menu while something else holds the flight', () => {
    const m = mountOn();
    m.update({ blocked: true });
    expect(page(m)).toEqual(['menu: Return to flight', 'station: Pilot', 'toggle: Hide touch controls pressed']);
    expect(part<HTMLInputElement>(m, 'throttle').disabled).toBe(true);
    part(m, 'menu').click();
    expect(m.calls).toEqual(['command pause']);
    m.update();
    expect(page(m)).toEqual(expect.arrayContaining(['menu: Menu', ...PADS]));
    m.update({ active: false });
    expect(page(m)).toEqual([]);
    expect(m.host.className).toBe('');
  });

  it('open the action sheet, and close it before sending the command', () => {
    const m = mountOn();
    part(m, 'menu').click();
    m.update();
    expect(page(m)).toEqual(['menu: Return to flight expanded', 'station: Pilot', 'resume: Return to flight']);
    expect(m.host.classList.contains('rb-touch-active')).toBe(false);
    action(m, 'map').click();
    m.update();
    expect(m.calls).toEqual(['capture true', 'capture false', 'command map']);
    expect(page(m)).toEqual(expect.arrayContaining(['menu: Menu', 'toggle: Hide touch controls pressed', ...PADS]));
  });

  it('offer Pause, whose card has Photo mode', () => {
    const m = mountOn();
    part(m, 'menu').click();
    m.update();
    expect(action(m, 'pause')?.textContent).toBe('Pause');
    action(m, 'pause').click();
    expect(m.calls).toEqual(['capture true', 'capture false', 'command pause']);
  });

  it('put the slider back on the throttle the game has, wherever the pilot left it', async () => {
    const m = mountOn();
    const slider = part<HTMLInputElement>(m, 'throttle');
    slider.focus();
    await userEvent.keyboard('{End}');
    expect([slider.value, m.calls]).toEqual(['100', ['throttle 1']]);
    m.update({ throttle: 1 });
    expect(slider.value).toBe('100');
    await userEvent.keyboard('{Home}');
    // The game kept its throttle: the figure it sends hasn't changed, but the slider has.
    m.update({ throttle: 1 });
    expect(page(m)).toEqual(expect.arrayContaining(['throttle-value: 100%', 'throttle: 100']));
  });

  it('leave the page alone while nothing changes', () => {
    const m = mountOn();
    const observer = new MutationObserver(() => {});
    observer.observe(m.host, { subtree: true, childList: true, attributes: true, characterData: true });
    m.update();
    expect(observer.takeRecords().map((r) => r.target)).toEqual([]);
    m.update({ throttle: 0.31 });
    expect(new Set(observer.takeRecords().map((r) => r.target))).toEqual(new Set([part(m, 'throttle-value')]));
  });

  it('hold a button down for as long as its key', async () => {
    const m = mountOn();
    part(m, 'fire').focus();
    await userEvent.keyboard('{ >}');
    m.update();
    expect([m.state.fire, page(m).filter((l) => l.endsWith('pressed'))]).toEqual([
      true,
      ['toggle: Hide touch controls pressed', 'fire: Fire pressed'],
    ]);
    await userEvent.keyboard('{/ }');
    m.update();
    expect([m.state.fire, page(m).filter((l) => l.endsWith('pressed'))]).toEqual([false, ['toggle: Hide touch controls pressed']]);
  });

  it('take themselves off the page, and a second flight starts afresh', () => {
    const first = mountOn({ throttle: 0.9, stationLabel: 'Observer' });
    first.controls.dispose();
    expect([first.host.className, first.host.childElementCount, first.calls]).toEqual(['', 0, ['active false']]);
    const second = mountOn();
    expect(page(second)).toEqual(expect.arrayContaining(['station: Pilot', 'throttle-value: 30%', 'throttle: 30']));
  });
});
