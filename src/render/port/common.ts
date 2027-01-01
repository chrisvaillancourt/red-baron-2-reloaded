/**
 * Shared by the placeholder materials in this folder (see README.md): a node material that also carries
 * today's uniform record, so callers that set `material.uniforms.x.value` keep working unchanged.
 */
import type { IUniform } from 'three';
import { cameraProjectionMatrix, cameraViewMatrix, positionGeometry, vec4 } from 'three/tsl';
import type { Node, NodeMaterial } from 'three/webgpu';

export type WithUniforms<M extends NodeMaterial> = M & { uniforms: Record<string, IUniform> };

export function withUniforms<M extends NodeMaterial>(mat: M, uniforms: object): WithUniforms<M> {
  return Object.assign(mat, { uniforms: uniforms as Record<string, IUniform> });
}

/** Clip position of a camera-facing quad corner: `center` in world space, quad corners ±1 scaled by `size` m. */
export function billboardVertex(center: Node<'vec3'>, size: Node<'float'>): Node<'vec4'> {
  const mv = cameraViewMatrix.mul(vec4(center, 1));
  return cameraProjectionMatrix.mul(mv.add(vec4(positionGeometry.xy.mul(size), 0, 0)));
}
