/**
 * Whether the shaders the world builds read the volumetric clouds: the veil over see-through effects and the spotting dot
 * (volumetric/cloudAccumulation.ts `cloudVeil`) and the shafts in the haze (haze.ts `hazeColorToward`). Off, those reads
 * are left out of every shader rather than skipped at run time, because a phone pays for every line of a shader, run or
 * not (D-145, D-155). The world sets it from its preset before it builds anything; one world draws at a time, as with
 * haze.ts's uniforms.
 */
export const volumetricShaders = { on: false };
