/**
 * In-flight HUD contract. The flight session (src/game) builds a `HudView`
 * each frame from the player entity, camera and world, and calls
 * `hud.update(view)`. All fields are plain data; units are SI (m, m/s, rad).
 *
 * Screen positions are normalised: x, y in 0..1 from the top-left of the
 * viewport. Screen-space angles are radians, 0 = up, clockwise positive.
 */
import type { Nation } from '../../core/types';
import type { EdgeAction } from '../../game/input';
import type { MapView } from '../map/mapRenderer';

export type HudCameraView = 'cockpit' | 'chase' | 'padlock' | 'flyby' | 'target' | 'gunner' | 'bombsight';

/** The player's crew seat (docs/bombers.md), for aircraft with more than one station. */
export interface HudSeat {
  /** "Pilot", "Observer", "Nose gunner"… */
  label: string;
  /** 1-based position in the aircraft's station list, and the number of stations. */
  index: number;
  count: number;
  /** An AI pilot is flying while the player works this station. */
  aiFlying: boolean;
}

/** The gunner's view: the ring sight on the gun's line and the edge of its field of fire. */
export interface HudGunnerSight {
  /** Where the gun points (the view looks along it, so usually the screen centre). */
  ring: HudScreenPoint;
  /** The aim is held at the edge of the field of fire. */
  limited: boolean;
  /** The field of fire's outer edge as screen polylines (x, y fractions; may run off screen). */
  arcEdges: { x: number; y: number }[][];
}

export type HudReleaseCue = 'none' | 'run-in' | 'release' | 'past';

/**
 * The bombsight view: down the sight line to where a bomb would land, the heading at the top
 * of the screen. The target runs down the drift wire to the impact mark.
 */
export interface HudBombsight {
  /** Where a bomb released now would land (pinned to the edge when off screen), or null. */
  impact: HudScreenPoint | null;
  /** Drift, radians, positive when the ground track lies right of the heading. */
  driftAngle: number;
  /**
   * The drift wire: the ground track through the impact point, as screen points (x, y
   * fractions, may run off screen). Empty: draw it through the centre at `driftAngle`.
   */
  wire: { x: number; y: number }[];
  cue: HudReleaseCue;
  /** Seconds until the release point, for 'run-in'. */
  timeToRelease: number | null;
  /** Metres the target lies right (+) or left (-) of the track: steer toward it. */
  crossM: number;
  /** The target of the run, when there is one (pinned to the edge when off screen). */
  target: HudScreenPoint | null;
  /** The key that releases a bomb, for the cue ("R"). */
  releaseKey: string;
}

export interface HudBombs {
  /** Bombs aboard, all stores, and the full load. */
  left: number;
  total: number;
  /** The store released next, "112 lb R.L."; null with none left. */
  next: string | null;
}

export interface HudGun {
  /** "Vickers L", "Lewis", "Spandau R"… */
  label: string;
  /** Infinity when ammunition is unlimited (shown as ∞). */
  roundsLeft: number;
  /** Belt/drum capacity (for the fill bar). */
  capacity: number;
  /** Spare Lewis drums remaining (0 for belts). */
  spares: number;
  jammed: boolean;
  /** 0..1 progress of hammering a jam clear. */
  jamClearProgress: number;
  /** 0..1 drum-change progress; 0 when not reloading. */
  reloading: number;
  /** 0..1 barrel heat (optional). */
  heat?: number;
  /** Rear gun manned by an observer (shown dimmed). */
  observer?: boolean;
}

export interface HudDamage {
  /** 0 = pristine, 1 = destroyed. */
  engine: number;
  fuselage: number;
  leftWing: number;
  rightWing: number;
  tail: number;
  controls: number;
  fuelTank: number;
  onFire: boolean;
  smoking: boolean;
  fuelLeak: boolean;
  engineDead: boolean;
  pilotWounded: boolean;
}

export interface HudScreenPoint {
  x: number;
  y: number;
  /** True if the point is in front of the camera and inside the viewport. */
  onScreen: boolean;
  /** When off-screen: direction from screen centre to the point. */
  edgeAngle?: number;
}

export interface HudTarget {
  name: string;
  /** "Albatros D.V", "Observation balloon", "Supply dump"… */
  type: string;
  kind: 'aircraft' | 'balloon' | 'ground';
  friendly: boolean;
  /** Metres. */
  range: number;
  /** m/s, positive = closing. */
  closure: number;
  /** Degrees off the target's tail (0 = dead astern, 180 = head-on). */
  aspectDeg?: number;
  screen: HudScreenPoint;
  /** 0..1 visible damage estimate. */
  damage?: number;
  isAce?: boolean;
  /** Lead-computing aim point (optional; only drawn at 'relaxed' flight model). */
  lead?: HudScreenPoint;
}

export interface HudThreat {
  /** Screen-space angle to the threat (see header). */
  angle: number;
  distance: number;
  /** Behind/above and closing fast: drawn larger and pulsing. */
  danger: boolean;
  /** The threat is inside the view (already visible as a dot/box), so the ring can skip it. */
  onScreen?: boolean;
}

export type WingmanStatus = 'ok' | 'engaged' | 'damaged' | 'rtb' | 'down' | 'landed';

