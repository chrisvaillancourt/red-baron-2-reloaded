/**
 * Terrain material for three's WebGPURenderer (visuals plan step 2): a MeshStandardNodeMaterial.
 * Placeholder colouring from the land-use attributes while the ground pattern is ported.
 */
import { Color, Vector3, type Camera, type IUniform, type Texture, type Vector4 } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, mix, uniform } from 'three/tsl';
import type { TerrainPalette } from './terrainMaterial';

export interface TerrainNodeOptions {
  mask: Texture;
  maskRect: Vector4;
  grain: Texture;
  cloudShadow: Record<string, IUniform>;
  ground: 'computed' | 'textures';
}

export interface TerrainNodeMaterial {
  material: MeshStandardNodeMaterial;
  setPalette(p: TerrainPalette): void;
  update(time: number, camera: Camera, heightPx: number): void;
}

export function createTerrainNodeMaterial(_o: TerrainNodeOptions): TerrainNodeMaterial {
  const pasture = uniform(new Vector3());
  const forest = uniform(new Vector3());
  const land = attribute('aLand', 'vec4');
  const material = new MeshStandardNodeMaterial({ roughness: 0.96, metalness: 0 });
  material.colorNode = mix(pasture, forest, land.x);
  return {
    material,
    setPalette: (p) => {
      setLinear(pasture.value, p.pasture);
      setLinear(forest.value, p.forest);
    },
    update: () => {},
  };
}

const tmp = new Color();
/** A palette colour as the linear RGB three's WebGL renderer uploads for a Color uniform. */
function setLinear(v: Vector3, hex: string): void {
  tmp.set(hex);
  v.set(tmp.r, tmp.g, tmp.b);
}
