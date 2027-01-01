import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../core/settings';
import type { GameSettings } from '../../core/types';
import { abortActiveFlight, getActiveFlight } from '../activeFlight';
import { headlessModules } from '../autoplay';
import { ReplayCameras } from './replayCameras';
import { ReplayInput } from './replayInput';
import { ReplayScene } from './replayScene';
import { ReplaySession } from './replaySession';
import { tapedQuickFlight } from './testing/flights';

/** A ReplaySession's frame loop in Node: the renderer, scene, bar and DOM are stand-ins. */
const { recorder } = tapedQuickFlight({ seconds: 4, seed: 5000 });
const tape = recorder.tape;

afterEach(() => vi.unstubAllGlobals());

function pad(pressed: number[] = [], mapping = 'standard') {
  return {
    connected: true,
    mapping,
    id: 'pad',
    index: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
  };
}

function session(o: { gamepadEnabled?: boolean; pads?: ReturnType<typeof pad>[] } = {}) {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, activeElement: null }));
  vi.stubGlobal('navigator', { getGamepads: () => o.pads ?? [] });
  let scheduled = 0;
  vi.stubGlobal('requestAnimationFrame', () => ++scheduled);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const settings: GameSettings = {
    ...DEFAULT_SETTINGS,
    controls: { ...DEFAULT_SETTINGS.controls, gamepadEnabled: o.gamepadEnabled ?? true },
  };
  const sounds = { update: 0, stop: 0 };
  const engine = {
    updateFlight: () => sounds.update++,
    stopFlight: () => sounds.stop++,
    handleEvent: () => {},
    updateBullets: () => {},
    resume: () => Promise.resolve(),
  };
  const s = new ReplaySession(headlessModules as never, engine as never, tape, settings, {} as HTMLElement);
  const canvas = Object.assign(new EventTarget(), { focus: () => {} }) as unknown as HTMLCanvasElement;
  const cameras = new ReplayCameras(70, 1.6, 0.2, 60000);
  const input = new ReplayInput({
    surface: canvas,
    pad: (s as unknown as { pad: () => Gamepad | null }).pad,
    onButton: (b) => Reflect.get(s, 'padButton').call(s, b),
  });
  input.attach();
  Object.assign(s, {
    canvas,
    cameras,
    input,
    root: { remove: () => {}, append: () => {}, clientWidth: 960, clientHeight: 540 },
    renderer: { update: () => {}, render: () => {}, dispose: () => {}, handleEvent: () => {} },
    scene: { sync: () => {}, afterJump: () => Promise.resolve(), dispose: () => {}, visuals: new Map() },
    bar: { el: { hidden: false, querySelector: () => null }, update: () => {} },
    nav: { focusFirst: () => {}, dispose: () => {} },
    lastT: 0,
  });
  let now = 0;
  const frame = () => {
    now += 1000 / 60;
    Reflect.get(s, 'frame').call(s, now);
  };
  const call = (name: string, ...args: unknown[]) => Reflect.get(s, name).apply(s, args);
  return { s, frame, call, sounds, scheduled: () => scheduled, cameras, input };
}

