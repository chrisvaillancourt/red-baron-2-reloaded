/**
 * Distance haze, the one place it is defined (docs/world.md, "Renderer").
 *
 * The scene is drawn in linear high dynamic range and tone-mapped at the end. Today's WebGL game mixed
 * haze after tone mapping, in display values; a plain linear mix before tone mapping makes distant
 * things look too hazy. With the volumetric clouds haze mixes on display values exactly,
 * `displayToLinear(mix(T(c), T(fog), k))` with T the renderer's tone map and sRGB encoding; what is brighter than
 * `HAZE_KNEE` carries its excess through the haze linearly, so the sun's glint on a distant cloud still glows. Without
 * them (Low, Medium, phones) the shaders keep a425434's mix in a perceptual space (`hazeMixGamma`) and its flat haze:
 * the thinning, the glow and the shafts below are left out of their shaders (volumetricShaders.ts).
 *
 * - Three's own materials get it through `scene.fogNode = hazeFogNode()`.
 * - Custom node materials call `applyHaze(rgb, viewDistance)` on their linear color and set `fog: false`
 *   (or leave `fog: true` and let `scene.fogNode` do it, when their output is an ordinary lit color).
 *
 * With the volumetric clouds the haze thins with height (visuals plan step 4): its density falls by e every
 * `hazeScaleHeight` metres above `hazeGround`, and the amount is that of today's squared exponential over the
 * *equivalent ground-level distance*, the distance times the mean density along the ray. `hazeGround` is always 0, so
 * visibility means exactly what the mission's weather says along the ground at sea level; over high ground the haze is
 * thinner. A view across at 2,000 m sees about six times as far (e^(2000/1100) = 6.2), and a view up clears.
 * The haze is brighter toward the sun (`hazeSunGlow`), and where the volumetric clouds shade the air, darker:
 * shafts of sunlight (`hazeShafts`, the share of each pixel's ray in sunlight, from the cloud march).
 *
 * The uniforms are module-level: one world renderer draws at a time. Each keeps its own values and writes them
 * before every drawing (`applySharedUniforms` in worldRenderer.ts), so one started late and thrown away can't
 * leave its haze in another's picture. They hold no GPU resource. They are in renderGroup, uploaded once a drawing for
 * every object: in the default objectGroup, an object three doesn't refresh (one that hasn't moved) keeps old values.
 */
