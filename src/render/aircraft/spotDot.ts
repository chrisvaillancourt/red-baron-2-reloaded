/**
 * Spotting dot: keeps distant aircraft visible as a fixed-pixel speck, as in
 * Red Baron II, where spotting a dot at a few miles was half the fight. A
 * real scout covers about 1 px at 4 km, which a GPU simply drops.
 *
 * The dot fades in as the aircraft's projected span shrinks below a few
 * pixels, and fades out with distance (spotting range), so it never draws
 * over a visible model and never reveals aircraft beyond the haze.
 *
 * It is a camera-facing quad sized every frame to DOT_PX CSS pixels. The
 * WebGL game drew a point sprite; WebGPU draws points one pixel wide whatever
 * their size, which would make aircraft harder to spot.
 */
import { Color, Mesh, PerspectiveCamera, PlaneGeometry, Vector3, type Camera } from 'three';
import {
  Discard,
  clamp,
  float,
  length,
  materialOpacity,
  mix,
  modelPosition,
  modelViewPosition,
  positionGeometry,
  select,
  uniform,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { hazeColor } from '../haze';
import { billboardLocal, seeThrough } from '../nodes/shared';

/** Screen size (px) of the dot and the span below which it takes over from the mesh. */
export const DOT_PX = 2.6;
export const DOT_FULL_BELOW_PX = 2.5;
export const DOT_GONE_ABOVE_PX = 7;
/** Spotting range: full strength to SPOT_NEAR, gone by SPOT_FAR (m). */
export const SPOT_NEAR = 3500;
export const SPOT_FAR = 9000;
/** The dot's colour (sRGB), a dark speck against sky and ground. */
const DOT_COLOR = 0x1a1612;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Opacity of the dot for an aircraft of `span` metres at `dist` metres, drawn `pxPerRad` pixels per radian. */
export function spotDotOpacity(span: number, dist: number, pxPerRad: number): number {
  if (dist <= 1) return 0;
  const spanPx = (span / dist) * pxPerRad;
  const takeover = 1 - smooth(DOT_FULL_BELOW_PX, DOT_GONE_ABOVE_PX, spanPx);
  const range = 1 - smooth(SPOT_NEAR, SPOT_FAR, dist);
  return takeover * range;
}

/** CSS pixels per radian at the centre of a view `canvasHeight` device pixels tall, at `pixelRatio`. */
export function cssPxPerRad(canvasHeight: number, pixelRatio: number, fovDeg: number): number {
  const h = canvasHeight / pixelRatio; // CSS pixels, like DOT_PX
  return h / 2 / Math.tan((fovDeg * Math.PI) / 180 / 2);
}

/**
 * Alpha of the dot at `r` (0 centre, 1 rim): the radial gradient the point sprite's texture held (1, 0.9 at 0.55, 0
 * at the rim), evaluated exactly. A 16-texel texture on a quad under 3 px is read from its smallest mipmaps, which
 * averaged the dot to a faint grey.
 */
function dotAlpha(r: Node<'float'>): Node<'float'> {
  return select(r.lessThan(0.55), mix(float(1), float(0.9), r.div(0.55)), mix(float(0.9), float(0), clamp(r.sub(0.55).div(0.45), 0, 1)));
}

export type SpotDotMaterial = MeshBasicNodeMaterial & { uniforms: { metresPerPx: { value: number } } };

/**
 * The dot's material: a quad DOT_PX across at the object's origin, facing the camera. `metresPerPx` is the size
 * of one CSS pixel one metre from the eye (1 / `cssPxPerRad`), set before each draw; `opacity` is the spotting rule.
 */
function createSpotDotMaterial(sizePx: number): SpotDotMaterial {
  const metresPerPx = uniform(0.001);
  const mat = new MeshBasicNodeMaterial({ name: 'SpotDot', transparent: true, depthWrite: false, fog: false, opacity: 0 });
  // The quad is local (±0.5, ±0.5, 0); it is drawn around the object's origin.
  const viewZ = modelViewPosition.z.negate();
  const size = float(sizePx).mul(viewZ).mul(metresPerPx);
  mat.positionNode = billboardLocal(modelPosition, positionGeometry.xy.mul(size));
  const dark = new Color(DOT_COLOR);
  const rgb = vec3(dark.r, dark.g, dark.b);
  mat.colorNode = rgb;
  const a = dotAlpha(length(positionGeometry.xy).mul(2)).mul(materialOpacity).toVar();
  Discard(a.lessThan(0.002));
  mat.opacityNode = seeThrough(a, rgb, hazeColor.rgb);
  return Object.assign(mat, { uniforms: { metresPerPx } });
}

export function createSpotDot(span: number): { points: Mesh; material: SpotDotMaterial } {
  const material = createSpotDotMaterial(DOT_PX);
  // `points` keeps the name callers know from the point-sprite version.
  const points = new Mesh(new PlaneGeometry(1, 1), material);
  points.name = 'SpotDot';
  points.renderOrder = 3;
  points.frustumCulled = false;
  points.onBeforeRender = (renderer: { domElement: HTMLCanvasElement; getPixelRatio(): number }, _scene, camera: Camera) => {
    const fov = camera instanceof PerspectiveCamera ? camera.fov : 70;
    const pxPerRad = cssPxPerRad(renderer.domElement.height, renderer.getPixelRatio(), fov);
    const dist = camera.position.distanceTo(points.getWorldPosition(_wp));
    material.opacity = spotDotOpacity(span, dist, pxPerRad);
    material.uniforms.metresPerPx.value = 1 / pxPerRad;
  };
  return { points, material };
}

const _wp = new Vector3();
