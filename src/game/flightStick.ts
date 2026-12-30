/**
 * USB flight sticks the browser reports without the standard gamepad mapping: which ones we
 * know, where each browser puts their axes, the learned stick centre and the throttle lever.
 * What the controls do is `readFlightStick` in padMapping.ts. Nothing here imports the flight
 * code, so the menus can ask whether a stick is connected.
 */

/** Which control table a pad follows: the standard Xbox-style layout, or a flight stick's. */
export type PadScheme = 'pad' | 'stick';

type PadIdentity = Pick<Gamepad, 'id' | 'mapping'>;

/** Logitech Extreme 3D (Pro), USB 046d:c215, as Chromium/Firefox or Safari spell the id. */
const EXTREME_3D = /\b0?46d\b.*\bc215\b/i;

/** A joystick with its own control table (docs/game.md "Flight stick"). */
export function isFlightStick(pad: PadIdentity | null | undefined): boolean {
  return !!pad && pad.mapping !== 'standard' && EXTREME_3D.test(pad.id);
}

/** A device that can fly: a standard-mapped controller or a known flight stick. */
export function isFlightPad(pad: PadIdentity | null | undefined): boolean {
  return !!pad && (pad.mapping === 'standard' || isFlightStick(pad));
}

/** One sample of the stick, before centring. */
export interface StickAxes {
  /** -1..1, right positive. */
  x: number;
  /** -1..1, back (toward the pilot) positive. */
  y: number;
  /** -1..1, clockwise positive. */
  twist: number;
  /** Lever position, 0 (back, idle) to 1 (forward, full), or null when the browser hides it or has not read it yet. */
  lever: number | null;
  /** Hat direction in eighths clockwise from forward (0-7), or null when centred. */
  hat: number | null;
}

export function createStickAxes(): StickAxes {
  return { x: 0, y: 0, twist: 0, lever: null, hat: null };
}

/** Lever travel this close to a stop counts as the stop, so idle and full are reachable. */
const LEVER_STOP = 0.02;

/**
 * Read the axes from a browser's layout. Chromium (macOS, Windows) indexes them by HID usage:
 * X 0, Y 1, Rz 5, slider 6, hat 9. Firefox on macOS packs X, Y, hat, Rz and drops the slider;
 * Safari packs X, Y, Rz. Any other layout gives the stick alone.
 */
export function readStickAxes(axes: readonly number[], out: StickAxes = createStickAxes()): StickAxes {
  const n = axes.length;
  out.x = axes[0] ?? 0;
  out.y = axes[1] ?? 0;
  out.twist = (n >= 10 ? axes[5] : n === 4 ? axes[3] : n === 3 ? axes[2] : 0) ?? 0;
  out.lever = null;
  // Exactly 0 is a lever that has not reported yet: no 8-bit position scales to it.
  if (n >= 10 && axes[6]) {
    const p = (1 - axes[6]) / 2;
    out.lever = p < LEVER_STOP ? 0 : p > 1 - LEVER_STOP ? 1 : p;
  }
  // The eight directions are evenly spaced over -1..1. Centred is past the end (9/7), and an
  // axis that has never reported reads 0, halfway between two directions.
  const eighth = (((n >= 10 ? axes[9] : n === 4 ? axes[2] : undefined) ?? 0) + 1) * 3.5;
  const dir = Math.round(eighth);
  out.hat = dir >= 0 && dir <= 7 && Math.abs(eighth - dir) < 0.2 ? dir : null;
  return out;
}

/** Movement under this counts as holding still. The owner's stick jitters by 0.012 in y, 0.024 in twist. */
const STEADY = 0.025;
const STEADY_TWIST = 0.06;
/** How far off its nominal middle a resting stick may sit. Beyond it, someone is holding it. */
const MAX_OFFSET = 0.4;
const LEARN_SECONDS = 0.5;
const RELEARN_SECONDS = 3;

/**
 * Where the stick rests. These sticks have no factory-calibrated centre: the one this was
 * written for sits at x +0.13, y -0.24, more than the default dead zone. So the centre is
 * learned, only while the flight ignores the stick (at its start, after a pause or a station
 * change), from a stick that holds still. Later the known centre is enough, unless the stick
 * holds still somewhere else for longer, which replaces a centre learned from a held stick.
 */
export class StickCentre {
  private readonly centre = { x: 0, y: 0, twist: 0 };
  private learned = false;
  private readonly at = { x: NaN, y: NaN, twist: NaN };
  private still = 0;

  /** Subtract the centre, keeping full deflection at both stops. */
  apply(a: StickAxes): void {
    a.x = recentre(a.x, this.centre.x);
    a.y = recentre(a.y, this.centre.y);
    a.twist = recentre(a.twist, this.centre.twist);
  }

  /**
   * Feed a raw sample while the stick is ignored. True once it rests at a known centre: within
   * the flight's own dead zones of it, since a rest any further off would steer.
   */
  settle(a: StickAxes, tolerance: number, twistTolerance: number, dt: number): boolean {
    if (this.learned && near(a, this.centre, tolerance, twistTolerance)) return true;
    if (!near(a, this.at, STEADY, STEADY_TWIST)) {
      copyRest(a, this.at);
      this.still = 0;
      return false;
    }
    this.still += dt;
    if (this.still < (this.learned ? RELEARN_SECONDS : LEARN_SECONDS)) return false;
    if (Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(a.twist)) > MAX_OFFSET) return false;
    copyRest(a, this.centre);
    this.learned = true;
    this.still = 0;
    return true;
  }
}

type Rest = Pick<StickAxes, 'x' | 'y' | 'twist'>;
/** False when `b` is NaN (nothing sampled yet). */
const near = (a: Rest, b: Rest, d: number, dTwist: number) =>
  Math.abs(a.x - b.x) <= d && Math.abs(a.y - b.y) <= d && Math.abs(a.twist - b.twist) <= dTwist;
const copyRest = (from: Rest, to: Rest) => {
  to.x = from.x;
  to.y = from.y;
  to.twist = from.twist;
};
const recentre = (v: number, c: number) => Math.max(-1, Math.min(1, (v - c) / (v > c ? 1 - c : 1 + c)));

/** Lever travel that takes the throttle over from the keys, the wheel or the mission's start. */
const LEVER_TAKEOVER = 0.03;

/**
 * The lever sets the throttle outright, but only once it moves: a flight starts at the
 * mission's throttle wherever the lever was left, and the keys and wheel keep what they set
 * until the lever moves again.
 */
export class LeverThrottle {
  private from: number | null = null;
  private applied: number | null = null;

  /** The throttle was set from outside: wait for the lever to move from wherever it is. */
  release(): void {
    this.from = this.applied = null;
  }

  /** The throttle after this frame's lever sample. */
  update(lever: number, throttle: number): number {
    if (this.applied === null || this.applied !== throttle) {
      if (this.applied !== null || this.from === null) this.from = lever;
      this.applied = null;
      if (Math.abs(lever - this.from) < LEVER_TAKEOVER) return throttle;
    }
    this.applied = lever;
    return lever;
  }
}
