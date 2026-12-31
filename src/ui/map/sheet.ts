/** What every map layer draws from: the view, the sheet it is drawn on and the shared inks. */
import type { Side, Waypoint } from '../../core/types';
import type { UnitSystem } from '../format';

export interface WorldPoint {
  x: number;
  z: number;
}

export interface MapMarker {
  kind: 'aircraft' | 'balloon' | 'ground';
  x: number;
  z: number;
  side: Side;
  /** Radians, 0 = north (aircraft only). */
  heading?: number;
  label?: string;
  isPlayer?: boolean;
  destroyed?: boolean;
}

export interface MapView {
  date: string;
  units: UnitSystem;
  /** Side the viewer fights for (labels "our lines"/"enemy lines"). */
  playerSide?: Side;
  /** Middle of the visible region; defaults to the world origin. */
  center?: WorldPoint;
  /** Visible width in metres; defaults to 60 km. */
  spanM?: number;
  route?: Waypoint[];
  routeStart?: WorldPoint;
  /** Index of the next waypoint (drawn highlighted). */
  activeWaypoint?: number;
  markers?: MapMarker[];
  homeAerodromeId?: string;
  title?: string;
  style?: 'briefing' | 'overlay';
}

/** One redraw: the canvas, the view it shows, and where world points fall on it. */
export interface Sheet {
  ctx: CanvasRenderingContext2D;
  view: MapView;
  /** Canvas size in device pixels. */
  W: number;
  H: number;
  /** Size unit for lettering and line widths: 1 px on a 700 px map. */
  u: number;
  center: WorldPoint;
  /** Visible width in metres. */
  span: number;
  /** Pixels per metre. */
  scale: number;
  sx(x: number): number;
  sy(z: number): number;
  /** Start a path through world points. */
  trace(points: readonly WorldPoint[]): void;
}

/** Draws one layer. It starts from the context's default state and may leave any state behind. */
export type Layer = (sheet: Sheet) => void;

/** Rounded line ends and corners, for everything drawn on top of the woods. */
export function roundPen(ctx: CanvasRenderingContext2D): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

export const PAPER = '#e9dcbc';
export const INK = '#2d241a';
export const INK_SOFT = 'rgba(45,36,26,0.55)';
export const WATER = '#9fb3b0';
export const WATER_INK = '#4f6f73';
export const WOOD = 'rgba(96,112,64,0.35)';
export const ALLIED = '#2f4a86';
export const CENTRAL = '#9a2a22';
