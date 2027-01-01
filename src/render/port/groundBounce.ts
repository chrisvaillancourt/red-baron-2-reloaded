// PORT: aircraft ground bounce. Missing from aircraftVisual.ts's patchGroundBounce (onBeforeCompile,
// which WebGPURenderer ignores): indirect light `uGroundBounce` from below, by clamp(0.5 - 0.5 n.y).
// Until then aircraft undersides get only the environment map.
import type { Color, IUniform, MeshStandardMaterial } from 'three';

export function groundBounceMaterial(base: MeshStandardMaterial, _bounce: IUniform<Color>): MeshStandardMaterial {
  return base;
}