import { Color, DataTexture, DataUtils, HalfFloatType, RGBAFormat, Vector3 } from 'three';
import {
  abs,
  cameraPosition,
  dot,
  exp,
  float,
  max,
  min,
  mix,
  normalize,
  output,
  positionView,
  positionWorld,
  renderGroup,
  pow,
  screenUV,
  select,
  texture,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import { displayToLinear as displayToLinearNode, displayToLinearCpu, linearToDisplayNode } from './nodes/shared';
import { byClouds } from './volumetricShaders';

/**
 * Linear brightness (brightest channel) above which a colour's excess is not tone-mapped for the mix but fades
 * linearly with the haze. 2.5 tone-maps to about 0.96, inside what `displayToLinear` can invert.
 */
export const HAZE_KNEE = 2.5;

/**
 * Exponent of the space a425434's haze mixed in (`hazeMixGamma`), chosen then by the smallest error against the WebGL
 * game's mix after tone mapping: 1/7 gave 0.012 mean display error, 1/2.2 0.023, a linear mix 0.053.
 */
export const HAZE_GAMMA = 1 / 7;

/** Linear fog color: `displayToLinear` of the display color today's game mixed toward. */
export const hazeColor = uniform(new Color(0.7, 0.75, 0.8)).setGroup(renderGroup);
/** FogExp2 density (1/m): amount = 1 - exp(-(density × distance)²). */
export const hazeDensity = uniform(0.00005).setGroup(renderGroup);

/** Height over which the haze thins by e (m); 1e9 gives today's flat haze. */
export const hazeScaleHeight = uniform(1100).setGroup(renderGroup);
/** Height where the haze has the weather's density (m). */
export const hazeGround = uniform(0).setGroup(renderGroup);
/** Direction to the sun, and the linear light the haze adds looking toward it. */
export const hazeSunDir = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
export const hazeSunGlow = uniform(new Color(0, 0, 0)).setGroup(renderGroup);
/** How much of the haze's light is sunlight that cloud shade takes away (0 = no shafts). */
export const hazeShaftDepth = uniform(0).setGroup(renderGroup);

// Half float: WebGL 2 refused to sample a 32-bit float placeholder in the fire's tests (INVALID_OPERATION).
const white = new DataTexture(new Uint16Array(4).fill(DataUtils.toHalfFloat(1)), 1, 1, RGBAFormat, HalfFloatType);
white.needsUpdate = true;
/** Share of each pixel's ray in sunlight (in `.w`), set by the volumetric clouds; 1 without them. */
export const hazeShafts = texture(white);
/** Resets `hazeShafts` to "all in sunlight" (no volumetric clouds). */
export function clearHazeShafts(): void {
  hazeShafts.value = white;
}

type F = Node<'float'>;

/** Mean haze density along a ray from height `y0` to `y1`, relative to the ground's. CPU twin: `heightFactorCpu`. */
export function heightFactor(y0: F, y1: F): F {
  const a = exp(max(y0.sub(hazeGround), 0).div(hazeScaleHeight).negate());
  const k = y1.sub(y0).div(hazeScaleHeight).clamp(-30, 30).toVar();
  return a.mul(select(abs(k).lessThan(1e-3), float(1).sub(k.mul(0.5)), float(1).sub(exp(k.negate())).div(k)));
}

/** CPU twin of `heightFactor` (tests). */
export function heightFactorCpu(y0: number, y1: number, scale: number, ground = 0): number {
  const a = Math.exp(-Math.max(y0 - ground, 0) / scale);
  const k = Math.max(-30, Math.min(30, (y1 - y0) / scale));
  return a * (Math.abs(k) < 1e-3 ? 1 - k * 0.5 : (1 - Math.exp(-k)) / k);
}

/** Extra density that doesn't thin with height (1/m): the white-out inside a cloud. */
export const hazeLocalDensity = uniform(0).setGroup(renderGroup);

/**
 * The clear air's extinction at sea level (1/m), Rayleigh and Mie, as the sky dome's Preetham model has it
 * (atmosphere.ts `airExtinction`), thinning by e every 8.4 km and 1.25 km of height as the model's own air does. The
 * weather's haze (above) is the low, thick layer; this is the air the sky's blue and its bright horizon come from.
 */
export const hazeAirRayleigh = uniform(1.3e-5).setGroup(renderGroup);
export const hazeAirMie = uniform(0).setGroup(renderGroup);
/** Scale heights of the sky model's air (m): Preetham's 8.4 km and 1.25 km. */
export const AIR_SCALE_M = { rayleigh: 8400, mie: 1250 } as const;

/** Mean of exp(-y / scale) along a ray from height y0 to y1 (sea level 0). */
const columnFactor = (y0: F, y1: F, scale: number): F => {
  const a = exp(max(y0, 0).div(-scale));
  const k = y1.sub(y0).div(scale).clamp(-30, 30).toVar();
  return a.mul(select(abs(k).lessThan(1e-3), float(1).sub(k.mul(0.5)), float(1).sub(exp(k.negate())).div(k)));
};

/**
 * Transmittance of the clear air over `distance` m from the camera along `dir` (world, unit): the share of a distant
 * cloud's own light and contrast that reaches the eye. The rest is the sky's light scattered in front of it, which is
 * the sky behind the cloud as far as the eye can tell, so the volumetric clouds fade into the sky by this
 * (cloudAccumulation.ts). CPU twin: `airTransmittanceCpu`.
 */
export const airTransmittanceAlong = (distance: F, dir: Node<'vec3'>): F => {
  const y1 = cameraPosition.y.add(dir.y.mul(distance));
  const tau = hazeAirRayleigh
    .mul(columnFactor(cameraPosition.y, y1, AIR_SCALE_M.rayleigh))
    .add(hazeAirMie.mul(columnFactor(cameraPosition.y, y1, AIR_SCALE_M.mie)))
    .mul(distance);
  return exp(tau.negate());
};

/** CPU twin of `airTransmittanceAlong` from height `y0` along a ray rising `dirY` a metre. */
export function airTransmittanceCpu(distance: number, y0: number, dirY: number, rayleigh: number, mie: number): number {
  const col = (scale: number) => heightFactorCpu(y0, y0 + dirY * distance, scale, 0);
  return Math.exp(-distance * (rayleigh * col(AIR_SCALE_M.rayleigh) + mie * col(AIR_SCALE_M.mie)));
}

/** CPU twin of `hazeAmountAlong` (no white-out): the weather's haze over `distance` from height `y0`, rising `dirY` a metre. */
export function hazeAmountAlongCpu(distance: number, y0: number, dirY: number, density: number, scale = 1100, ground = 0): number {
  const f = heightFactorCpu(y0, y0 + dirY * distance, scale, ground);
  return 1 - Math.exp(-((density * distance * f) ** 2));
}

/** How much haze at `distance` meters along ground level, 0..1, as three's FogExp2. */
export const hazeAmount = (distance: F): F => float(1).sub(exp(hazeDensity.mul(distance).pow(2).negate()));

/** Haze over `distance` m whose mean density is `factor` times the ground's (heightFactor), plus the local white-out. */
const hazeAmountScaled = (distance: F, factor: F): F =>
  float(1).sub(exp(hazeDensity.mul(distance).mul(factor).pow(2).add(hazeLocalDensity.mul(distance).pow(2)).negate()));

/** How much haze at `distance` meters from the camera along `dir` (world, unit): thinner with height. */
export const hazeAmountAlong = (distance: F, dir: Node<'vec3'>): F =>
  hazeAmountScaled(distance, heightFactor(cameraPosition.y, cameraPosition.y.add(dir.y.mul(distance))));

/** The haze's colour looking along `dir`: brighter toward the sun, darker where cloud shades the air. */
export function hazeColorToward(dir: Node<'vec3'>): Node<'vec3'> {
  const c = max(dot(dir, hazeSunDir), 0);
  const glow = hazeSunGlow.rgb.mul(pow(c, 5).mul(0.35).add(pow(c, 40).mul(0.9)));
  const lit = hazeShafts.sample(screenUV).w;
  const shade = float(1).sub(hazeShaftDepth.mul(float(1).sub(lit)));
  return hazeColor.rgb.mul(shade).add(glow.mul(lit));
}

/** The part of `c` (linear, non-negative) at or below HAZE_KNEE in its brightest channel, same hue. */
const belowKnee = (c: Node<'vec3'>): Node<'vec3'> => c.mul(min(float(1), float(HAZE_KNEE).div(max(max(c.x, max(c.y, c.z)), 1e-6))));

/** Mix `rgb` (linear) toward `fog` (linear) by `amount` on display values (CPU twin: `hazeMixCpu`). */
export function hazeMixDisplay(rgb: Node<'vec3'>, fog: Node<'vec3'>, amount: Node<'float'>): Node<'vec3'> {
  const c = max(rgb, vec3(0)).toVar();
  const lo = belowKnee(c).toVar();
  const k = amount.clamp(0, 1).toVar();
  const mixed = displayToLinearNode(mix(linearToDisplayNode(lo), linearToDisplayNode(belowKnee(max(fog, vec3(0)))), k));
  return mixed.add(c.sub(lo).mul(float(1).sub(k)));
}

/**
 * The mix the game had before the volumetric clouds (a425434), in a perceptual space,
 * `pow(mix(pow(c, g), pow(fog, g), k), 1/g)`, with `HAZE_GAMMA`: three pows, where the display mix runs the tone map
 * twice and its inverse once. CPU twin: `hazeMixGammaCpu`.
 */
export function hazeMixGamma(rgb: Node<'vec3'>, fog: Node<'vec3'>, amount: Node<'float'>): Node<'vec3'> {
  const a = pow(max(rgb, vec3(0)), vec3(HAZE_GAMMA));
  const b = pow(max(fog, vec3(0)), vec3(HAZE_GAMMA));
  return pow(mix(a, b, amount), vec3(1 / HAZE_GAMMA));
}

/**
 * Mix `rgb` (linear) toward `fog` (linear) by `amount`: on display values in the shaders of a renderer with the
 * volumetric clouds, with a425434's mix in any other's (volumetricShaders.ts).
 */
export const hazeMix = (rgb: Node<'vec3'>, fog: Node<'vec3'>, amount: Node<'float'>): Node<'vec3'> =>
  byClouds(
    () => hazeMixDisplay(rgb, fog, amount),
    () => hazeMixGamma(rgb, fog, amount),
  );

/** Haze a linear color seen from `distance` meters away, at the camera's height. For custom node materials. */
export const applyHaze = (rgb: Node<'vec3'>, distance: Node<'float'>): Node<'vec3'> => hazeMix(rgb, hazeColor.rgb, hazeAmount(distance));

/** Haze a linear color seen `distance` meters away along `dir` (world, unit), thinning with height (the volumetric clouds). */
export const applyHazeAlong = (rgb: Node<'vec3'>, distance: F, dir: Node<'vec3'>): Node<'vec3'> =>
  hazeMixDisplay(rgb, hazeColorToward(dir), hazeAmountAlong(distance, dir));

/**
 * For `scene.fogNode`: hazes every material that has `fog: true`. With the volumetric clouds the haze thins with height
 * and glows toward the sun; without them it is a425434's flat haze, the white-out inside a cloud in `hazeDensity`.
 */
export const hazeFogNode = (): Node<'vec4'> =>
  byClouds(
    () => {
      // Three's fog distance (view depth), with the height factor to this fragment's own height.
      const amount = hazeAmountScaled(positionView.z.negate(), heightFactor(cameraPosition.y, positionWorld.y));
      return vec4(hazeMixDisplay(output.rgb, hazeColorToward(normalize(positionWorld.sub(cameraPosition))), amount), output.a);
    },
    () => vec4(hazeMixGamma(output.rgb, hazeColor.rgb, hazeAmount(positionView.z.negate())), output.a),
  );

/** CPU twin of `hazeMixGamma`, per channel. */
export function hazeMixGammaCpu(rgb: readonly number[], fog: readonly number[], amount: number, g = HAZE_GAMMA): [number, number, number] {
  const f = (c: number, h: number) => Math.pow((1 - amount) * Math.pow(Math.max(0, c), g) + amount * Math.pow(Math.max(0, h), g), 1 / g);
  return [f(rgb[0], fog[0]), f(rgb[1], fog[1]), f(rgb[2], fog[2])];
}

/** CPU twin of `hazeMixDisplay` (tests and CPU estimates). */
export function hazeMixCpu(rgb: readonly number[], fog: readonly number[], amount: number): [number, number, number] {
  const split = (v: readonly number[]) => {
    const c = [Math.max(0, v[0]), Math.max(0, v[1]), Math.max(0, v[2])];
    const s = Math.min(1, HAZE_KNEE / Math.max(c[0], c[1], c[2], 1e-6));
    return { c, lo: [c[0] * s, c[1] * s, c[2] * s] as [number, number, number] };
  };
  const a = split(rgb);
  const k = Math.min(1, Math.max(0, amount));
  const da = linearToDisplay(a.lo, 1);
  const db = linearToDisplay(split(fog).lo, 1);
  const m = displayToLinearCpu([da[0] + (db[0] - da[0]) * k, da[1] + (db[1] - da[1]) * k, da[2] + (db[2] - da[2]) * k]);
  return [m[0] + (a.c[0] - a.lo[0]) * (1 - k), m[1] + (a.c[1] - a.lo[1]) * (1 - k), m[2] + (a.c[2] - a.lo[2]) * (1 - k)];
}

/**
 * The linear color that tone-maps to display color `d`: `linearToDisplay` (ACES filmic and the sRGB encoding)
 * inverted exactly (nodes/shared.ts, which also has it for shaders). Fully hazed pixels then match today's
 * exactly; part-hazed ones blend along `hazeMix`'s curve.
 */
export function displayToLinear(d: readonly [number, number, number], exposure = 1): [number, number, number] {
  const l = displayToLinearCpu(d);
  return [l[0] / exposure, l[1] / exposure, l[2] / exposure];
}

/** three.js ACESFilmicToneMapping + sRGB encode (CPU), exposure as renderer. */
export function linearToDisplay(rgb: [number, number, number], exposure: number): [number, number, number] {
  let r = (rgb[0] * exposure) / 0.6;
  let g = (rgb[1] * exposure) / 0.6;
  let b = (rgb[2] * exposure) / 0.6;
  // ACESInputMat (column-major in GLSL; applied as rows here)
  const ir = 0.59719 * r + 0.35458 * g + 0.04823 * b;
  const ig = 0.076 * r + 0.90834 * g + 0.01566 * b;
  const ib = 0.0284 * r + 0.13383 * g + 0.83777 * b;
  const fit = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
  const fr = fit(ir),
    fg = fit(ig),
    fb = fit(ib);
  r = 1.60475 * fr - 0.53108 * fg - 0.07367 * fb;
  g = -0.10208 * fr + 1.10813 * fg - 0.00605 * fb;
  b = -0.00327 * fr - 0.07276 * fg + 1.07602 * fb;
  const enc = (v: number) => {
    v = Math.min(1, Math.max(0, v));
    return v < 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  };
  return [enc(r), enc(g), enc(b)];
}
