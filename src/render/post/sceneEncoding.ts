/**
 * How the scene pass stores color (docs/world.md, "Post effects"): on each channel `e = k·c / (1 + k·c)` of the
 * linear light c, and not c itself.
 *
 * The graphics card averages what is stored: the samples of an anti-aliased edge, and whatever lies behind a
 * see-through puff. Averaged as linear light, a bright sky swallows dark things in front of it. Half a pixel of dark
 * wing over sky came out at 0.78 of white where the WebGL game, which averaged display values, showed 0.48, and
 * distant aircraft were thin and hard to spot. Averages of `e` come out within 0.011 (rms) of averages of display
 * values over the game's range of colors, with k fitted to three's ACES and sRGB; linear light was 0.157 off.
 *
 * It keeps the high dynamic range: `sceneDecode` gives the light back before the tone map and the glow, up to
 * `SCENE_MAX`. Anything that reads the scene pass's texture must decode it, and anything drawn into the pass
 * writes plain linear light: the pass's context encodes every material's output (`encodedOutput`).
 */
import { clamp, context, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';

type V3 = Node<'vec3'>;
type V4 = Node<'vec4'>;

const K = 5.2;
/**
 * Largest stored value read back: added-up fire and flashes can pass 1, which stands for endless light. This one shows
 * as 0.975 of white. More would only bleach: the tone map turns very bright orange white.
 */
const E_MAX = 0.95;
/** The most light the pass gives back. */
export const SCENE_MAX = E_MAX / (1 - E_MAX) / K;

export const sceneEncodeCpu = (c: number): number => (K * c) / (1 + K * c);
export function sceneDecodeCpu(e: number): number {
  const v = Math.min(E_MAX, Math.max(0, e));
  return v / (1 - v) / K;
}

export const sceneEncode = (linear: V3): V3 => {
  const kc = linear.mul(K).toVar();
  return kc.div(kc.add(1));
};
export const sceneDecode = (stored: V3): V3 => {
  const e = clamp(stored, vec3(0), vec3(E_MAX)).toVar();
  return e.div(vec3(1).sub(e)).div(K);
};

interface OutputBuilder {
  material: { premultipliedAlpha: boolean; userData: { writesStored?: boolean } };
}

/**
 * The context of a pass that stores its scene encoded: three calls `getOutput` at the end of every node material.
 * A material with `userData.writesStored` already writes what the pass stores (effects/tracers.ts).
 */
export const encodedOutput = () =>
  context({
    getOutput: (output: V4, { material }: OutputBuilder) => {
      if (material.userData.writesStored) return output;
      const o = output.toVar();
      if (!material.premultipliedAlpha) return vec4(sceneEncode(o.rgb), o.a);
      const a = o.a.max(1e-4).toVar();
      return vec4(sceneEncode(o.rgb.div(a)).mul(a), o.a);
    },
  });
