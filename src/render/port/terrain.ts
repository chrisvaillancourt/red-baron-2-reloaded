// PORT: terrain. Missing from terrainMaterial.ts's onBeforeCompile (which WebGPURenderer ignores): the
// whole ground pattern (fields, hedges, towns, roads, water, craters, trenches, the front), its relief
// and wetness, the grain texture, water ripples and cloud shadows. The trial branch writes it as
// groundPattern.ts and terrainNodeMaterial.ts. Until then the ground is lit pasture, darker in woods.
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, mix, uniform } from 'three/tsl';
import type { Color, IUniform } from 'three';

/** `u` is terrainMaterial.ts's uniform record (palette colors are updated in place by applyPalette). */
export function terrainMaterial(u: Record<string, IUniform>): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ roughness: 0.96, metalness: 0 });
  const pasture = uniform(u.uPasture.value as Color);
  const forest = uniform(u.uForest.value as Color);
  // aLand: forest, town, crater and beach weights per vertex (terrainSystem.ts).
  const land = attribute<'vec4'>('aLand', 'vec4');
  mat.colorNode = mix(pasture.rgb, forest.rgb, land.x);
  return mat;
}
