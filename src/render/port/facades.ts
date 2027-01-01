// PORT: facades and roof tiles. Missing from facades.ts's patch() (onBeforeCompile, which WebGPURenderer
// ignores): the procedural wall courses, windows, weathering and moss, and the roof tile rows
// (WALL_FRAG, ROOF_FRAG there). Until then walls and roofs are their flat colors.
import type { MeshStandardMaterial } from 'three';

/** Returns the material town walls draw with; today's is drawn as three converts it. */
export function facadeMaterial(base: MeshStandardMaterial, _kind: 'walls' | 'roofs'): MeshStandardMaterial {
  return base;
}
