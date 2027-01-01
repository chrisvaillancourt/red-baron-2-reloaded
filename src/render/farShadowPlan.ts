/**
 * Where the sun's shadow maps sit and when the far one is drawn again: pure, so it can be tested in Node.
 *
 * Both maps are orthographic views down the sun. Their axes are fixed for a flight, because the sun doesn't move:
 * `right` = up × sun and `upL` = sun × right, as three's `lookAt` builds them for a camera with up = +Y.
 *
 * A map that moves by a fraction of a texel makes every shadow edge crawl. So a map's centre is snapped to whole
 * texels along both axes: the near map can then follow the camera every frame without swimming, and the far map,
 * drawn again only now and then, lands on the same texel grid each time, so a redraw doesn't shift what was there.
 *
 * The far map is square on the ground, not in light space. An orthographic box `h` high, seen from a sun at
 * elevation `el`, covers `h / sin(el)` of ground along the sun's bearing: at dawn most texels would fall far
 * beyond the trees. So its height is the ground square's depth times sin(el), plus room for tall things.
 */
import { Vector3 } from 'three';

export interface LightAxes {
  /** Toward the sun, unit. */
  sun: Vector3;
  right: Vector3;
  upL: Vector3;
}

/** The map's axes for this sun, as three's `lookAt` (up = +Y) gives them. */
export function lightAxes(sunDirection: Vector3): LightAxes {
  const sun = sunDirection.clone().normalize();
  const right = new Vector3(0, 1, 0).cross(sun);
  // Straight overhead: any horizontal axis will do.
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  const upL = sun.clone().cross(right).normalize();
  return { sun, right, upL };
}

/**
 * The point whose light-space x and y are those of `p` rounded to whole texels (`texelX`, `texelY` metres);
 * its depth along the sun is p's. Writes `out`.
 */
export function snapToTexels(p: Vector3, axes: LightAxes, texelX: number, texelY: number, out = new Vector3()): Vector3 {
  const a = Math.round(p.dot(axes.right) / texelX) * texelX;
  const b = Math.round(p.dot(axes.upL) / texelY) * texelY;
  const d = p.dot(axes.sun);
  return out.copy(axes.right).multiplyScalar(a).addScaledVector(axes.upL, b).addScaledVector(axes.sun, d);
}

export interface FarBox {
  /** Half the width across the sun, m (light-space x). */
  halfX: number;
  /** Half the height, m (light-space y). */
  halfY: number;
  texelX: number;
  texelY: number;
}

/**
 * The far map's box: `reach` metres of ground each way from its centre, in both directions on the ground,
 * with `tall` metres of room above the ground for the tops of trees and houses.
 */
export function farBox(reach: number, size: number, sunElevationSin: number, tall = 60): FarBox {
  const s = Math.max(0.05, Math.min(1, sunElevationSin));
  const c = Math.sqrt(1 - s * s);
  const halfX = reach;
  // Ground along the bearing appears `s` times shorter; a top `tall` high appears `tall·cos(el)` higher.
  const halfY = Math.min(reach, reach * s + tall * c);
  return { halfX, halfY, texelX: (2 * halfX) / size, texelY: (2 * halfY) / size };
}

export interface FarPlanState {
  /** Ground point under the map's centre when it was last drawn. */
  cx: number;
  cz: number;
  drawn: boolean;
  /** Frames since the last drawing. */
  sinceDraw: number;
  /** Frames since the still scenery last changed. */
  quiet: number;
  /** The still scenery changed since the last drawing. */
  stale: boolean;
}

/**
 * Counted in frames, not seconds: the picture tools hold the clock still while a scene loads, and the map must
 * still catch up with what streamed in.
 */
export interface FarPlanLimits {
  /** Redraw once the camera is this far, horizontally, from the centre, m. */
  recentre: number;
  /** Changed scenery is drawn once it has been still this many frames, and the last drawing is as old. */
  quietFrames: number;
  /** ... or, while it keeps changing, once the last drawing is this many frames old. */
  maxFrames: number;
}

export function newFarPlan(): FarPlanState {
  return { cx: 0, cz: 0, drawn: false, sinceDraw: 0, quiet: 0, stale: false };
}

/** Count a frame; `changed` if the still scenery changed in it. */
export function farTick(s: FarPlanState, changed: boolean): void {
  s.sinceDraw++;
  s.quiet = changed ? 0 : s.quiet + 1;
  if (changed) s.stale = true;
}

/**
 * Whether the far map should be drawn again this frame: never drawn; the camera has left the middle of it; or
 * the scenery it shows changed, and has since been still for a while or the last drawing is old. Moving counts only horizontally: a climb
 * changes nothing in a map of things on the ground.
 */
export function farNeedsRedraw(s: FarPlanState, camX: number, camZ: number, lim: FarPlanLimits): boolean {
  if (!s.drawn) return true;
  if (Math.hypot(camX - s.cx, camZ - s.cz) > lim.recentre) return true;
  if (!s.stale) return false;
  return (s.quiet >= lim.quietFrames && s.sinceDraw >= lim.quietFrames) || s.sinceDraw >= lim.maxFrames;
}

/** Note a drawing centred under (x, z). */
export function farDrawn(s: FarPlanState, x: number, z: number): void {
  s.cx = x;
  s.cz = z;
  s.drawn = true;
  s.sinceDraw = 0;
  s.stale = false;
}

/** Meters up the sun's ray from the camera that the near map's shadow camera sits (sunShadows.ts). */
export const LIGHT_BACK = 2000;

/**
 * The near map's far plane for a camera `camY` above sea level and a sun `sunY` high (its direction's y): far enough
 * to reach the ground along the sun's ray from the camera, with room to spare. With a reversed depth buffer, ground
 * beyond the far plane reads as shadowed. The ray is taken down to 400 m below sea level, past any ground, and the
 * sun no lower than 1.7 degrees, below the game's dawn and dusk (3.25 at the lowest): at 7,000 m that is about 133 km.
 */
export function nearShadowFar(camY: number, sunY: number): number {
  return Math.max(4000, LIGHT_BACK + 400 + (Math.max(0, camY) + 400) / Math.max(0.03, sunY));
}

/**
 * The near map's far plane to apply, given the one applied now and the one `needed` (nearShadowFar). It grows at once
 * whenever the needed one passes it, with 5% to spare so a climb rebuilds the projection only every few hundred meters:
 * kept until it was 8% short, a climb from 6,400 to 7,000 m outran nearShadowFar's own margin and the ground went
 * black. It shrinks only when more than 20% deeper than needed.
 */
export function keptShadowFar(applied: number, needed: number): number {
  return applied < needed || applied > needed * 1.2 ? needed * 1.05 : applied;
}
