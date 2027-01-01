/**
 * Haze colour for a renderer that tone-maps at the end (three's WebGPURenderer, visuals plan step 2).
 *
 * Today's haze colour is a display-space value mixed in after tone mapping (D-123). When fog mixes before the tone
 * map, the same colour on screen needs its linear pre-image: `displayToLinear` inverts `linearToDisplay` (ACES
 * filmic and the sRGB encoding). Fully fogged pixels then match exactly; part-fogged ones blend along a different
 * curve, because the tone map is not linear.
 */
import { linearToDisplay } from './sky';

/** Linear radiance that `linearToDisplay(·, exposure)` maps to `d`, by fixed-point iteration (channels interact only slightly). */
export function displayToLinear(d: readonly [number, number, number], exposure = 1): [number, number, number] {
  const out: [number, number, number] = [d[0], d[1], d[2]];
  for (let it = 0; it < 80; it++) {
    const got = linearToDisplay(out, exposure);
    for (let c = 0; c < 3; c++) out[c] *= Math.pow(Math.max(1e-4, d[c]) / Math.max(1e-4, got[c]), 2.2);
  }
  return out;
}
