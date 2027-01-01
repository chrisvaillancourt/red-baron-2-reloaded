/**
 * The audio engine as one flight uses it. Sound is not flight-critical: its first exception
 * switches it off for the rest of the flight instead of ending the flight.
 */
import type { AudioEngine } from '../core/interfaces';

export class FlightAudio {
  private failed = false;

  constructor(private readonly engine: AudioEngine) {}

  /** Call inside the trusted gesture, before any awaited work (Safari autoplay policy). */
  readonly resume = (): void => {
    if (this.failed) return;
    void this.engine.resume().catch((e) => console.warn('[flight] audio resume failed', e));
  };

  /** Render the flight's sounds; without them the flight still works, so a failure only warns. */
  async warmUp(): Promise<void> {
    try {
      await this.engine.warmUp?.();
    } catch (e) {
      console.warn('[flight] audio warm-up failed', e);
    }
  }

  handleEvent(...args: Parameters<AudioEngine['handleEvent']>): void {
    this.guard(() => this.engine.handleEvent(...args));
  }

  update(...args: Parameters<AudioEngine['updateFlight']>): void {
    this.guard(() => this.engine.updateFlight(...args));
  }

  updateBullets(...args: Parameters<NonNullable<AudioEngine['updateBullets']>>): void {
    this.guard(() => this.engine.updateBullets?.(...args));
  }

  /** Fall silent while the flight is interrupted. */
  pause(): void {
    this.guard(() => this.engine.stopFlight());
  }

  /** The flight is over. May throw. */
  stop(): void {
    this.engine.stopFlight();
  }

  private guard(fn: () => void): void {
    if (this.failed) return;
    try {
      fn();
    } catch (e) {
      this.failed = true;
      console.error('[flight] audio failed; continuing silently', e);
      try {
        this.engine.stopFlight();
      } catch {
        /* already broken */
      }
    }
  }
}
