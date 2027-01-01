/**
 * Replacing a lost renderer in a real page (headless Chrome): what takes the input, what is shown, and what is
 * released, over any number of recoveries. The real renderers are covered by tests/e2e/robustness.spec.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorldRenderer } from '../core/interfaces';
import { shownInPage } from './pixelSampler';
import { RecoveryFailed, RendererRecovery, type RecoveryHost } from './rendererRecovery';

interface Fake {
  canvas: HTMLCanvasElement;
  disposed: boolean;
  lost: boolean;
  onDeviceLost: ((message: string) => void) | null;
  dispose(): void;
  lose(): void;
}

function fakeRenderer(canvas: HTMLCanvasElement): Fake {
  const r: Fake = {
    canvas,
    disposed: false,
    lost: false,
    onDeviceLost: null,
    dispose: () => (r.disposed = true),
    lose: () => {
      r.lost = true;
      r.onDeviceLost?.('lost');
    },
  };
  return r;
}

const roots: HTMLElement[] = [];
afterEach(() => {
  roots.splice(0).forEach((r) => r.remove());
  vi.useRealTimers();
});

/** A flight's root and input surface, as FlightSession builds them, with a wheel listener on the surface. */
function flight(host: Partial<RecoveryHost> = {}) {
  const root = document.createElement('div');
  root.style.cssText = 'position:absolute;left:0;top:0;width:320px;height:200px;overflow:hidden;background:#000';
  document.body.append(root);
  roots.push(root);
  const surface = document.createElement('canvas');
  surface.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none';
  surface.tabIndex = 0;
  root.append(surface);
  // The HUD comes after the canvas in the flight's root.
  const hud = document.createElement('div');
  hud.style.cssText = 'position:absolute;left:0;top:0;width:10px;height:10px';
  root.append(hud);
  let wheels = 0;
  surface.addEventListener('wheel', () => wheels++);
  const started: Fake[] = [];
  let current: Fake | null = null;
  let ended = false;
  const full: RecoveryHost = {
    surface,
    start: async (canvas) => {
      const r = fakeRenderer(canvas);
      started.push(r);
      return r as unknown as WorldRenderer;
    },
    adopt: (next) => {
      current?.dispose();
      current = next as unknown as Fake;
    },
    prepare: async () => {},
    ended: () => ended,
    ...host,
  };
  return {
    root,
    surface,
    started,
    host: full,
    current: () => current,
    end: () => (ended = true),
    /** Scroll over the middle of the picture; true if the surface heard it. */
    wheelReachesSurface() {
      const before = wheels;
      const box = root.getBoundingClientRect();
      const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      at?.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, bubbles: true }));
      return wheels > before;
    },
  };
}

describe('RendererRecovery', () => {
  it('keeps the input on the first canvas and shows the newest picture, however many times it recovers', async () => {
    const f = flight();
    const recovery = new RendererRecovery(f.host, { timeoutMs: 1000, maxStarts: 4 });
    for (let n = 1; n <= 3; n++) {
      const next = (await recovery.recover()) as unknown as Fake;
      expect(next).toBe(f.started[n - 1]);
      expect(f.surface.isConnected).toBe(true);
      expect(f.wheelReachesSurface()).toBe(true);
      // Only the newest picture is in the page, shown, and the size of the flight.
      const drawn = [...f.root.querySelectorAll('canvas')].filter((c) => c !== f.surface);
      expect(drawn).toEqual([next.canvas]);
      expect(shownInPage(next.canvas)).toBe(true);
      expect(next.canvas.clientWidth).toBe(320);
      expect(next.canvas.clientHeight).toBe(200);
      expect(shownInPage(f.surface)).toBe(false); // it's clear, over the picture
      expect(f.started.slice(0, n - 1).every((r) => r.disposed && !r.canvas.isConnected)).toBe(true);
    }
  });

  it('releases a renderer that starts after its time ran out, with its canvas', async () => {
    let arrive!: (r: WorldRenderer) => void;
    let late: Fake | null = null;
    const f = flight({
      start: (canvas) =>
        new Promise<WorldRenderer>((resolve) => {
          late = fakeRenderer(canvas);
          arrive = resolve;
        }),
    });
    const recovery = new RendererRecovery(f.host, { timeoutMs: 20, maxStarts: 4 });
    await expect(recovery.recover()).rejects.toBeInstanceOf(RecoveryFailed);
    arrive(late! as unknown as WorldRenderer);
    await Promise.resolve();
    await Promise.resolve();
    expect(late!.disposed).toBe(true);
    expect(late!.canvas.isConnected).toBe(false);
    expect(f.current()).toBeNull();
  });

  it('starts again when the new device is lost while it prepares, and gives up after the limit', async () => {
    const f = flight({ prepare: async (next) => (next as unknown as Fake).lose() });
    const recovery = new RendererRecovery(f.host, { timeoutMs: 1000, maxStarts: 3 });
    await expect(recovery.recover()).rejects.toBeInstanceOf(RecoveryFailed);
    expect(f.started).toHaveLength(3);
    expect(f.started.slice(0, 2).every((r) => r.disposed)).toBe(true);
  });

  it('is not fooled by a device lost before it was watched', async () => {
    let first = true;
    const f = flight({
      start: async (canvas) => {
        const r = fakeRenderer(canvas);
        if (first) r.lost = true; // lost in the start itself
        first = false;
        f.started.push(r);
        return r as unknown as WorldRenderer;
      },
    });
    const recovery = new RendererRecovery(f.host, { timeoutMs: 1000, maxStarts: 4 });
    const next = (await recovery.recover()) as unknown as Fake;
    expect(f.started).toHaveLength(2);
    expect(next).toBe(f.started[1]);
  });

  it('refuses at once when no device is left', async () => {
    const f = flight({ start: () => Promise.reject(new Error('no adapter')) });
    const recovery = new RendererRecovery(f.host, { timeoutMs: 1000, maxStarts: 4 });
    await expect(recovery.recover()).rejects.toThrow(/no adapter/);
    expect([...f.root.querySelectorAll('canvas')]).toEqual([f.surface]);
  });

  it('releases a renderer that arrives after the flight ended', async () => {
    const f = flight();
    const start = f.host.start;
    f.host.start = async (canvas) => {
      const r = await start(canvas);
      f.end();
      return r;
    };
    const recovery = new RendererRecovery(f.host, { timeoutMs: 1000, maxStarts: 4 });
    expect(await recovery.recover()).toBeNull();
    expect(f.started[0].disposed).toBe(true);
    expect(f.started[0].canvas.isConnected).toBe(false);
  });
});

describe('shownInPage', () => {
  it('is false for a canvas out of the page, transparent, of no size, or under an opaque canvas', () => {
    const f = flight();
    expect(shownInPage(f.surface)).toBe(true);
    const detached = document.createElement('canvas');
    expect(shownInPage(detached)).toBe(false);
    const under = document.createElement('canvas');
    under.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    f.surface.before(under);
    expect(shownInPage(under)).toBe(false); // the opaque surface is over it
    f.surface.style.opacity = '0';
    expect(shownInPage(under)).toBe(true);
    under.style.opacity = '0';
    expect(shownInPage(under)).toBe(false);
    under.style.cssText = 'position:absolute;width:0;height:0';
    expect(shownInPage(under)).toBe(false);
  });
});
