import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopSession, restingPad } from './testing/desktopSession';

/** A pilot whose controller dies in flight gets the pause card, not an aircraft nobody is flying. */
afterEach(() => vi.unstubAllGlobals());

/** In flight, with the pad's stick and trigger held unless `idle`. */
function flying({ idle = false, pads = [restingPad()] } = {}) {
  const t = desktopSession(pads);
  t.frame();
  if (!idle) {
    pads[0].axes[0] = 0.8;
    pads[0].buttons[7] = { pressed: true, value: 1 };
    const held = t.frame();
    expect(held.roll).toBeGreaterThan(0.5);
    expect(held.fireGuns).toBe(true);
  }
  return { ...t, pads };
}

describe('losing the controller in flight', () => {
  it('pauses on the card once, and stays paused until the pilot resumes', () => {
    const { session, hud, heldFrame, frame, resume, pads } = flying();
    pads[0].connected = false;
    expect(heldFrame()).toBeNull();
    expect(session.paused).toBe(true);
    expect(hud.menuOpen).toBe(true);
    expect(hud.reason).toContain('controller disconnected');
    expect(heldFrame()).toBeNull();
    // Back to the keyboard without the pad: nothing pauses him again, and nothing stays held.
    resume();
    for (let i = 0; i < 5; i++) expect(frame()).toMatchObject({ roll: 0, fireGuns: false });
    expect(session.paused).toBe(false);
  });

  it('pauses when the browser reports the loss between two frames and the pad is back by the next', () => {
    const { session, win, heldFrame, pads } = flying();
    win.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: pads[0] }));
    expect(heldFrame()).toBeNull();
    expect(session.paused).toBe(true);
  });

  describe('with another pad connected', () => {
    /** Pad 0 was flying and is lost; pad 1 lies idle beside it. */
    function lostBesideAnother() {
      const t = flying({ pads: [restingPad(0), restingPad(1)] });
      t.pads[0].connected = false;
      expect(t.heldFrame()).toBeNull();
      expect(t.session.paused).toBe(true);
      const [mine, other] = [restingPad(0), t.pads[1]];
      const reconnect = (event: boolean) => {
        t.pads[0] = mine;
        if (event) t.win.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: mine }));
      };
      return { ...t, mine, other, reconnect };
    }

    it.each([true, false])('the pad that comes back flies again (browser event: %s)', (event) => {
      const { reconnect, heldFrame, resume, frame, mine, other } = lostBesideAnother();
      reconnect(event);
      heldFrame();
      resume();
      frame();
      other.axes[0] = -0.8;
      mine.axes[0] = 0.8;
      expect(frame().roll).toBeGreaterThan(0.5);
    });

    it('once the other pad has flown, it keeps the flight', () => {
      const { reconnect, resume, frame, mine, other } = lostBesideAnother();
      resume();
      frame();
      other.axes[0] = -0.8;
      expect(frame().roll).toBeLessThan(-0.5);
      reconnect(true);
      mine.axes[0] = 0.8;
      expect(frame().roll).toBeLessThan(-0.5);
    });
  });

  it('a dead pilot has nothing to come back to, so the flight runs on to its end', () => {
    const { session, core, frame, pads } = flying();
    core.world.player!.outcome = 'pilot-killed';
    pads[0].connected = false;
    frame();
    expect(session.paused).toBe(false);
  });

  it('leaves an open pause card alone', () => {
    const { session, hud, heldFrame, frame, key, resume, pads } = flying();
    key('keydown', 'Escape');
    expect(heldFrame()).toBeNull();
    key('keyup', 'Escape');
    expect(hud.reason).toBeUndefined();
    pads[0].connected = false;
    expect(heldFrame()).toBeNull();
    expect(session.paused).toBe(true);
    // The loss was dealt with while paused: it doesn't come back after he resumes.
    resume();
    frame();
    expect(session.paused).toBe(false);
  });

  it('flies on when the pad was never used, as when an idle one switches itself off', () => {
    const { session, frame, pads } = flying({ idle: true });
    pads[0].connected = false;
    frame();
    frame();
    expect(session.paused).toBe(false);
  });
});
