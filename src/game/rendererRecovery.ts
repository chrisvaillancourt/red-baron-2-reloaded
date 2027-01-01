/**
 * Starting a new renderer after the graphics device is lost (D-144), for a flight.
 *
 * The flight's first canvas is its input surface for the whole flight: the input listeners, focus and pointer
 * lock stay on it, and tests and tools find it as the flight's canvas. Each new renderer draws on a canvas of its
 * own, placed just beneath the surface, which turns transparent. So a recovery, or any number of them, changes
 * what is drawn and never what takes the input.
 *
 * Each attempt can fail three ways: the start is refused (no device left), it takes too long, or the new device
 * is lost too before the flight can go on. A loss is retried, up to `maxStarts` new renderers in one flight; the
 * other two end the recovery. A renderer that starts after its time ran out is released when it arrives.
 */
import type { WorldRenderer } from '../core/interfaces';

/** How a canvas that a replacement renderer draws on sits in the flight: beneath the input surface, taking no input. */
export const DRAW_CANVAS_STYLE = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none';

export interface RecoveryHost {
  /** The flight's input surface (its first canvas). It stays in place; new canvases go beneath it. */
  readonly surface: HTMLCanvasElement;
  /** Start a renderer on `canvas` (rejects when no graphics device is left). */
  start(canvas: HTMLCanvasElement): Promise<WorldRenderer>;
  /** Make `next` the flight's renderer: release the one it replaces, move the aircraft over, size it. */
  adopt(next: WorldRenderer): void;
  /** Bring `next` up to flying: stream the terrain in and build every pipeline. */
  prepare(next: WorldRenderer): Promise<void>;
  /** The flight ended meanwhile: stop, and leave what was adopted to its teardown. */
  ended(): boolean;
}

export interface RecoveryOptions {
  /** How long one renderer may take to start. */
  timeoutMs: number;
  /** New renderers one flight may start in all. */
  maxStarts: number;
}

export class RecoveryFailed extends Error {}

export class RendererRecovery {
  /** New renderers started so far this flight. */
  starts = 0;
  /** The canvas the current replacement draws on (null while the surface itself is drawn on). */
  private drawn: HTMLCanvasElement | null = null;

  constructor(
    private readonly host: RecoveryHost,
    private readonly opts: RecoveryOptions,
  ) {}

  /**
   * Replace the lost renderer. Resolves with the renderer now flying (its `onDeviceLost` is the caller's to set),
   * or null if the flight ended meanwhile; rejects with RecoveryFailed when no renderer could be brought up.
   */
  async recover(): Promise<WorldRenderer | null> {
    const { host, opts } = this;
    for (;;) {
      if (this.starts >= opts.maxStarts) throw new RecoveryFailed(`the graphics device was lost ${this.starts + 1} times`);
      this.starts++;
      const canvas = document.createElement('canvas');
      canvas.style.cssText = DRAW_CANVAS_STYLE;
      host.surface.before(canvas);
      const next = await this.startWithin(canvas);
      if (host.ended()) {
        next.dispose();
        canvas.remove();
        return null;
      }
      let lost = false;
      next.onDeviceLost = () => (lost = true);
      host.adopt(next);
      // The new picture is in the page only once the one it replaces is released: the surface goes clear, and the
      // previous replacement's canvas goes away.
      host.surface.style.opacity = '0';
      this.drawn?.remove();
      this.drawn = canvas;
      if (!lost && !next.lost) await host.prepare(next);
      if (host.ended()) return null;
      if (!lost && !next.lost) return next;
      next.onDeviceLost = null;
      // Lost again before the flight could go on: the next attempt releases this one as it adopts its own.
    }
  }

  private async startWithin(canvas: HTMLCanvasElement): Promise<WorldRenderer> {
    let timer = 0;
    let late = false;
    const start = this.host.start(canvas);
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        late = true;
        reject(new RecoveryFailed('a new renderer took too long to start'));
      }, this.opts.timeoutMs);
    });
    // Whatever arrives after the flight gave up on it is released, with its canvas.
    start.then(
      (r) => {
        if (!late) return;
        r.dispose();
        canvas.remove();
      },
      () => {
        if (late) canvas.remove();
      },
    );
    try {
      return await Promise.race([start, timeout]);
    } catch (e) {
      if (!late) canvas.remove();
      throw e instanceof RecoveryFailed ? e : new RecoveryFailed(`no new renderer could start: ${String(e)}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
