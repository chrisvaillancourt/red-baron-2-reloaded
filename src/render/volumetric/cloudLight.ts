/**
 * How one sample of cloud is lit: the constants the march uses (cloudMarch.ts), the light inputs it is given, and a
 * CPU twin of its sum (`sampleRadianceCpu`), so tests can say how bright a cloud's body is beside the sky
 * (docs/world.md, "Clouds, haze and high cloud").
 */
import { Vector3 } from 'three';
import { skyRadiance, type SkyParams } from '../sky';
import { EXTINCTION_GAIN, OPAQUE_PATH_M } from './cloudShape';

/** Sunlight returned by a thick cloud, as a multiple of the phase's single scattering (about π; tuned by eye). */
export const SUN_GAIN = 4.2;
/** How far sky light reaches down into a cloud, as a share of its extinction. */
export const SKY_REACH = 0.3;
/** The light toward the sun sees this many times the view's extinction (sunDepth). */
export const LIGHT_EXTINCTION = 1.7;
/** Sky and bounce light's share: less, so a shaded side is grey-blue beside a sunlit one. */
export const AMBIENT = 0.75;
/**
 * The overcast deck's light, as a multiple of what the heaps' model gives it: without it the deck was a dark, stormy grey
 * (mean luminance 0.12 in the `overcast` compare scene against the live game's 0.26). A multiple keeps its cells' contrast.
 */
export const DECK_LIGHT = 2.2;
/**
 * The deck's light with the AI's slab at `density`: none of the extra where the deck has only begun to form (cover 0.6) and
 * the sun still shines between its cells, all of it under an overcast (cover 0.9). With all of it from the start, a few
 * cells against a dawn sun glowed white over the dark heaps behind them.
 */
export const deckLightCpu = (density: number, full = DECK_LIGHT): number => 1 + (full - 1) * Math.min(1, Math.max(0, density / 0.9));
/** How deep a crease between bulges is fully in shade (m of inward push), and how much of the sky and bounce light it keeps there. */
export const CREASE_M = 30;
export const CREASE_SHADE = 0.45;
/**
 * Sunlight that has diffused through a heap and leaves its far side (the body of a cloud against the sun): a thick
 * cloud of droplets scattering forward with g ≈ 0.85 lets through about 1 / (1 + 0.75 (1 - g) τ) of the light, leaving
 * it about evenly in all directions (radiance irradiance × T / π). `DIFFUSE_GAIN` is that 1/π, tuned by eye.
 */
export const DIFFUSE_GAIN = 0.22;
/** Share of the view that faces the sun enough to see the light through the cloud and its bright rims: (c⁺)⁴. */
export const FORWARD_POWER = 4;
/** `forward(c)` and `diffused(tauS)`, as the march has them. */
export const forwardCpu = (c: number): number => Math.pow(Math.max(c, 0), FORWARD_POWER);
export const diffusedCpu = (tauS: number): number => DIFFUSE_GAIN / (1 + (0.11 * tauS) / LIGHT_EXTINCTION);
/** The view's extinction, 1/m at density 1. */
export const SIGMA = EXTINCTION_GAIN / OPAQUE_PATH_M;

type RGB = [number, number, number];

export interface CloudLightInputs {
  skyTop: RGB;
  skyLow: RGB;
  /** The sky opposite the sun (a face turned from the sun sees it), at the same scale as skyLow. */
  skyAnti: RGB;
  ground: RGB;
}

/** The sky and ground light the march is given, from the sun, the sky and the ground's colour. */
export function cloudLightInputs(
  sunDir: Vector3,
  sunColor: readonly number[],
  sky: SkyParams,
  groundAlbedo: readonly number[],
): CloudLightInputs {
  const rgb: RGB = [0, 0, 0];
  const tmp = new Vector3();
  // Sky light: from straight up (away from the sun a little), and from low around the horizon.
  skyRadiance(tmp.set(-sunDir.x * 0.3, 1, -sunDir.z * 0.3).normalize(), sky, rgb);
  const skyTop = rgb.map((v) => v * 0.8) as RGB;
  const acc: RGB = [0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    skyRadiance(tmp.set(Math.cos(a), 0.15, Math.sin(a)).normalize(), sky, rgb);
    for (let c = 0; c < 3; c++) acc[c] += rgb[c] / 8;
  }
  const skyLow = acc.map((v) => v * 0.6) as RGB;
  skyRadiance(tmp.set(-sunDir.x, 0.3, -sunDir.z).normalize(), sky, rgb);
  const skyAnti = rgb.map((v) => v * 0.6) as RGB;
  // Ground light: sunlight and skylight off the fields. Grey: light thrown up by the fields, diffused through the
  // cloud, is too faint a green to see.
  const sunUp = Math.max(0, sunDir.y);
  const g = (groundAlbedo[0] + groundAlbedo[1] + groundAlbedo[2]) / 3;
  const ground = [0, 1, 2].map((c) => g * sunUp * 0.45 * sunColor[c] + g * (acc[0] + acc[1] + acc[2]) * 0.3) as RGB;
  return { skyTop, skyLow, skyAnti, ground };
}

