// PORT: aerodrome grass. Missing from AerodromeLayer.wearGrass()'s onBeforeCompile (which WebGPURenderer
// ignores): patchy growth, the worn landing lane and apron, and the feathered edge into the fields.
// Until then the landing ground is an even, opaque carpet of the season's grass color.
import type { MeshStandardMaterial } from 'three';

export function aerodromeGrassMaterial(base: MeshStandardMaterial): MeshStandardMaterial {
  base.transparent = false;
  base.depthWrite = true;
  return base;
}
