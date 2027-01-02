/**
 * Distance haze, the one place it is defined (docs/world.md, "Renderer").
 *
 * The scene is drawn in linear high dynamic range and tone-mapped at the end. Today's WebGL game mixed
 * haze after tone mapping, in display values; a plain linear mix before tone mapping makes distant
 * things look too hazy. So haze mixes in a perceptual space, `pow(mix(pow(c, g), pow(fog, g), k), 1/g)`,
 * which comes close to the old look and keeps bright things brighter than white.
 *
 * - Three's own materials get it through `scene.fogNode = hazeFogNode()`.
 * - Custom node materials call `applyHaze(rgb, viewDistance)` on their linear color and set `fog: false`
 *   (or leave `fog: true` and let `scene.fogNode` do it, when their output is an ordinary lit color).
 *
 * The uniforms are module-level: one world renderer draws at a time. Each keeps its own values and writes them
 * before every drawing (`applySharedUniforms` in worldRenderer.ts), so one started late and thrown away can't
 * leave its haze in another's picture. They hold no GPU resource. They are in renderGroup, uploaded once a drawing for
 * every object: in the default objectGroup, an object three doesn't refresh (one that hasn't moved) keeps old values.
 */
import { Color } from 'three';
import { exp, float, max, mix, output, positionView, pow, renderGroup, uniform, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { displayToLinearCpu } from './nodes/shared';

/**
 * Exponent of the space haze mixes in, chosen by the smallest error against today's mix after tone mapping over
 * typical ground, cloud and sky colors (haze.test.ts): 1/7 gives 0.012 mean display error, 1/2.2 gives 0.023, a
 * linear mix 0.053. The error is flat from about 0.1 to 0.2.
 */
export const HAZE_GAMMA = 1 / 7;

/** Linear fog color: `displayToLinear` of the display color today's game mixed toward. */
export const hazeColor = uniform(new Color(0.7, 0.75, 0.8)).setGroup(renderGroup);
/** FogExp2 density (1/m): amount = 1 - exp(-(density × distance)²). */
export const hazeDensity = uniform(0.00005).setGroup(renderGroup);

/** How much haze at `distance` meters, 0..1, as three's FogExp2. */
export const hazeAmount = (distance: Node<'float'>): Node<'float'> => float(1).sub(exp(hazeDensity.mul(distance).pow(2).negate()));

/** Mix `rgb` (linear) toward `fog` (linear) by `amount` in the perceptual space. */
export function hazeMix(rgb: Node<'vec3'>, fog: Node<'vec3'>, amount: Node<'float'>): Node<'vec3'> {
  const a = pow(max(rgb, vec3(0)), vec3(HAZE_GAMMA));
  const b = pow(max(fog, vec3(0)), vec3(HAZE_GAMMA));
  return pow(mix(a, b, amount), vec3(1 / HAZE_GAMMA));
}

/** Haze a linear color seen from `distance` meters away. For custom node materials. */
export const applyHaze = (rgb: Node<'vec3'>, distance: Node<'float'>): Node<'vec3'> => hazeMix(rgb, hazeColor.rgb, hazeAmount(distance));

/** For `scene.fogNode`: hazes every material that has `fog: true`. */
export const hazeFogNode = (): Node<'vec4'> => vec4(applyHaze(output.rgb, positionView.z.negate()), output.a);

/** CPU twin of `hazeMix`, per channel (tests and CPU estimates). */
export function hazeMixCpu(rgb: readonly number[], fog: readonly number[], amount: number, g = HAZE_GAMMA): [number, number, number] {
  const f = (c: number, h: number) => Math.pow((1 - amount) * Math.pow(Math.max(0, c), g) + amount * Math.pow(Math.max(0, h), g), 1 / g);
  return [f(rgb[0], fog[0]), f(rgb[1], fog[1]), f(rgb[2], fog[2])];
}

/**
 * The linear color that tone-maps to display color `d`: `linearToDisplay` (ACES filmic and the sRGB encoding)
 * inverted exactly (nodes/shared.ts, which also has it for shaders). Fully hazed pixels then match today's
 * exactly; part-hazed ones blend along `hazeMix`'s curve.
 */
export function displayToLinear(d: readonly [number, number, number], exposure = 1): [number, number, number] {
  const l = displayToLinearCpu(d);
  return [l[0] / exposure, l[1] / exposure, l[2] / exposure];
}

/** three.js ACESFilmicToneMapping + sRGB encode (CPU), exposure as renderer. */
export function linearToDisplay(rgb: [number, number, number], exposure: number): [number, number, number] {
  let r = (rgb[0] * exposure) / 0.6;
  let g = (rgb[1] * exposure) / 0.6;
  let b = (rgb[2] * exposure) / 0.6;
  // ACESInputMat (column-major in GLSL; applied as rows here)
  const ir = 0.59719 * r + 0.35458 * g + 0.04823 * b;
  const ig = 0.076 * r + 0.90834 * g + 0.01566 * b;
  const ib = 0.0284 * r + 0.13383 * g + 0.83777 * b;
  const fit = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
  const fr = fit(ir),
    fg = fit(ig),
    fb = fit(ib);
  r = 1.60475 * fr - 0.53108 * fg - 0.07367 * fb;
  g = -0.10208 * fr + 1.10813 * fg - 0.00605 * fb;
  b = -0.00327 * fr - 0.07276 * fg + 1.07602 * fb;
  const enc = (v: number) => {
    v = Math.min(1, Math.max(0, v));
    return v < 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  };
  return [enc(r), enc(g), enc(b)];
}
