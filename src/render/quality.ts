import type { GraphicsQuality } from '../core/types';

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
  antialias: boolean;
  /** Display-space color grade, vignette and grain (src/render/post/postFx.ts). */
  postFx: boolean;
  /** Soft glow on bright pixels (sun, fire, flashes); needs postFx. */
  bloom: boolean;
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
    antialias: false,
    postFx: false,
    bloom: false,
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
    antialias: true,
    postFx: true,
    bloom: false,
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
    antialias: true,
    postFx: true,
    bloom: true,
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
    antialias: true,
    postFx: true,
    bloom: true,
  },
};
