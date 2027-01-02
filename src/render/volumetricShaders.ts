/**
 * Whether the shaders a renderer builds read the volumetric clouds and carry the new sky and haze: the veil over
 * see-through effects and the spotting dot (volumetric/cloudAccumulation.ts `cloudVeil`), the shafts, the thinning with
 * height and the sun's glow in the haze, and its mix on display values (haze.ts), and the high cloud in the sky
 * (sky.ts, cirrus.ts). Off, the shaders are the ones the game had before the volumetric clouds (a425434): those parts are
 * left out of every shader rather than skipped at run time, because a phone pays for every line of a shader, run or not
 * (D-145, D-155).
 *
 * The choice belongs to the renderer: the world marks its renderer before it builds anything, and a node made with
 * `byClouds` takes its branch when a renderer builds the material, from that renderer's mark. So two renderers can
 * exist at once (a recovery that starts late, rendererRecovery.ts), each with its own shaders, and a renderer nobody
 * marked (a dev page, a test) builds the plain ones.
 */
import { Fn } from 'three/tsl';
import type { Node } from 'three/webgpu';

const marked = new WeakMap<object, boolean>();

/** Set whether the shaders `renderer` builds from now on read the volumetric clouds. */
export function markVolumetricShaders(renderer: object, on: boolean): void {
  marked.set(renderer, on);
}

/** Forget `renderer`'s mark (its world is disposed): what it builds afterward is plain. */
export function forgetVolumetricShaders(renderer: object): void {
  marked.delete(renderer);
}

/** Whether `renderer` builds the shaders with the volumetric clouds. */
export function volumetricShadersOf(renderer: object | null | undefined): boolean {
  return renderer ? marked.get(renderer) === true : false;
}

/**
 * A node that is `on()` in the shaders of a renderer marked for the volumetric clouds and `off()` in any other's: the
 * branch is taken when the material is built, so the other one is not in the shader at all.
 */
export function byClouds<T extends Node>(on: () => T, off: () => T): T {
  return Fn((builder: { renderer?: object }) => (volumetricShadersOf(builder.renderer) ? on() : off()))() as unknown as T;
}