describe('replay session', () => {
  it('a failing frame in photo mode ends the replay, as a failing flight does', async () => {
    const { s, frame, scheduled } = session();
    const run = new Promise((resolve, reject) => Object.assign(s, { resolve, reject }));
    Object.assign(s, {
      photo: {
        frame: () => {
          throw new Error('injected');
        },
        dispose: () => {},
      },
    });
    const before = scheduled();
    frame();
    await expect(run).rejects.toThrow('injected');
    expect(Reflect.get(s, 'done')).toBe(true);
    expect(scheduled()).toBe(before);
  });

  it('a jump back that fails ends the replay with a note, as a failing frame does', async () => {
    const { s, frame } = session();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = new Promise((resolve, reject) => Object.assign(s, { resolve, reject }));
    Reflect.set(Reflect.get(s, 'scene'), 'afterJump', () => Promise.reject(new Error('injected rewind')));
    for (let i = 0; i < 90; i++) frame();
    const key = { code: 'KeyJ', repeat: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} };
    Reflect.get(s, 'onKey')(key);
    await expect(run).rejects.toThrow('injected rewind');
    expect(Reflect.get(s, 'done')).toBe(true);
  });

  it('a jump while playing stops the sounds of the time it leaves, then sounds on', async () => {
    const { s, frame, sounds } = session();
    for (let i = 0; i < 90; i++) frame();
    const before = { ...sounds };
    await Reflect.get(s, 'seek').call(s, 0.5);
    expect(sounds.stop).toBe(before.stop + 1);
    frame();
    expect(sounds.update).toBe(before.update + 1);
  });

  it('puts the scene right after a jump either way: no flame or fire light of the time it left survives', async () => {
    // Forward jumps skipped this, so a burning aircraft's flames piled up at the new place and a flash's light
    // stayed at the old one.
    // Through the real scene: a stand-in for afterJump still passed with the renderer's reset taken out of it.
    const { s, frame } = session();
    const clears: boolean[] = [];
    const renderer = { ...Reflect.get(s, 'renderer'), clearEffects: (keepCraters: boolean) => void clears.push(keepCraters) };
    Object.assign(s, { renderer, scene: new ReplayScene(headlessModules as never, renderer as never, Reflect.get(s, 'player'), 'low') });
    for (let i = 0; i < 90; i++) frame();
    await Reflect.get(s, 'seek').call(s, 0.5);
    expect(clears).toEqual([false]);
    await Reflect.get(s, 'seek').call(s, 1.2);
    expect(clears).toEqual([false, true]);
    // A jump to the time already shown (L at the end of the film) is no jump: the flames stay.
    await Reflect.get(s, 'seek').call(s, tape.endTime);
    await Reflect.get(s, 'seek').call(s, tape.endTime + 10);
    expect(clears).toEqual([false, true, true]);
  });

  it('is the flight in progress, so error recovery ends it', async () => {
    const { s } = session();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = s.run();
    expect(getActiveFlight()).toBe(s);
    abortActiveFlight(new Error('recovering'), { silent: true });
    await expect(run).rejects.toThrow('recovering');
    expect(getActiveFlight()).toBeNull();
  });

  it('is silent while paused, at the end and in photo mode', () => {
    const { s, frame, call, sounds } = session();
    frame();
    expect(sounds.update).toBe(1);
    call('toggle'); // pause
    const stops = sounds.stop;
    for (let i = 0; i < 10; i++) frame();
    expect(sounds.update).toBe(1);
    expect(sounds.stop).toBeGreaterThan(stops);
    call('toggle'); // play
    frame();
    expect(sounds.update).toBe(2);
    // Played to its end: silent from then on.
    Reflect.get(s, 'player').seek(tape.endTime - 0.01);
    for (let i = 0; i < 5; i++) frame();
    const at = sounds.update;
    for (let i = 0; i < 10; i++) frame();
    expect(sounds.update).toBe(at);
  });

  it('ignores the controller when the setting is off, and a flight stick’s axes always', () => {
    const y = pad([3]);
    const off = session({ gamepadEnabled: false, pads: [y] });
    off.frame();
    y.buttons[3] = { pressed: false, value: 0 };
    off.frame();
    y.buttons[3] = { pressed: true, value: 1 };
    off.frame();
    expect(off.cameras.view).toBe('orbit');
    vi.unstubAllGlobals();
    const stick = pad([], 'none');
    stick.axes[2] = 1;
    const on = session({ pads: [stick] });
    const yaw = { yaw: 0, pitch: 0, zoom: 0, move: { set: () => {}, z: 0 } };
    on.input.read(1 / 60, yaw as never);
    expect(yaw.yaw).toBe(0);
  });

  it('photo mode takes the input: the replay gathers no drag meanwhile, and a button held over waits', () => {
    const y = pad();
    const { call, input } = session({ pads: [y] });
    const canvas = Reflect.get(input, 'o').surface as EventTarget;
    const out = { yaw: 0, pitch: 0, zoom: 0, move: { set: () => {}, z: 0 } } as never as Parameters<ReplayInput['read']>[1];
    const drag = () => {
      canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 1, button: 0, pointerType: 'mouse' }));
      window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, movementX: 220, movementY: 0 }));
    };
    drag();
    input.read(1 / 60, out);
    expect(out.yaw).not.toBe(0);
    const detach = vi.spyOn(input, 'detach');
    try {
      call('openPhoto');
    } catch {
      // PhotoMode itself needs the DOM; what matters here is that the replay let go of its input first.
    }
    expect(detach).toHaveBeenCalled();
    drag();
    y.buttons[3] = { pressed: true, value: 1 }; // Y, held as photo mode closes
    const views: string[] = [];
    Object.assign(input, { o: { ...Reflect.get(input, 'o'), onButton: (b: string) => views.push(b) } });
    input.attach();
    input.read(1 / 60, out);
    expect(out.yaw).toBe(0);
    expect(views).toEqual([]);
    y.buttons[3] = { pressed: false, value: 0 };
    input.read(1 / 60, out);
    y.buttons[3] = { pressed: true, value: 1 };
    input.read(1 / 60, out);
    expect(views).toEqual(['y']);
  });
});
