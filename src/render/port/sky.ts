// PORT: sky. Missing: the Preetham scattering of today's SkyDome GLSL (sky.ts FRAG: sun disc, Rayleigh and
// Mie, overcast grey, SKY_GAIN) and its haze band. This is a plain gradient from haze to a fixed blue.
import { BackSide, Color, Vector3 } from 'three';
import { mix, positionLocal, pow, smoothstep, uniform, vec3 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { IUniform } from 'three';

export type SkyMaterial = MeshBasicNodeMaterial & { uniforms: Record<string, IUniform> };

/** Same uniform names as today's SkyDome; `skyGain` is the caller's default. */
export function createSkyMaterial(skyGain: number): SkyMaterial {
  const u = {
    sunPosition: uniform(new Vector3(0, 1, 0)),
    rayleigh: uniform(1.5),
    turbidity: uniform(4),
    mieCoefficient: uniform(0.005),
    mieDirectionalG: uniform(0.8),
    skyGain: uniform(skyGain),
    sunDisc: uniform(1),
    /** Display-space haze color (sRGB), as today. */
    hazeColor: uniform(new Color(0.7, 0.75, 0.8)),
    hazeBand: uniform(0.08),
    overcast: uniform(0),
  };
  const mat = new MeshBasicNodeMaterial({ name: 'SkyDome', side: BackSide, depthWrite: false, depthTest: false, fog: false });
  const dir = positionLocal.normalize();
  const haze = pow(u.hazeColor.rgb, vec3(2.2)); // display to roughly linear
  const zenith = vec3(0.12, 0.25, 0.55);
  mat.colorNode = mix(haze, zenith, smoothstep(0.0, 0.45, dir.y));
  return Object.assign(mat, { uniforms: u as Record<string, IUniform> });
}
