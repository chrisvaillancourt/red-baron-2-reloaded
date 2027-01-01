// PORT: rivers. Missing from RiverRibbons' onBeforeCompile (which WebGPURenderer ignores): the lift of
// the water with distance (about 3 mm per meter, at most 10 m) that keeps coarse terrain from biting
// into it. Until then distant rivers may break up where the terrain is coarse.
import type { Material } from 'three';

export function riverMaterial<M extends Material>(base: M): M {
  return base;
}
