/**
 * Spotting dot: keeps distant aircraft visible as a fixed-pixel speck, as in
 * Red Baron II, where spotting a dot at a few miles was half the fight. A
 * real scout covers about 1 px at 4 km, which a GPU simply drops.
 *
 * The dot fades in as the aircraft's projected span shrinks below a few
 * pixels, and fades out with distance (spotting range), so it never draws
 * over a visible model and never reveals aircraft beyond the haze.
 *
 * It is a camera-facing quad sized every frame to DOT_PX CSS pixels, plus a
 * margin for the filter below. The WebGL game drew a point sprite; WebGPU draws
 * points one pixel wide whatever their size, which would make aircraft harder
 * to spot.
 *
 * The sprite's texture was read from its small mipmaps, which spread the dot
 * over a few pixels at a lower peak: measured in the old game against a clear
 * sky (960×540, 2,500 m), its darkest pixel had about 0.7 of the dot's opacity at
 * pixel ratio 1 (0.63–0.72) and 0.93 at 2, over about 12 and 47 device pixels.
 * Read exactly at each pixel centre, the gradient put almost all of it into one
 * pixel (0.97). So the gradient is filtered over each pixel's footprint, a tent
 * DOT_FOOTPRINT_PX device pixels in radius (`spotDotCoverage`), which gives 0.68
 * and 0.94 with the same total. The scene pass blends nearly as the WebGL game did (post/sceneEncoding.ts).
 */
import { Color, Mesh, PerspectiveCamera, PlaneGeometry, Vector3, type Camera } from 'three';
import {
  Discard,
  clamp,
  float,
  length,
  vec2,
  materialOpacity,
  mix,
  modelPosition,
  modelViewPosition,
  positionGeometry,
  positionView,
  select,
  uniform,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { billboardLocal } from '../nodes/shared';
import { cloudVeil, cloudVeilState } from '../volumetric/cloudAccumulation';
import { volumetricShadersOf } from '../volumetricShaders';

/** Screen size (px) of the dot and the span below which it takes over from the mesh. */
export const DOT_PX = 2.6;
export const DOT_FULL_BELOW_PX = 2.5;
export const DOT_GONE_ABOVE_PX = 7;
/** Spotting range: full strength to SPOT_NEAR, gone by SPOT_FAR (m). */
export const SPOT_NEAR = 3500;
export const SPOT_FAR = 9000;
/** The dot's colour (sRGB), a dark speck against sky and ground. */
const DOT_COLOR = 0x1a1612;
/** Radius of the tent each pixel filters the dot's gradient with, in device pixels. */
export const DOT_FOOTPRINT_PX = 1.2;
/** The filter's sample grid: offsets along one axis (× DOT_FOOTPRINT_PX) and their tent weights, summing to 2. */
const TAPS = [-0.75, -0.25, 0.25, 0.75] as const;
const TAP_WEIGHTS = [0.25, 0.75, 0.75, 0.25] as const;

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

/** Alpha of the dot at `r` (0 centre, 1 rim): the radial gradient the point sprite's texture held (1, 0.9 at 0.55, 0 at the rim). */
export function dotAlphaCpu(r: number): number {
  return r < 0.55 ? 1 - 0.1 * (r / 0.55) : 0.9 * (1 - Math.min(1, (r - 0.55) / 0.45));
}

function dotAlpha(r: Node<'float'>): Node<'float'> {
  return select(r.lessThan(0.55), mix(float(1), float(0.9), r.div(0.55)), mix(float(0.9), float(0), clamp(r.sub(0.55).div(0.45), 0, 1)));
}

/**
 * The dot's coverage of a pixel whose centre is (`dx`, `dy`) device pixels from the dot's centre, at `pixelRatio`:
 * the gradient over a disc DOT_PX CSS pixels across, filtered with the footprint tent. CPU twin of the shader.
 */
export function spotDotCoverage(dx: number, dy: number, pixelRatio: number): number {
  const radius = (DOT_PX / 2) * pixelRatio;
  let s = 0;
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      s +=
        TAP_WEIGHTS[i] *
        TAP_WEIGHTS[j] *
        dotAlphaCpu(Math.hypot(dx + TAPS[i] * DOT_FOOTPRINT_PX, dy + TAPS[j] * DOT_FOOTPRINT_PX) / radius);
  return s / 4;
}

/** How far the filtered dot reaches from its centre, in CSS pixels: the quad's half-size. */
export const spotDotReachPx = (pixelRatio: number): number => DOT_PX / 2 + DOT_FOOTPRINT_PX / pixelRatio;

/** How much stronger a faint dot is drawn (spotDotDrawnOpacity). */
const BLEND_GAIN = 0.06;

/**
 * The opacity the dot is drawn with at spotting strength `opacity`. The scene pass blends on its stored curve, which
 * against a bright sky darkens a faint dot about a tenth less than today's display-value blend did, and the ground a
 * little more. So a faint dot is drawn slightly stronger, which keeps its summed darkness within 10% of today's over
 * sky and ground at every strength (spotDot.test.ts, "as it appears").
 */
export function spotDotDrawnOpacity(opacity: number): number {
  return Math.min(1, opacity * (1 + BLEND_GAIN * (1 - opacity)));
}

export type SpotDotMaterial = MeshBasicNodeMaterial & { uniforms: { metresPerPx: { value: number }; pixelRatio: { value: number } } };

/**
 * The dot's material: a quad at the object's origin, facing the camera, 2 · `spotDotReachPx` CSS pixels across.
 * `metresPerPx` is the size of one CSS pixel one metre from the eye (1 / `cssPxPerRad`) and `pixelRatio` the
 * renderer's, set before each draw; `opacity` is the spotting rule.
 */
function createSpotDotMaterial(): SpotDotMaterial {
  const metresPerPx = uniform(0.001);
  const pixelRatio = uniform(1);
  const mat = new MeshBasicNodeMaterial({ name: 'SpotDot', transparent: true, depthWrite: false, fog: false, opacity: 0 });
  // The quad is local (±0.5, ±0.5, 0); it is drawn around the object's origin.
  const viewZ = modelViewPosition.z.negate();
  const quadPx = float(DOT_PX).add(float(2 * DOT_FOOTPRINT_PX).div(pixelRatio)); // CSS pixels
  mat.positionNode = billboardLocal(modelPosition, positionGeometry.xy.mul(quadPx.mul(viewZ).mul(metresPerPx)));
  const dark = new Color(DOT_COLOR);
  const rgb = vec3(dark.r, dark.g, dark.b);
  mat.colorNode = rgb;
  // `spotDotCoverage`, unrolled: this fragment's offset from the centre in device pixels, then the tent's taps.
  const at = positionGeometry.xy.mul(quadPx.mul(pixelRatio)).toVar();
  const radius = float(DOT_PX / 2).mul(pixelRatio);
  let cover: Node<'float'> = float(0);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      const o = vec2(TAPS[i] * DOT_FOOTPRINT_PX, TAPS[j] * DOT_FOOTPRINT_PX);
      cover = cover.add(dotAlpha(length(at.add(o)).div(radius)).mul((TAP_WEIGHTS[i] * TAP_WEIGHTS[j]) / 4));
    }
  // Through volumetric cloud the dot fades as the aircraft does: by the cloud between it and the eye (1 on Low).
  const a = cover.mul(materialOpacity).mul(cloudVeil(positionView.length())).toVar();
  Discard(a.lessThan(0.002));
  mat.opacityNode = a;
  return Object.assign(mat, { uniforms: { metresPerPx, pixelRatio } });
}

