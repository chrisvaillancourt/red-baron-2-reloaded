// PORT: tracers. Missing from today's tracer VERT/FRAG (effects/tracers.ts): the streak that turns to face
// the eye along its axis, and the end caps. This draws each round as a quad of the same width and colors,
// widened in view space only.
import { DoubleSide, NormalBlending } from 'three';
import { abs, attribute, cameraProjectionMatrix, cameraViewMatrix, float, max, mix, positionGeometry, vec3, vec4 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';

/** Instanced quads with `iStart`, `iEnd` and `iHeat`; the quad's x runs 0..1 along, y -1..1 across. */
export function createTracerMaterial(): MeshBasicNodeMaterial {
  const start = attribute<'vec3'>('iStart', 'vec3');
  const end = attribute<'vec3'>('iEnd', 'vec3');
  const heat = attribute<'float'>('iHeat', 'float');
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    premultipliedAlpha: true,
    side: DoubleSide,
    fog: false,
  });
  const mv = cameraViewMatrix.mul(vec4(mix(start, end, positionGeometry.x), 1));
  const w = max(float(0.02), mv.xyz.length().mul(0.0028));
  mat.vertexNode = cameraProjectionMatrix.mul(mv.add(vec4(0, positionGeometry.y.mul(w), 0, 0)));
  const core = float(1).sub(abs(positionGeometry.y));
  const a = core
    .mul(core)
    .mul(float(0.25).add(positionGeometry.x.mul(0.75)))
    .mul(heat);
  const col = mix(vec3(1.0, 0.45, 0.12), vec3(1.0, 0.92, 0.6), core.mul(positionGeometry.x));
  mat.colorNode = col.mul(1.7).mul(a);
  mat.opacityNode = a;
  return mat;
}
