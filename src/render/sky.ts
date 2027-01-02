/**
 * Analytic daylight sky (Preetham et al. 1999), adapted from three.js'
 * examples/jsm/objects/Sky.js (MIT) as it was before r188. Differences: no
 * depth trick (works with a reversed depth buffer), no built-in clouds, horizon
 * blends into the scene haze, and a JS port of the model (`skyRadiance`)
 * provides a matching fog colour.
 *
 * The node material is the GLSL SkyDome shader of the WebGL game, line for line
 * (the per-draw terms its vertex shader computed are evaluated per fragment,
 * which costs nothing that matters for one dome). It outputs linear radiance;
 * the renderer tone-maps at the end, as the GLSL did in its own shader. The
 * haze toward the horizon mixes in haze.ts's perceptual space instead of in
 * display values.
 */
import { BackSide, Color, Mesh, SphereGeometry, Vector3, type IUniform } from 'three';
import {
  Fn,
  PI,
  acos,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  pow,
  select,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { createCirrusUniforms, highCloudFn, type CirrusUniforms, type HighCloud } from './cirrus';
import { hazeColor, hazeColorToward, hazeMixDisplay, hazeMixGamma } from './haze';
import { byClouds } from './volumetricShaders';

export const SKY_GAIN = 0.55;

type F = Node<'float'>;
type V3 = Node<'vec3'>;

export type SkyMaterial = MeshBasicNodeMaterial & { uniforms: Record<string, IUniform> };

// Preetham constants (three's Sky.js).
const TOTAL_RAYLEIGH: [number, number, number] = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIE_CONST: [number, number, number] = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];

/** Rayleigh phase function of cosθ. */
const rayleighPhase = Fn(([cosTheta]: [F]) => float(0.05968310365946075).mul(float(1).add(cosTheta.mul(cosTheta)))).setLayout({
  name: 'skyRayleighPhase',
  type: 'float',
  inputs: [{ name: 'cosTheta', type: 'float' }],
});

/** Henyey-Greenstein phase function. */
const hgPhase = Fn(([cosTheta, g]: [F, F]) => {
  const g2 = g.mul(g);
  const inverse = float(1).div(pow(float(1).sub(g.mul(2).mul(cosTheta)).add(g2), 1.5));
  return float(0.07957747154594767).mul(float(1).sub(g2).mul(inverse));
}).setLayout({
  name: 'skyHgPhase',
  type: 'float',
  inputs: [
    { name: 'cosTheta', type: 'float' },
    { name: 'g', type: 'float' },
  ],
});

/**
 * The sky dome's material. Same uniform names as the WebGL SkyDome, so callers set them as before:
 * - `hazeColor` (linear) is the haze the sky fades to at and below the horizon **while the sun disc is off**,
 *   which is how the environment map is drawn (a dim ground colour, mixed linearly as the WebGL render target
 *   did). With the disc on, the sky hazes to the scene's haze colour (haze.ts), so its horizon meets the
 *   terrain's haze exactly whatever the caller copies here.
 * - `hazeBand` is how far above the horizon the haze reaches (direction.y); `overcast` 0..1 greys the sky.
 */