/** Henyey–Greenstein phase (CPU). */
export const hgCpu = (c: number, g: number): number => (0.0795775 * (1 - g * g)) / Math.pow(1 + g * g - 2 * g * c, 1.5);

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface SampleState {
  /** Optical depth toward the sun, as sunDepth returns it (LIGHT_EXTINCTION included). */
  tauS: number;
  /** Extinction here (1/m): density × SIGMA. */
  st: number;
  /** Cloud above the sample, m of density-1 cloud. */
  above: number;
  /** Height in the heap or slab, 0 base, 1 top. */
  height: number;
  /** 1 in a heap, 0 in the overcast slab. */
  heap: number;
  /** How far the bulges push the surface here (m, negative in a crease). */
  push: number;
  /** cos of the angle between the view ray and the sun. */
  c: number;
}

/** CPU twin of the march's light for one sample: linear radiance scattered toward the eye. */
export function sampleRadianceCpu(s: SampleState, sunDir: Vector3, sun: readonly number[], li: CloudLightInputs): RGB {
  const { tauS, st, above, height, heap, push, c } = s;
  const ph0 = hgCpu(c, 0.65) * 0.65 + hgCpu(c, -0.2) * 0.35;
  const ph1 = hgCpu(c, 0.4) * 0.65 + hgCpu(c, -0.12) * 0.35;
  const ph2 = hgCpu(c, 0.2) * 0.65 + hgCpu(c, -0.06) * 0.35;
  const ms = ph0 * Math.exp(-tauS) + ph1 * 0.5 * Math.exp(-0.5 * tauS) + ph2 * 0.25 * Math.exp(-0.25 * tauS);
  const fwd = forwardCpu(c);
  const powder = ((1 - Math.exp(-160 * st)) * 0.65 + 0.35) * (1 - fwd) + fwd;
  const diffused = diffusedCpu(tauS) * fwd;
  const skyVis = Math.exp(-above * SKY_REACH * SIGMA);
  const skyMix = height * 0.6 + 0.4;
  const filtered =
    (1 / (above * 0.11 * SIGMA + 1)) *
    Math.max(sunDir.y, 0) *
    (Math.pow(Math.max(c, 0), 3) * 1.2 + 0.6) *
    (0.55 + (0.2 - 0.55) * heap) *
    (1 + (1 - Math.exp(-above * 0.5 * SIGMA) - 1) * heap);
  const open = 1 + (smooth(-CREASE_M, CREASE_M * 0.3, push) * (1 - CREASE_SHADE) + CREASE_SHADE - 1) * heap;
  // Low sky light: around the horizon, or, on a face turned from the sun toward the eye, the sky opposite the sun.
  const low = (i: number) => li.skyLow[i] + (li.skyAnti[i] - li.skyLow[i]) * fwd;
  const out: RGB = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const amb =
      ((low(i) + (li.skyTop[i] - low(i)) * skyMix) * (skyVis * 0.8 + 0.2) + li.ground[i] * ((1 - height) * 0.7 + 0.3) + sun[i] * filtered) *
      open;
    out[i] = sun[i] * (ms * SUN_GAIN * powder + diffused) + amb * AMBIENT;
  }
  return out;
}

/**
 * Inside a cloud the light comes from all sides: sunlight and skylight diffused down through the cloud above, about
 * 1 / (1 + 0.75 (1 - g) τ) of it (g ≈ 0.85), over a floor of light scattered back up from the cloud and the land below.
 * The samples near a camera that is in cloud take at least this (cloudMarch.ts); seen from outside, the surface's own
 * light is unchanged. `INSIDE_SUN` is the share of the sun's light at the cloud's top, tuned against the live game's
 * white-out; the sun's share saturates above 17 degrees, as the live game's inside colour does.
 */
export const INSIDE_SUN = 0.16;
export const INSIDE_FLOOR = 0.35;
/** The factor the march and its twin share: the cloud above (m of density-1 cloud) to the share of the top's light. */
export const insideDepthCpu = (above: number): number => INSIDE_FLOOR + (1 - INSIDE_FLOOR) / (1 + 0.11 * SIGMA * above);
/** CPU twin of the march's in-cloud light: linear radiance, with `above` m of density-1 cloud over the sample. */
export function insideLightCpu(above: number, sunDir: Vector3, sun: readonly number[], skyTop: RGB): RGB {
  const k = INSIDE_SUN * Math.min(1, Math.max(sunDir.y, 0) / 0.3);
  const f = insideDepthCpu(above);
  return [0, 1, 2].map((i) => (sun[i] * k + skyTop[i]) * f) as RGB;
}

/**
 * How far a sample is lit as a heap rather than as the overcast deck: in a heap's footprint, less the deck's density
 * (`slab.z`, 0 at cover 0.6 and 1 from cover 0.93). Under an overcast the deck over a heap has already spread the sun
 * and the sky, so a heap there takes the deck's light; lit as a lone heap (dark base, no `DECK_LIGHT`) the heaps, over
 * half the map at cover 0.9, made the underside of the overcast dark and stormy. Below cover 0.6 nothing changes.
 */
export const heapLightShareCpu = (inHeap: boolean, slabDensity: number): number => (inHeap ? 1 - Math.min(1, Math.max(0, slabDensity)) : 0);

/**
 * How far the camera is in cloud, 0 in clear air to 1 inside, from the AI's density where it stands, which rises over
 * about 30 m at a cloud's edge (a narrower ramp made the step through the base of the overcast a jump) (the march's
 * `inCloud`, set each frame): the samples near a camera in cloud take the light inside a cloud by this. From the AI's
 * density rather than the march's own, which cost a density read a pixel (0.1 ms in the overcast on High).
 */
export function insideWeightCpu(density: number): number {
  const t = Math.min(1, Math.max(0, density));
  return t * t * (3 - 2 * t);
}