export interface HudWingman {
  name: string;
  status: WingmanStatus;
  /** Last order acknowledged, e.g. "Form up". */
  order?: string;
}

export interface HudWaypoint {
  index: number;
  total: number;
  label: string;
  distance: number;
  screen: HudScreenPoint;
  /** World bearing to the waypoint, radians clockwise from north (for the heading-tape caret). */
  bearing?: number;
}

export interface HudView {
  nation: Nation;
  view: HudCameraView;
  /** Show the round-gauge instrument cluster (chase/external views; the 3D cockpit has its own). */
  showInstruments: boolean;
  /** Metres/second true airspeed. */
  airspeed: number;
  /** Metres above sea level. */
  altitude: number;
  heightAboveGround: number;
  /** m/s, positive = climbing. */
  verticalSpeed: number;
  /** Radians, 0 = north, clockwise. */
  heading: number;
  gLoad: number;
  rpm: number;
  maxRpm: number;
  /** 0..1 */
  throttle: number;
  blip: boolean;
  engineType: 'rotary' | 'inline' | 'twin-inline';
  fuelL: number;
  fuelCapacityL: number;
  stalled: boolean;
  onGround: boolean;
  guns: HudGun[];
  damage: HudDamage;
  target: HudTarget | null;
  /** Mouse-aim instructor: where the mouse aims (circle) and where the nose points (cross). */
  mouseAim?: { aim: HudScreenPoint; nose: HudScreenPoint } | null;
  padlock: { active: boolean; name?: string; lost?: boolean };
  threats: HudThreat[];
  /**
   * The sun on screen (x, y as screen fractions from the top-left; radius of the
   * 15° glare cone in screen heights) and its glare strength 0..1. Drawn as a
   * wash-out that hides an aircraft close to the sun. Absent: no glare.
   */
  sunGlare?: { x: number; y: number; radius: number; strength: number };
  wingmen: HudWingman[];
  waypoint: HudWaypoint | null;
  /** Where the fixed guns converge on screen (optional). */
  gunReticle?: HudScreenPoint | null;
  timeCompression: number;
  /** Seconds since mission start. */
  missionTime: number;
  /** Optional tutorial hint line. */
  hint?: string | null;
  /** The player's crew seat; absent or null for a single-seater. */
  seat?: HudSeat | null;
  /** The gunner's view at a flexible gun (view 'gunner'). */
  gunnerSight?: HudGunnerSight | null;
  /** The bombsight (view 'bombsight'). */
  bombsight?: HudBombsight | null;
  /** Bombs aboard; absent or null when the sortie carries none. */
  bombs?: HudBombs | null;
}

export type HudMessageKind = 'radio' | 'info' | 'warning' | 'victory' | 'objective';

export interface HudMessageOptions {
  from?: string;
  kind?: HudMessageKind;
  /** Seconds on screen (default 6). */
  duration?: number;
}

export interface PauseCallbacks {
  /** Why the game paused by itself, shown on the card. Left out when the player asked for it. */
  reason?: string;
  onResume(): void;
  onEndFlight(): void;
  onQuit(): void;
  onRestart?(): void;
  /** Photo mode over the paused flight (absent: no aircraft of his to photograph). */
  onPhotoMode?(): void;
}

export interface EndFlightPromptOptions {
  /** True when the flight can end without penalty (friendly ground, no enemies near). */
  safe: boolean;
  /** Explanation, e.g. "Enemy aircraft within 3 km". */
  reason?: string;
  onConfirm(): void;
  onCancel(): void;
}

/** Live session ownership; action dispatch owns resume and any subsequent confirmation. */
export interface HudControllerOptions {
  gamepadAllowed(pad: Gamepad): boolean;
  onAction(action: EdgeAction): void;
  foregroundOverlay(): HTMLElement | null;
  /**
   * True when an open map holds the flight (touch-capable flights). Otherwise the pilot
   * flies on under it, so HUD navigation leaves it alone and the flight input closes it.
   */
  mapCapturesInput(): boolean;
}

export interface Hud {
  readonly element: HTMLElement;
  /** True while a HUD card captures input; the desktop map is not a simulation hold. */
  readonly menuOpen: boolean;
  readonly menuKind: 'pause' | 'actions' | 'end-flight' | 'abandon' | null;
  setControllerOptions(options: HudControllerOptions | null): void;
  /** Foreground first, then safe card cancellation, then map close. */
  handleMenuBack(): boolean;
  update(view: HudView): void;
  showMessage(text: string, opts?: HudMessageOptions): void;
  /** Toggle the wingman orders card; the game handles the order keys. */
  showWingmanMenu(open: boolean): void;
  showPauseMenu(cb: PauseCallbacks): void;
  hidePauseMenu(): void;
  showEndFlightPrompt(o: EndFlightPromptOptions): void;
  hideEndFlightPrompt(): void;
  /** Show the paper map overlay (null hides it). Call again each frame to animate markers. */
  showMap(view: MapView | null): void;
  /** Blackout (0..1, grey tunnel) or red-out (negative, down to -1). */
  setGEffect(v: number): void;
  /** Red flash when hit, 0..1; decays automatically. */
  setDamageFlash(intensity: number): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}
