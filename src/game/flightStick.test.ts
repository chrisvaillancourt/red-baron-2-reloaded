import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../core/settings';
import type { AircraftEntity, ControlSettings } from '../core/types';
import { Quaternion, Vector3 } from 'three';
import { InputManager } from './input';

/**
 * The Logitech Extreme 3D through the whole input manager, from raw HID counts as Chromium
 * on macOS turns them into axes (value over the logical range, indexed by HID usage).
 */
interface Raw {
  x: number;
  y: number;
  twist: number;
  lever: number;
  hat: number;
}
/** Read from the owner's stick, untouched on the desk: its middle is far off 512. */
const REST: Raw = { x: 576, y: 393, twist: 126, lever: 0, hat: 8 };
const norm = (v: number, max: number) => (2 * v) / max - 1;
function chromiumAxes(r: Raw): number[] {
  const axes = new Array<number>(10).fill(0);
  axes[0] = norm(r.x, 1023);
  axes[1] = norm(r.y, 1023);
  axes[5] = norm(r.twist, 255);
  axes[6] = norm(r.lever, 255);
  axes[9] = norm(r.hat, 7);
  return axes;
}

const DT = 1 / 60;
const player = () =>
  ({
    state: { orientation: new Quaternion(), velocity: new Vector3(0, 0, -50), angularVelocity: new Vector3(), heightAboveGround: 1000 },
    controls: { pitch: 0, roll: 0, yaw: 0, throttle: 0.6, blip: false },
  }) as unknown as AircraftEntity;

function setup(over: Partial<ControlSettings> = {}, rest: Raw = REST) {
  const raw = { ...rest };
  const pad = {
    index: 0,
    id: 'Logitech Extreme 3D (Vendor: 046d Product: c215)',
    mapping: '',
    connected: true,
    axes: chromiumAxes(raw),
    buttons: Array.from({ length: 12 }, () => ({ pressed: false, value: 0 })),
  };
  vi.stubGlobal('navigator', { getGamepads: () => [pad] });
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, pointerLockElement: null }));
  const controls: ControlSettings = { ...DEFAULT_SETTINGS.controls, mouseMode: 'off', ...over };
  const canvas = new EventTarget();
  const input = new InputManager(canvas as HTMLElement, () => controls);
  input.attach();
  const ac = player();
  const move = (change: Partial<Raw>) => {
    pad.axes = chromiumAxes(Object.assign(raw, change));
  };
  /** `n` is the number printed on the stick. */
  const press = (n: number, held = true) => {
    pad.buttons[n - 1] = { pressed: held, value: held ? 1 : 0 };
  };
  const frame = () => input.update(DT, ac, true);
  const run = (seconds: number) => {
    let f = frame();
    for (let t = DT; t < seconds; t += DT) f = frame();
    return f;
  };
  const mouse = (target: EventTarget, type: string, props: object) => target.dispatchEvent(Object.assign(new Event(type), props));
  return { input, pad, canvas, win, controls, move, press, frame, run, mouse };
}
afterEach(() => vi.unstubAllGlobals());