export function createSkyMaterial(skyGain: number, cirrus: CirrusUniforms = createCirrusUniforms()): SkyMaterial {
  const highCloud = highCloudFn(cirrus);
  const u = {
    sunPosition: uniform(new Vector3(0, 1, 0)),
    rayleigh: uniform(1.5),
    turbidity: uniform(4),
    mieCoefficient: uniform(0.005),
    mieDirectionalG: uniform(0.8),
    skyGain: uniform(skyGain),
    sunDisc: uniform(1),
    hazeColor: uniform(new Color(0.7, 0.75, 0.8)),
    hazeBand: uniform(0.08),
    overcast: uniform(0),
  };
  const mat = new MeshBasicNodeMaterial({ name: 'SkyDome', side: BackSide, depthWrite: false, depthTest: false, fog: false });

  mat.colorNode = Fn(() => {
    // --- the GLSL vertex stage: per-draw terms from the sun's position.
    const sunDirection = normalize(u.sunPosition);
    const zc = clamp(sunDirection.y, -1, 1);
    const sunE = float(1000).mul(max(0, float(1).sub(exp(float(1.6110731556870734).sub(acos(zc)).div(1.5).negate()))));
    const sunfade = float(1).sub(clamp(float(1).sub(exp(u.sunPosition.y.div(450000))), 0, 1));
    const rayleighCoefficient = u.rayleigh.sub(float(1).sub(sunfade));
    const betaR = vec3(...TOTAL_RAYLEIGH)
      .mul(rayleighCoefficient)
      .toVar();
    const betaM = vec3(...MIE_CONST)
      .mul(float(0.434).mul(float(0.2).mul(u.turbidity).mul(10e-18)))
      .mul(u.mieCoefficient)
      .toVar();

    // --- the GLSL fragment stage.
    const direction = normalize(positionWorld.sub(cameraPosition)).toVar();
    const zenithAngle = acos(max(0, direction.y));
    const inverse = float(1).div(cos(zenithAngle).add(float(0.15).mul(pow(float(93.885).sub(zenithAngle.mul(180).div(PI)), -1.253))));
    const sR = inverse.mul(8.4e3);
    const sM = inverse.mul(1.25e3);
    const Fex = exp(betaR.mul(sR).add(betaM.mul(sM)).negate()).toVar();
    const cosTheta = dot(direction, sunDirection).toVar();
    const betaRTheta = betaR.mul(rayleighPhase(cosTheta.mul(0.5).add(0.5)));
    const betaMTheta = betaM.mul(hgPhase(cosTheta, u.mieDirectionalG));
    const ratio = betaRTheta.add(betaMTheta).div(betaR.add(betaM)).mul(sunE).toVar();
    const Lin = pow(ratio.mul(float(1).sub(Fex)), vec3(1.5)).toVar();
    Lin.mulAssign(mix(vec3(1), pow(ratio.mul(Fex), vec3(0.5)), clamp(pow(float(1).sub(sunDirection.y), 5), 0, 1)));
    const L0 = Fex.mul(0.1);
    const sundisc = smoothstep(0.99995, 0.99995 + 0.00002, cosTheta).mul(u.sunDisc);
    const sundiscColor = min(Fex.mul(sunE), vec3(80)).mul(sundisc.mul(760)).mul(float(1).sub(u.overcast));
    const texColor = Lin.add(L0)
      .mul(0.04)
      .add(sundiscColor)
      .add(vec3(0, 0.0003, 0.00075));
    const ret = pow(texColor, vec3(float(1).div(float(1.2).add(sunfade.mul(1.2))))).toVar();
    // Overcast: desaturate and darken toward a flat grey.
    const lum = dot(ret, vec3(0.299, 0.587, 0.114));
    ret.assign(mix(ret, vec3(lum.mul(0.85)), u.overcast.mul(0.85)));
    // The high thin cloud, and the haze's glow and shafts, only in the shaders of a renderer with the volumetric clouds:
    // without them the sky is a425434's (volumetricShaders.ts).
    const clearSky: V3 = ret.mul(u.skyGain);
    const linear: V3 = byClouds(
      () => highCloud(direction, clearSky),
      () => clearSky,
    );

    // Haze toward the horizon and below it (ground beyond the far plane).
    const haze = float(1).sub(smoothstep(-0.01, u.hazeBand, direction.y));
    const inView = byClouds(
      () => hazeMixDisplay(linear, hazeColorToward(direction), haze),
      () => hazeMixGamma(linear, hazeColor.rgb, haze),
    );
    const inEnvironment = mix(linear, u.hazeColor.rgb, haze);
    return select(u.sunDisc.greaterThan(0.5), inView, inEnvironment);
  })();
  return Object.assign(mat, { uniforms: u as Record<string, IUniform> });
}

export interface SkyParams {
  sunDirection: Vector3;
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
  overcast: number;
}

export class SkyDome extends Mesh<SphereGeometry, SkyMaterial> {
  /** The high thin cloud's inputs (cirrus.ts). */
  readonly cirrus: CirrusUniforms;
  private highWind = 0;

  constructor(cirrus: CirrusUniforms = createCirrusUniforms()) {
    super(new SphereGeometry(1000, 48, 24), createSkyMaterial(SKY_GAIN, cirrus));
    this.cirrus = cirrus;
    this.name = 'sky';
    this.renderOrder = -1000;
    this.frustumCulled = false;
  }

