// PORT: winter trees. Missing from trees.ts's onBeforeCompile (which WebGPURenderer ignores): bare crowns,
// alpha 0.38 where the `crown` attribute is 1, scaled by `bare` (the `uBare` uniform), drawn with
// alpha-to-coverage, which needs a multisampled target. Until then winter crowns are solid.
import type { IUniform, Material } from 'three';

/** Returns the material the tree batches draw with; today's is drawn as three converts it. */
export function winterTreeMaterial<M extends Material>(base: M, _bare: IUniform<number>): M {
  return base;
}