describe('Logitech Extreme 3D in flight', () => {
  it('flies neutral hands-off though the stick rests far from its nominal middle', () => {
    const t = setup();
    const f = t.run(1);
    expect(f.controls).toMatchObject({ roll: 0, pitch: 0, yaw: 0 });
    t.move({ x: REST.x + 4, y: REST.y - 4 }); // jitter
    expect(t.frame().controls).toMatchObject({ roll: 0, pitch: 0 });
  });

  it('reaches full deflection at every stop, right and back positive', () => {
    const t = setup();
    t.run(1);
    t.move({ x: 1023, y: 1023, twist: 255 });
    expect(t.frame().controls).toMatchObject({ roll: 1, pitch: 1, yaw: 1 });
    t.move({ x: 0, y: 0, twist: 0 });
    expect(t.frame().controls).toMatchObject({ roll: -1, pitch: -1, yaw: -1 });
    t.controls.invertPitch = true;
    expect(t.frame().controls.pitch).toBe(1);
  });

  it('ignores a stick and trigger held as the flight starts, until they are let go', () => {
    const t = setup({}, { ...REST, x: 1000 });
    t.press(1);
    expect(t.run(2).controls).toMatchObject({ roll: 0, fireGuns: false });
    t.press(1, false);
    t.move({ x: REST.x });
    t.run(1);
    t.press(1);
    t.move({ x: 1000 });
    const f = t.frame();
    expect(f.controls.fireGuns).toBe(true);
    expect(f.controls.roll).toBeGreaterThan(0.8);
  });

  it('relearns a centre taken from a held stick after a pause with the hand off it', () => {
    const t = setup({}, { ...REST, x: REST.x + 100 });
    t.run(1); // held still: learned as the centre
    t.move({ x: REST.x });
    expect(t.frame().controls.roll).toBeLessThan(0);
    t.input.enabled = false;
    t.frame();
    t.input.enabled = true;
    expect(t.run(4).controls.roll).toBe(0);
    t.move({ x: 1023 });
    expect(t.frame().controls.roll).toBe(1);
  });

  it('relearns even a slightly wrong centre, one inside the full dead zone', () => {
    const t = setup({}, { ...REST, x: REST.x + 50 });
    t.run(1);
    t.move({ x: REST.x });
    expect(t.frame().controls.roll).toBeLessThan(0);
    t.input.enabled = false;
    t.frame();
    t.input.enabled = true;
    expect(t.run(4).controls.roll).toBe(0);
  });

  it('settles though the twist sensor flickers by a few counts', () => {
    const t = setup();
    for (let i = 0; i < 60; i++) {
      t.move({ twist: REST.twist + (i % 2 ? 3 : -3) });
      t.frame();
    }
    t.move({ x: 1023 });
    expect(t.frame().controls.roll).toBe(1);
  });

  it('does not take a lever the browser has not read yet for one that moved', () => {
    const t = setup();
    t.input.setThrottle(0.6);
    t.pad.axes[6] = 0; // Chromium's value before the first report
    t.run(1);
    t.move({}); // the report arrives: the lever has been at full all along
    expect(t.run(0.5).controls.throttle).toBe(0.6);
    t.move({ lever: 128 });
    expect(t.frame().controls.throttle).toBeCloseTo(0.5, 2);
  });

  it('keeps the known centre through a pause, without waiting', () => {
    const t = setup();
    t.run(1);
    t.input.enabled = false;
    t.frame();
    t.input.enabled = true;
    t.frame();
    t.move({ y: 1023 });
    expect(t.frame().controls.pitch).toBe(1);
  });

  it('the lever takes the throttle only once it moves, and yields to the keys until it moves again', () => {
    const t = setup();
    t.input.setThrottle(0.6);
    expect(t.run(1).controls.throttle).toBe(0.6); // the lever sits at full
    t.move({ lever: 128 });
    expect(t.frame().controls.throttle).toBeCloseTo(0.5, 2);
    t.move({ lever: 130 });
    expect(t.frame().controls.throttle).toBeCloseTo(0.49, 2); // then it tracks finely
    t.move({ lever: 255 });
    expect(t.frame().controls.throttle).toBe(0);
    t.move({ lever: 0 });
    expect(t.frame().controls.throttle).toBe(1);
    t.input.queueCommand('throttleCut');
    expect(t.run(0.5).controls.throttle).toBe(0);
    t.move({ lever: 60 });
    expect(t.frame().controls.throttle).toBeCloseTo(0.76, 2);
  });

  it('hands the throttle back from the AI pilot where he left it', () => {
    const t = setup();
    t.run(1);
    t.move({ lever: 128 });
    t.frame();
    t.input.stationMode = true;
    t.frame();
    t.move({ lever: 0 });
    t.frame();
    t.input.stationMode = false;
    t.input.syncTo(player());
    expect(t.run(1).controls.throttle).toBe(0.6);
  });

  it('the hat looks in eight directions and is centred past the end of its range', () => {
    const t = setup();
    expect(t.run(1).snapLook).toBeNull();
    const looks = [0, 1, 2, 3, 4, 5, 6, 7].map((hat) => {
      t.move({ hat });
      return t.frame().snapLook!;
    });
    expect(looks[0].yaw).toBe(0);
    expect(looks[0].pitch).toBeGreaterThan(0);
    expect(looks[2].yaw).toBeCloseTo(-Math.PI / 2); // right
    expect(Math.abs(looks[4].yaw)).toBeCloseTo(Math.PI); // behind
    expect(looks[6].yaw).toBeCloseTo(Math.PI / 2); // left
    expect(looks[1]).toEqual({ yaw: looks[2].yaw, pitch: looks[7].pitch });
    // Chromium shows 0 for an axis that has not reported yet.
    t.pad.axes[9] = 0;
    expect(t.frame().snapLook).toBeNull();
  });

  it('each button acts once per press', () => {
    const t = setup();
    t.run(1);
    const commands: Record<number, string> = {
      2: 'viewToggle',
      5: 'viewPadlock',
      6: 'padlockNearest',
      7: 'nextTarget',
      8: 'viewChase',
      9: 'map',
      10: 'pause',
      11: 'timeNormal',
      12: 'timeCompress',
    };
    for (const [n, command] of Object.entries(commands)) {
      t.press(Number(n));
      expect(t.frame().commands).toEqual([command]);
      expect(t.frame().commands).toEqual([]);
      t.press(Number(n), false);
      t.frame();
    }
    t.press(3);
    t.press(4);
    expect(t.frame().controls).toMatchObject({ blip: true, clearJam: true });
    expect(t.frame().controls).toMatchObject({ blip: true, clearJam: false });
  });

  it('button 2 drops bombs through the bombsight, not when held across the change', () => {
    const t = setup();
    t.run(1);
    t.press(2);
    t.frame();
    t.input.bombsightMode = true;
    expect(t.frame()).toMatchObject({ controls: { releaseBomb: false }, commands: [] });
    t.press(2, false);
    t.frame();
    t.press(2);
    expect(t.frame()).toMatchObject({ controls: { releaseBomb: true }, commands: ['releaseBomb'] });
  });

  it('flies with the layout from the settings, changed even in flight', () => {
    const t = setup();
    t.run(1);
    t.controls.stickButtons = ['blip', 'fire', 'none', 'viewFlyby', 'releaseBomb'];
    t.press(1);
    expect(t.frame().controls).toMatchObject({ fireGuns: false, blip: true });
    t.press(2);
    expect(t.frame().controls.fireGuns).toBe(true);
    for (const n of [3, 9]) t.press(n); // nothing, and past the end of the list
    expect(t.frame().commands).toEqual([]);
    t.press(4);
    expect(t.frame().commands).toEqual(['viewFlyby']);
    t.press(5);
    expect(t.frame()).toMatchObject({ controls: { releaseBomb: true }, commands: ['releaseBomb'] });
    t.input.bombsightMode = true; // held across the change: waits for a fresh press
    expect(t.frame().controls.releaseBomb).toBe(false);
    t.press(5, false);
    t.frame();
    t.press(5);
    expect(t.frame().controls.releaseBomb).toBe(true);
  });

  it('works a gun: the stick aims, 5 / 6 change station and 8 returns to the pilot', () => {
    const t = setup();
    t.input.stationMode = true;
    t.run(1);
    t.move({ x: 1023, twist: 255 });
    const f = t.frame();
    expect(f.stationAim!.azimuth).toBeGreaterThan(0);
    expect(f.controls).toMatchObject({ roll: 0, yaw: 0 });
    for (const [n, command] of [
      [5, 'stationPrev'],
      [6, 'stationNext'],
      [8, 'stationPilot'],
    ] as const) {
      t.press(n);
      expect(t.frame().commands).toEqual([command]);
      t.press(n, false);
      t.frame();
    }
  });

  it('once it moves, a centred stick means centred controls, until a left click', () => {
    const t = setup({ mouseMode: 'mouse-aim' });
    t.run(1);
    t.mouse(t.canvas, 'mousemove', { movementX: 200, movementY: 0 });
    expect(t.frame().controls.roll).not.toBe(0); // idle stick: the mouse flies
    t.move({ x: 1023 });
    expect(t.frame()).toMatchObject({ controls: { roll: 1 }, aimDirection: null });
    t.move({ x: REST.x });
    t.mouse(t.canvas, 'mousemove', { movementX: 200, movementY: 0 });
    expect(t.frame()).toMatchObject({ controls: { roll: 0, pitch: 0, yaw: 0 }, aimDirection: null });
    t.mouse(t.canvas, 'mousedown', { buttons: 1 });
    t.mouse(t.win, 'mouseup', { buttons: 0 });
    t.mouse(t.canvas, 'mousedown', { buttons: 1 });
    expect(t.frame().aimDirection).not.toBeNull();
  });

  it('unplugging it returns the controls to the mouse and reports the loss', () => {
    const t = setup({ mouseMode: 'mouse-aim' });
    t.run(1);
    t.move({ x: 1023 });
    t.frame();
    t.pad.connected = false;
    const f = t.frame();
    expect(f.controls.roll).toBeCloseTo(0);
    expect(f.aimDirection).not.toBeNull();
    expect(t.input.consumeGamepadLoss()).toBe(true);
  });

  it('flies on the browsers that report fewer axes', () => {
    const rest = chromiumAxes(REST);
    const layouts = { safari: (a: number[]) => [a[0], a[1], a[5]], firefox: (a: number[]) => [a[0], a[1], a[9], a[5]] };
    for (const layout of Object.values(layouts)) {
      const t = setup();
      t.pad.axes = layout(rest);
      t.input.setThrottle(0.6);
      expect(t.run(1).controls).toMatchObject({ roll: 0, pitch: 0, yaw: 0, throttle: 0.6 });
      t.pad.axes = layout(chromiumAxes({ ...REST, x: 1023, twist: 255 }));
      expect(t.frame().controls).toMatchObject({ roll: 1, pitch: 0, yaw: 1, throttle: 0.6 });
    }
  });

  it('leaves other non-standard devices alone', () => {
    const t = setup();
    t.pad.id = 'Some Throttle Quadrant (Vendor: 1234 Product: 5678)';
    t.run(1);
    t.move({ x: 1023 });
    expect(t.frame().controls.roll).toBe(0);
    expect(t.input.gamepadOwner).toBeNull();
  });
});