  setParams(p: SkyParams): void {
    const u = this.material.uniforms;
    u.sunPosition.value.copy(p.sunDirection).multiplyScalar(450000);
    u.turbidity.value = p.turbidity;
    u.rayleigh.value = p.rayleigh;
    u.mieCoefficient.value = p.mieCoefficient;
    u.mieDirectionalG.value = p.mieDirectionalG;
    u.overcast.value = p.overcast;
  }

  /** The day's high cloud, lit by `sun` (linear, with intensity) and `sky` (linear). */
  setHighCloud(hc: HighCloud, sunDirection: Vector3, sun: Color, sky: Color): void {
    const c = this.cirrus;
    c.cirrusCover.value = hc.cirrus;
    c.altoCover.value = hc.altocumulus;
    c.streak.value.set(hc.streak[0], hc.streak[1]);
    c.sunDir.value.copy(sunDirection);
    c.sun.value.copy(sun);
    c.sky.value.copy(sky);
    this.highWind = 18;
  }

  /** Mission time: the high layers drift slowly along their streaks. */
  setTime(t: number): void {
    const c = this.cirrus;
    c.drift.value.set(c.streak.value.x, c.streak.value.y).multiplyScalar(this.highWind * t);
  }
}

// ---------------------------------------------------------------------------
// JS port (for fog colour and CPU lighting estimates).
// ---------------------------------------------------------------------------

const totalRayleigh = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MieConst = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];

/** Linear (pre-tonemap, including SKY_GAIN) sky radiance in direction `dir`. */
export function skyRadiance(dir: Vector3, p: SkyParams, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const sun = p.sunDirection;
  const sunY = sun.y;
  const zc = Math.max(-1, Math.min(1, sunY));
  const sunE = 1000 * Math.max(0, 1 - Math.exp(-((1.6110731556870734 - Math.acos(zc)) / 1.5)));
  const sunfade = 1 - Math.min(1, Math.max(0, 1 - Math.exp((sunY * 450000) / 450000)));
  const rc = p.rayleigh - (1 - sunfade);
  const c = 0.2 * p.turbidity * 10e-18;
  const zenithAngle = Math.acos(Math.max(0, dir.y));
  const inv = 1 / (Math.cos(zenithAngle) + 0.15 * Math.pow(93.885 - (zenithAngle * 180) / Math.PI, -1.253));
  const sR = 8.4e3 * inv;
  const sM = 1.25e3 * inv;
  const cosTheta = dir.x * sun.x + dir.y * sun.y + dir.z * sun.z;
  const rPhase = 0.05968310365946075 * (1 + Math.pow(cosTheta * 0.5 + 0.5, 2));
  const g = p.mieDirectionalG;
  const mPhase = 0.07957747154594767 * ((1 - g * g) / Math.pow(1 - 2 * g * cosTheta + g * g, 1.5));
  const mixF = Math.min(1, Math.max(0, Math.pow(1 - sunY, 5)));
  const gamma = 1 / (1.2 + 1.2 * sunfade);
  let lumAcc = 0;
  for (let i = 0; i < 3; i++) {
    const bR = totalRayleigh[i] * rc;
    const bM = 0.434 * c * MieConst[i] * p.mieCoefficient;
    const fex = Math.exp(-(bR * sR + bM * sM));
    const ratio = (bR * rPhase + bM * mPhase) / (bR + bM);
    let lin = Math.pow(sunE * ratio * (1 - fex), 1.5);
    lin *= 1 + (Math.pow(sunE * ratio * fex, 0.5) - 1) * mixF;
    const tex = (lin + 0.1 * fex) * 0.04 + (i === 1 ? 0.0003 : i === 2 ? 0.00075 : 0);
    out[i] = Math.pow(tex, gamma);
  }
  lumAcc = out[0] * 0.299 + out[1] * 0.587 + out[2] * 0.114;
  for (let i = 0; i < 3; i++) out[i] = (out[i] + (lumAcc * 0.85 - out[i]) * p.overcast * 0.85) * SKY_GAIN;
  return out;
}

export { linearToDisplay } from './haze';
