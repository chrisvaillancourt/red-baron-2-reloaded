import type { GraphicsQuality } from '../core/types';
import { levelsFor } from './terrain/paintedGroundPlan';

export interface QualityPreset {
  pixelRatioCap: number;
  terrainMaxLevel: number;
  terrainSplit: number;
  terrainCache: number;
  maskResolution: number;
  shadows: boolean;
  shadowMapSize: number;
  treeRadius: number;
  treeDensity: number;
  /** Hedgerows along the field edges are drawn this far, m; 0 for none (hedgerows.ts). */
  hedgeRadius: number;
  /** A town tile's lanes, garden plots, garden hedges and fruit trees are drawn while the camera is this near its edge, m (towns.ts). */
  townDetailDistance: number;
  /** Trees with leafy crowns of leaf cards (treeShapes.ts `leafyTreeGeometry`); without, the simpler solid crowns. */
  leafyTrees: boolean;
  cloudRadius: number;
  cloudPuffBudget: number;
  buildingDistance: number;
  farPlane: number;
  maxParticles: number;
  /** Point lights kept for fire, present from the start (effects/fireLights.ts); 0 = none and the simple smoke shader. */
  fireLights: number;
  antialias: boolean;
  /** Display-space color grade, vignette and grain (src/render/post/postFx.ts). */
  postFx: boolean;
  /** Soft glow on bright pixels (sun, fire, flashes); needs postFx. */
  bloom: boolean;
  /** The far shadow map of still scenery (sunShadows.ts): texels a side and metres of ground each way, or null for none. */
  farShadow: { size: number; reach: number } | null;
  /**
   * Ray-marched clouds (src/render/volumetric/): the march's resolution as a share of the canvas's, its most samples
   * per ray, and how far the fine detail reaches (m). Null: the billboard clouds. High and Ultra on a computer only
   * (`presetFor`).
   */
  volumetricClouds: { scale: number; steps: number; detailM: number } | null;
  /** Texels a side of each level of the painted ground (terrain/paintedGround.ts); phones use 1024 whatever the preset. */
  paintedSize: number;
  /** Crops drawn each its own way, snow, frost and wet ground (visuals plan step 6); Low keeps the plainer ground. */
  richGround: boolean;
}

export const QUALITY: Record<GraphicsQuality, QualityPreset> = {
  low: {
    pixelRatioCap: 1,
    terrainMaxLevel: 8,
    terrainSplit: 1.1,
    terrainCache: 350,
    maskResolution: 100,
    shadows: false,
    shadowMapSize: 1024,
    treeRadius: 1800,
    treeDensity: 0.45,
    hedgeRadius: 0,
    townDetailDistance: 1500,
    cloudRadius: 22_000,
    leafyTrees: false,
    cloudPuffBudget: 1800,
    buildingDistance: 9_000,
    farPlane: 90_000,
    maxParticles: 2500,
    fireLights: 0,
    antialias: false,
    postFx: false,
    bloom: false,
    farShadow: null,
    volumetricClouds: null,
    paintedSize: 1024,
    richGround: false,
  },
  medium: {
    pixelRatioCap: 1.25,
    terrainMaxLevel: 9,
    terrainSplit: 1.25,
    terrainCache: 500,
    maskResolution: 70,
    shadows: true,
    shadowMapSize: 1024,
    treeRadius: 2600,
    treeDensity: 0.7,
    hedgeRadius: 900,
    townDetailDistance: 2200,
    cloudRadius: 30_000,
    leafyTrees: false,
    cloudPuffBudget: 3000,
    buildingDistance: 14_000,
    farPlane: 110_000,
    maxParticles: 4000,
    fireLights: 2,
    antialias: true,
    postFx: true,
    bloom: false,
    farShadow: null,
    volumetricClouds: null,
    paintedSize: 1536,
    richGround: true,
  },
  high: {
    pixelRatioCap: 1.5,
    terrainMaxLevel: 9,
    terrainSplit: 1.45,
    terrainCache: 700,
    maskResolution: 50,
    shadows: true,
    shadowMapSize: 2048,
    treeRadius: 3600,
    treeDensity: 1,
    hedgeRadius: 1400,
    townDetailDistance: 3000,
    cloudRadius: 38_000,
    leafyTrees: true,
    cloudPuffBudget: 5000,
    buildingDistance: 20_000,
    farPlane: 130_000,
    maxParticles: 6000,
    fireLights: 4,
    antialias: true,
    postFx: true,
    bloom: true,
    farShadow: { size: 4096, reach: 4000 },
    volumetricClouds: { scale: 0.35, steps: 72, detailM: 8000 },
    paintedSize: 1536,
    richGround: true,
  },
  ultra: {
    pixelRatioCap: 2,
    terrainMaxLevel: 10,
    terrainSplit: 1.7,
    terrainCache: 1000,
    maskResolution: 40,
    shadows: true,
    shadowMapSize: 4096,
    treeRadius: 5000,
    treeDensity: 1.25,
    hedgeRadius: 2000,
    townDetailDistance: 3000,
    cloudRadius: 45_000,
    leafyTrees: true,
    cloudPuffBudget: 8000,
    buildingDistance: 28_000,
    farPlane: 150_000,
    maxParticles: 9000,
    fireLights: 4,
    antialias: true,
    postFx: true,
    bloom: true,
    farShadow: { size: 4096, reach: 5000 },
    volumetricClouds: { scale: 0.4, steps: 72, detailM: 12000 },
    paintedSize: 2048,
    richGround: true,
  },
};

