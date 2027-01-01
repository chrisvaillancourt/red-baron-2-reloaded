// PORT: clouds. Missing from today's PUFF_FRAG and DECK_FRAG (clouds.ts): the noisy rim, sphere-normal
// lighting with the silver lining, the close and far fades, haze, and the deck's fbm coverage. The
// puffs here are flat soft discs between the shadow and lit colors; the decks are flat sheets.
import { Color, DoubleSide, NormalBlending, Vector3 } from 'three';
import { attribute, float, length, mix, positionGeometry, smoothstep, uniform } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { billboardVertex, withUniforms, type WithUniforms } from './common';

export type CloudMaterial = WithUniforms<MeshBasicNodeMaterial>;

/** Puffs: instanced quads with `iPuff` (xyz center, w radius) and `iShade` (shade, seed). */
export function createPuffMaterial(windOffset: Vector3, far: number): CloudMaterial {
  const u = {
    uWindOffset: uniform(windOffset),
    uSunDir: uniform(new Vector3(0, 1, 0)),
    uLit: uniform(new Color(1, 1, 1)),
    uShadow: uniform(new Color(0.5, 0.52, 0.58)),
    uFogColor: uniform(new Color()),
    uFogDensity: uniform(0.00005),
    uFar: uniform(far),
    uCamRight: uniform(new Vector3()),
    uCamUp: uniform(new Vector3()),
    uCamFwd: uniform(new Vector3()),
  };
  const puff = attribute<'vec4'>('iPuff', 'vec4');
  const shade = attribute<'vec2'>('iShade', 'vec2');
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: NormalBlending, fog: false });
  mat.vertexNode = billboardVertex(puff.xyz.add(u.uWindOffset), puff.w.mul(1.25));
  const r = length(positionGeometry.xy.mul(1.25));
  mat.colorNode = mix(u.uShadow.rgb, u.uLit.rgb, shade.x);
  mat.opacityNode = float(1)
    .sub(smoothstep(0.3, 0.76, r))
    .mul(0.92);
  return withUniforms(mat, u);
}

/** Overcast decks: flat sheets of `uCol` at `uCover`. */
export function createDeckMaterial(windOffset: Vector3, top: boolean): CloudMaterial {
  const u = {
    uWindOffset: uniform(windOffset),
    uCol: uniform(new Color()),
    uCover: uniform(0.8),
    uFogColor: uniform(new Color()),
    uFogDensity: uniform(0.00005),
    uIsTop: uniform(top ? 1 : 0),
  };
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide, fog: false });
  mat.colorNode = u.uCol.rgb;
  mat.opacityNode = u.uCover.mul(0.97);
  return withUniforms(mat, u);
}
