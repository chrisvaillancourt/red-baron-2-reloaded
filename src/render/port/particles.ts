// PORT: particles. Missing from today's particle FRAG (effects/particles.ts): the noise shapes (smoke,
// fire, debris), rotation and velocity stretch, the sun tint and the haze. These are round soft dots.
import { AdditiveBlending, Color, NormalBlending } from 'three';
import { attribute, float, length, positionGeometry, smoothstep, uniform } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { billboardVertex, withUniforms, type WithUniforms } from './common';

export type ParticleMaterial = WithUniforms<MeshBasicNodeMaterial>;

/** Instanced quads with `iPos` (xyz, size), `iCol` (rgb, alpha), `iMisc` and `iVel`. */
export function createParticleMaterial(additive: boolean): ParticleMaterial {
  const u = {
    uFogColor: uniform(new Color()),
    uFogDensity: uniform(0.00005),
    uAdditive: uniform(additive ? 1 : 0),
    uSunTint: uniform(new Color(1, 1, 1)),
  };
  const pos = attribute<'vec4'>('iPos', 'vec4');
  const col = attribute<'vec4'>('iCol', 'vec4');
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: additive ? AdditiveBlending : NormalBlending,
    fog: false,
  });
  mat.vertexNode = billboardVertex(pos.xyz, pos.w);
  mat.colorNode = additive ? col.rgb : col.rgb.mul(u.uSunTint.rgb);
  mat.opacityNode = col.w.mul(float(1).sub(smoothstep(0.4, 1.0, length(positionGeometry.xy))));
  return withUniforms(mat, u);
}
