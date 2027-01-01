/**
 * A desktop FlightSession on the real sim core and input, without a renderer: each frame runs
 * `FlightSession.tick` up to its first simulation step, or to the draw when the flight is held.
 */
import { expect, vi } from 'vitest';
import { DEFAULT_KEY_BINDINGS, DEFAULT_SETTINGS } from '../../core/settings';
import type { ControlInputs } from '../../core/types';
import { headlessModules } from '../autoplay';
import { CameraRig } from '../cameras';
import { FlightSession } from '../flightSession';
import { InputManager } from '../input';
import { PlayerCrew } from '../playerCrew';
import { SimCore } from '../simCore';
import { bristolFight } from './crewMissions';

/** A connected standard controller with nothing pressed. */
export function restingPad(index = 0) {
  return {
    index,
    id: `test pad ${index}`,
    connected: true,
    mapping: 'standard',
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  };
}

/** Stubs `window`, `document` and `navigator`: call `vi.unstubAllGlobals()` after each test. */
export function desktopSession(pads: ReturnType<typeof restingPad>[]) {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, pointerLockElement: null }));
  vi.stubGlobal('navigator', { getGamepads: () => pads });
  const mission = bristolFight();
  const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
  const settings = { ...DEFAULT_SETTINGS, controls: { ...DEFAULT_SETTINGS.controls, mouseMode: 'off' as const, gamepadEnabled: true } };
  const input = new InputManager(new EventTarget() as HTMLElement, () => settings.controls);
  input.attach();
  const rig = new CameraRig(70, 16 / 9);
  const crew = new PlayerCrew({ core, input, rig, message: () => {}, bindings: () => DEFAULT_KEY_BINDINGS, visual: () => undefined });
  const session = new FlightSession({} as never, {} as never, mission, settings, {} as never) as unknown as {
    tick(now: number): void;
    mapOpen: boolean;
    paused: boolean;
  };
  const stop = new Error('end of the tested part of the frame');
  let stepped: ControlInputs | null = null;
  let resume: (() => void) | null = null;
  const hud = {
    menuOpen: false,
    /** What the open pause card gives as its reason. */
    reason: undefined as string | undefined,
    showMap: () => {},
    setVisible: () => {},
    showPauseMenu: (card: { reason?: string; onResume(): void }) => {
      hud.menuOpen = true;
      hud.reason = card.reason;
      resume = card.onResume;
    },
    hidePauseMenu: () => {
      hud.menuOpen = false;
      resume = null;
    },
  };
  Object.assign(session, {
    core,
    world: core.world,
    combat: core.combat,
    director: core.director,
    input,
    rig,
    crew,
    hud,
    canvas: { focus: () => {} },
    audio: { resume: () => {} },
    renderer: {
      update: () => {
        throw stop;
      },
    },
    step: () => {
      stepped = { ...core.world.player!.controls };
      throw stop;
    },
  });
  let now = 0;
  /** One frame: the controls its first simulation step flew with, or null if the flight stood still. */
  const heldFrame = (): ControlInputs | null => {
    now += 1000 / 60;
    stepped = null;
    expect(() => session.tick(now)).toThrow(stop);
    return stepped;
  };
  /** One frame of a flight that must be running. */
  const frame = (): ControlInputs => {
    const controls = heldFrame();
    expect(controls, 'the flight stood still').not.toBeNull();
    return controls!;
  };
  const key = (type: string, code: string) => win.dispatchEvent(Object.assign(new Event(type), { code, repeat: false }));
  return { session, core, hud, win, frame, heldFrame, key, resume: () => resume?.() };
}
