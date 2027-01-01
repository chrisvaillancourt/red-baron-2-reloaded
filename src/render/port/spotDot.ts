// PORT: spotting dot. WebGPURenderer draws points one pixel wide whatever their size, so DOT_PX (2.6 px)
// is lost and distant aircraft get harder to spot (docs/visuals.md, step 2). Missing: a dot of DOT_PX
// CSS pixels, for instance a screen-sized sprite quad. Until then it is a one-pixel point.
import type { Texture } from 'three';
import { PointsNodeMaterial } from 'three/webgpu';

export function createSpotDotMaterial(map: Texture, sizePx: number): PointsNodeMaterial {
  return new PointsNodeMaterial({
    color: 0x1a1612,
    size: sizePx,
    sizeAttenuation: false,
    map,
    transparent: true,
    depthWrite: false,
    fog: false,
    opacity: 0,
  });
}
