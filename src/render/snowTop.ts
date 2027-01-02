/**
 * Snow on top of what stands or lies on the ground in layers of its own: hedges, garden hedges, streets and roads,
 * churches, and the hangars, huts and tents of aerodromes. The fields' snow is painted into the ground
 * (groundPattern.ts) and the houses' into their roofs (facades.ts); without this, hedges and roads stayed bare dark
 * lines across a white land, and churches and hangars bare roofs.
 */
import { MeshStandardNodeMaterial, type MeshStandardNodeMaterialParameters, type NodeBuilder } from 'three/webgpu';
import { diffuseColor, mix, normalWorld, smoothstep, vec3, vec4 } from 'three/tsl';
import { roofSnow } from './facades';

/** The color of lying snow (linear), as the fields' (groundPattern.ts). */
export const SNOW_TOP = [0.6, 0.62, 0.655] as const;

/**
 * A lit material that takes the day's snow on its upward faces, up to `most` (1 whole, less where it is trodden).
 * The snow goes over the instance's color, which a `colorNode` would be multiplied by (see facades.ts).
 */
export class SnowTopMaterial extends MeshStandardNodeMaterial {
  constructor(
    params: MeshStandardNodeMaterialParameters,
    private readonly most: number,
  ) {
    super(params);
  }

  override setupDiffuseColor(builder: NodeBuilder): void {
    super.setupDiffuseColor(builder);
    const lying = roofSnow.mul(smoothstep(0.15, 0.75, normalWorld.y)).mul(this.most);
    diffuseColor.assign(vec4(mix(diffuseColor.rgb, vec3(...SNOW_TOP), lying), diffuseColor.a));
  }
}
