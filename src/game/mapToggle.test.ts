import { afterEach, expect, it, vi } from 'vitest';
import { desktopSession, restingPad } from './testing/desktopSession';

/**
 * The desktop map does not capture flight input: the pilot flies on beneath it, so opening
 * or closing it leaves held keys, mouse and pad alone (touch-capable maps still cancel).
 */
afterEach(() => vi.unstubAllGlobals());

it('B closing the desktop map keeps a held RT and stick firing and rolling', () => {
  const pad = restingPad();
  const { session, frame } = desktopSession([pad]);
  frame();
  session.mapOpen = true;
  pad.buttons[7] = { pressed: true, value: 1 };
  pad.axes[0] = 0.8;
  expect(frame()).toMatchObject({ fireGuns: true });
  pad.buttons[1] = { pressed: true, value: 1 };
  const closing = frame();
  expect(session.mapOpen).toBe(false);
  expect(closing.fireGuns).toBe(true);
  expect(closing.roll).toBeGreaterThan(0.5);
  pad.buttons[1] = { pressed: false, value: 0 };
  for (let i = 0; i < 3; i++) {
    const c = frame();
    expect(c.fireGuns).toBe(true);
    expect(c.roll).toBeGreaterThan(0.5);
  }
});

it('M opening and closing the desktop map keeps a held roll key', () => {
  const { session, frame, key } = desktopSession([]);
  key('keydown', 'ArrowRight');
  let c = frame();
  for (let i = 0; i < 30; i++) c = frame();
  expect(c.roll).toBeGreaterThan(0.5);
  for (const open of [true, false]) {
    key('keydown', 'KeyM');
    c = frame();
    key('keyup', 'KeyM');
    expect(session.mapOpen).toBe(open);
    expect(c.roll).toBeGreaterThan(0.5);
    expect(frame().roll).toBeGreaterThan(0.5);
  }
});
