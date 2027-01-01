/**
 * Camera input for the replay and photo mode, by the game's conventions (docs/game.md "Replay and
 * photo mode"): drag to turn (mouse or one finger), the wheel or a pinch to zoom; W/A/S/D with R/F
 * to fly the free camera and Q/E to roll a photograph; on a controller the right stick turns, the
 * triggers zoom or fly forward and back, X plays and pauses and Y changes camera. The bar's own
 * buttons, the D-pad, A, B and the bumpers belong to the menu navigation (src/ui/nav.ts).
 */
import type { CameraInput } from './replayCameras';

const DRAG_RAD_PER_PX = 0.006;
const STICK_RAD_PER_S = 2.2;
const DEAD = 0.18;

export interface ReplayInputOptions {
  /** The surface to drag on: the canvas. */
  surface: HTMLElement;
  /** The controller the menus follow, or null. */
  pad(): Gamepad | null;
  /** X and Y on the controller, once per press. */
  onButton(button: 'x' | 'y'): void;
}

const dead = (v: number) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

export class ReplayInput {
  /** Degrees of roll asked for this frame (Q/E), for photo mode. */
  roll = 0;
  private dx = 0;
  private dy = 0;
  private wheel = 0;
  private readonly keys = new Set<string>();
  private readonly touches = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private held = { x: false, y: false };
  /** A button held when the input was attached counts only once it has been let go. */
  private armed = false;
  private dragging: number | null = null;

  constructor(private readonly o: ReplayInputOptions) {}

  attach(): void {
    this.clear();
    const s = this.o.surface;
    s.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
    s.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  detach(): void {
    const s = this.o.surface;
    s.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onUp);
    s.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.clear();
  }

  /** Forget everything gathered and held. */
  private clear(): void {
    this.dx = this.dy = this.wheel = this.pinch = 0;
    this.keys.clear();
    this.touches.clear();
    this.dragging = null;
    this.armed = false;
  }

  /** This frame's input into `out`; what was gathered since the last frame is used up. */
  read(dt: number, out: CameraInput): void {
    out.yaw = this.dx * DRAG_RAD_PER_PX;
    out.pitch = this.dy * DRAG_RAD_PER_PX;
    out.zoom = this.wheel + this.pinch;
    this.dx = this.dy = this.wheel = this.pinch = 0;
    const k = (code: string) => (this.keys.has(code) ? 1 : 0);
    out.move.set(k('KeyD') - k('KeyA'), k('KeyR') - k('KeyF'), k('KeyW') - k('KeyS'));
    this.roll = (k('KeyE') - k('KeyQ')) * 40 * dt;
    this.readPad(dt, out);
  }

  private readPad(dt: number, out: CameraInput): void {
    const gp = this.o.pad();
    // Only a standard-mapped controller has a right stick and triggers where these are (a flight
    // stick's axes mean something else).
    if (!gp || gp.mapping !== 'standard') return;
    out.yaw += dead(gp.axes[2] ?? 0) * STICK_RAD_PER_S * dt;
    out.pitch -= dead(gp.axes[3] ?? 0) * STICK_RAD_PER_S * dt;
    const trig = (gp.buttons[7]?.value ?? 0) - (gp.buttons[6]?.value ?? 0);
    out.zoom += trig * 6 * dt;
    out.move.z += trig;
    for (const [b, i] of [['x', 2] as const, ['y', 3] as const]) {
      const down = !!gp.buttons[i]?.pressed;
      if (down && !this.held[b] && this.armed) this.o.onButton(b);
      this.held[b] = down;
    }
    this.armed = true;
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    if (e.button !== 0) return;
    this.dragging = e.pointerId;
    this.o.surface.setPointerCapture?.(e.pointerId);
  };

  private readonly onMove = (e: PointerEvent): void => {
    const t = this.touches.get(e.pointerId);
    if (t) {
      this.touchMove(e, t);
      return;
    }
    if (this.dragging !== e.pointerId) return;
    this.dx += e.movementX;
    this.dy += e.movementY;
  };

  private touchMove(e: PointerEvent, t: { x: number; y: number }): void {
    if (this.touches.size === 1) {
      this.dx += e.clientX - t.x;
      this.dy += e.clientY - t.y;
    } else if (this.touches.size === 2) {
      const other = [...this.touches.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(t.x - other.x, t.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      this.pinch += (after - before) / 40;
    }
    t.x = e.clientX;
    t.y = e.clientY;
  }

  private readonly onUp = (e: PointerEvent): void => {
    this.touches.delete(e.pointerId);
    if (this.dragging === e.pointerId) this.dragging = null;
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.wheel += -Math.sign(e.deltaY);
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement) return;
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.touches.clear();
    this.dragging = null;
  };
}
