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
 * The uniforms are module-level: one world renderer draws at a time, and each sets them in
 * `setEnvironment` and `update`. They hold no GPU resource.
 */
import { Color } from 'three';
import { exp, float, max, mix, output, positionView, pow, uniform, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';

/** Exponent of the perceptual space haze mixes in (see haze.test.ts for how it was chosen). */
export const HAZE_GAMMA = 1 / 2.2;

/** Linear fog color: the color that tone-maps to the display color today's game mixed toward. */
export const hazeColor = uniform(new Color(0.7, 0.75, 0.8));
/** FogExp2 density (1/m): amount = 1 - exp(-(density × distance)²). */
export const hazeDensity = uniform(0.00005);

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