/** The dot, and the height in device pixels of the picture it was last drawn in (0 before then). */
export function createSpotDot(span: number): { points: Mesh; material: SpotDotMaterial; drawnHeight: () => number } {
  let drawnHeight = 0;
  const material = createSpotDotMaterial();
  // `points` keeps the name callers know from the point-sprite version.
  const points = new Mesh(new PlaneGeometry(1, 1), material);
  points.name = 'SpotDot';
  // After the volumetric clouds' slices (renderOrder 10-12), so a cloud behind the dot leaves it alone; before the
  // sprite clouds on Low, which cover it as they always did. Set here as well as before each draw: three sorts what it
  // draws before any onBeforeRender, so a dot made in flight would otherwise spend its first frame behind the cloud.
  // Before each draw, by the drawing renderer's own mark too: a Low renderer alive beside a High one keeps its dots
  // under its sprites.
  const order = (renderer?: object) => (cloudVeilState.active && (!renderer || volumetricShadersOf(renderer)) ? 19 : 3);
  points.renderOrder = order();
  points.frustumCulled = false;
  points.onBeforeRender = (renderer: { domElement: HTMLCanvasElement; getPixelRatio(): number }, _scene, camera: Camera) => {
    drawnHeight = renderer.domElement.height;
    const fov = camera instanceof PerspectiveCamera ? camera.fov : 70;
    const pxPerRad = cssPxPerRad(renderer.domElement.height, renderer.getPixelRatio(), fov);
    const dist = camera.position.distanceTo(points.getWorldPosition(_wp));
    material.opacity = spotDotDrawnOpacity(spotDotOpacity(span, dist, pxPerRad));
    // For the next frame: whether the volumetric clouds draw can change with the weather.
    points.renderOrder = order(renderer);
    material.uniforms.metresPerPx.value = 1 / pxPerRad;
    material.uniforms.pixelRatio.value = renderer.getPixelRatio();
  };
  return { points, material, drawnHeight: () => drawnHeight };
}

const _wp = new Vector3();
