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
  clusteredTreeCrowns: boolean;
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
    clusteredTreeCrowns: false,
    cloudPuffBudget: 1800,
    buildingDistance: 9_000,
    farPlane: 90_000,
    maxParticles: 2500,
    fireLights: 0,
    antialias: false,
    postFx: false,
    bloom: false,
    farShadow: null,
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
    clusteredTreeCrowns: false,
    cloudPuffBudget: 3000,
    buildingDistance: 14_000,
    farPlane: 110_000,
    maxParticles: 4000,
    fireLights: 2,
    antialias: true,
    postFx: true,
    bloom: false,
    farShadow: null,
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
    clusteredTreeCrowns: true,
    cloudPuffBudget: 5000,
    buildingDistance: 20_000,
    farPlane: 130_000,
    maxParticles: 6000,
    fireLights: 4,
    antialias: true,
    postFx: true,
    bloom: true,
    farShadow: { size: 4096, reach: 4000 },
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
    clusteredTreeCrowns: true,
    cloudPuffBudget: 8000,
    buildingDistance: 28_000,
    farPlane: 150_000,
    maxParticles: 9000,
    fireLights: 4,
    antialias: true,
    postFx: true,
    bloom: true,
    farShadow: { size: 4096, reach: 5000 },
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