/** Metres around the camera the painted ground covers at least; beyond, in the haze, its edge goes on. */
export const PAINTED_REACH_M = 60_000;

/** What the URL asks the ground to be: `?ground=computed` computes the pattern for every pixel, as before step 3. */
export function requestedGround(search: string = globalThis.location?.search ?? ''): 'computed' | 'painted' {
  return new URLSearchParams(search).get('ground') === 'computed' ? 'computed' : 'painted';
}

/** A phone or tablet: a touch screen as its main pointer. */
export function isPhone(): boolean {
  return (globalThis.navigator?.maxTouchPoints ?? 0) > 0 && !!globalThis.matchMedia?.('(pointer: coarse)').matches;
}

/**
 * What the URL asks of the trees: `?trees=leafy` draws the leafy crowns whatever the device and preset (to measure
 * them on a phone), `?trees=round` the round ones; null leaves it to `presetFor`.
 */
export function requestedTrees(search: string = globalThis.location?.search ?? ''): 'leafy' | 'round' | null {
  const v = new URLSearchParams(search).get('trees');
  return v === 'leafy' || v === 'round' ? v : null;
}

/**
 * What the URL asks of the clouds: `?clouds=volumetric` draws the ray-marched clouds whatever the device and preset (to
 * measure them on a phone), `?clouds=billboard` the billboards; null leaves it to `presetFor`.
 */
export function requestedClouds(search: string = globalThis.location?.search ?? ''): 'volumetric' | 'billboard' | null {
  const v = new URLSearchParams(search).get('clouds');
  return v === 'volumetric' || v === 'billboard' ? v : null;
}

/** The march a preset without its own gets when the URL asks for the volumetric clouds: the cheapest that was measured. */
export const FORCED_VOLUMETRIC = { scale: 0.4, steps: 72, detailM: 5000 } as const;

/**
 * A preset as this device draws it. Phones keep the round crowns: a phone pays for every line of a shader, run or
 * not, and for the leaf cards' cutout and alpha-to-coverage (D-145), and the leafy trees have not been measured on
 * one yet (D-151). Phones keep the billboard clouds too, for the same reason: the march is one long shader (D-155).
 * The URL's `?trees=` and `?clouds=` win.
 */
export function presetFor(q: QualityPreset, phone: boolean = isPhone(), search: string = globalThis.location?.search ?? ''): QualityPreset {
  const asked = requestedTrees(search);
  const leafyTrees = asked ? asked === 'leafy' : q.leafyTrees && !phone;
  const clouds = requestedClouds(search);
  const volumetricClouds =
    clouds === 'billboard' ? null : clouds === 'volumetric' ? (q.volumetricClouds ?? FORCED_VOLUMETRIC) : phone ? null : q.volumetricClouds;
  return leafyTrees === q.leafyTrees && volumetricClouds === q.volumetricClouds ? q : { ...q, leafyTrees, volumetricClouds };
}

/** The painted ground's levels for a preset, or null for the computed ground. */
export function paintedGroundFor(
  q: QualityPreset,
  ground: 'computed' | 'painted',
  phone: boolean,
): { size: number; levels: number } | null {
  if (ground === 'computed') return null;
  const size = phone ? Math.min(1024, q.paintedSize) : q.paintedSize;
  return { size, levels: levelsFor(PAINTED_REACH_M, 0.25, size, Math.max(2, Math.round(size / 128))) };
}
