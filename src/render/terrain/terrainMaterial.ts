/**
 * Season palettes of the ground. The ground itself is drawn by terrainNodeMaterial.ts from the pattern in
 * groundPattern.ts ("openfield" strip parcels grouped into furlongs in Artois and Picardy, small hedged fields in
 * Flanders, woods, towns, water and roads from the feature mask, and the war zone: churned chalk or Flanders mud,
 * craters with bump shading, zig-zag trench lines, wire).
 */
/** How a field is drawn: drilled grain, rows of roots, mown hay, plow, stubble. */
export type CropKind = 'grain' | 'roots' | 'hay' | 'plow' | 'stubble';
export const CROP_KINDS: CropKind[] = ['grain', 'roots', 'hay', 'plow', 'stubble'];

export interface TerrainPalette {
  fields: string[]; // 6 crop colours
  pasture: string;
  forest: string;
  forestDark: string;
  hedge: string;
  townGround: string;
  mud: string;
  chalk: string;
  road: string;
  water: string;
  sand: string;
  deadWood: string;
  /** What grows in each of the six crop colours (Medium and up draw each kind its own way). */
  kinds?: CropKind[];
}

export const PALETTES: Record<'winter' | 'spring' | 'summer' | 'autumn', TerrainPalette> = {
  spring: {
    kinds: ['grain', 'grain', 'plow', 'plow', 'roots', 'hay'],
    fields: ['#6b8a40', '#78944a', '#6a5a42', '#8b7d58', '#587636', '#8f8c54'],
    pasture: '#6e8f44',
    forest: '#58793f',
    forestDark: '#46633a',
    hedge: '#34502a',
    townGround: '#77705f',
    mud: '#5c4c3b',
    chalk: '#ab9f89',
    road: '#a79d86',
    water: '#26393d',
    sand: '#c9bc9b',
    deadWood: '#5d554a',
  },
  summer: {
    kinds: ['grain', 'grain', 'roots', 'plow', 'roots', 'hay'],
    fields: ['#a8935a', '#b5a472', '#5f7639', '#786448', '#4c632d', '#98905c'],
    pasture: '#66823f',
    forest: '#51703b',
    forestDark: '#405c31',
    hedge: '#2e4526',
    townGround: '#7c7463',
    mud: '#5f4e3b',
    chalk: '#b1a58d',
    road: '#b1a78e',
    water: '#25383c',
    sand: '#cfc2a0',
    deadWood: '#62594c',
  },
  autumn: {
    kinds: ['stubble', 'plow', 'grain', 'roots', 'plow', 'stubble'],
    fields: ['#a2906a', '#6c5539', '#6f8044', '#586d33', '#86754f', '#968358'],
    pasture: '#6c7f41',
    forest: '#6f6a3c',
    forestDark: '#585634',
    hedge: '#484828',
    townGround: '#76705f',
    mud: '#584732',
    chalk: '#aa9e87',
    road: '#a79d86',
    water: '#24363a',
    sand: '#c7b998',
    deadWood: '#5a5246',
  },
  winter: {
    kinds: ['plow', 'grain', 'stubble', 'stubble', 'grain', 'plow'],
    fields: ['#5c4a35', '#667248', '#78705a', '#86826f', '#5b6d3e', '#665741'],
    pasture: '#657146',
    forest: '#686250',
    forestDark: '#524e41',
    hedge: '#44432f',
    townGround: '#726d66',
    mud: '#4e4031',
    chalk: '#a39884',
    road: '#9f9884',
    water: '#233437',
    sand: '#bfb498',
    deadWood: '#534c43',
  },
};
