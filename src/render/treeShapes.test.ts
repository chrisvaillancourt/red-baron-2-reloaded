import { describe, expect, it } from 'vitest';
import { InstancedMesh, type Material } from 'three';
import { HedgeLayer } from './hedgerows';
import { QUALITY } from './quality';
import { TownLayer } from './towns';
import { TreeLayer } from './trees';
import { orchardTreeGeometry, pollardGeometry } from './treeShapes';

const isTreeMaterial = (m: Material) => m.customProgramCacheKey() === 'rb2-trees-v1';

describe('tree shapes', () => {
  it('give every crown the attribute the winter look needs, and trunks none', () => {
    for (const g of [orchardTreeGeometry(), pollardGeometry()]) {
      const crown = g.getAttribute('crown');
      expect(crown.count).toBe(g.getAttribute('position').count);
      const values = new Set(Array.from(crown.array as Float32Array));
      expect([...values].sort()).toEqual([0, 1]);
    }
  });

  it('are drawn in the tree material by every layer with trees: woods, hedgerows and gardens', () => {
    const date = '1917-12-20';
    for (const layer of [new TreeLayer(date, QUALITY.high), new HedgeLayer(date, QUALITY.high), new TownLayer(date, QUALITY.high)])
      expect(layer.litMaterials().some(isTreeMaterial), layer.constructor.name).toBe(true);
    // The hedgerows' tree batches, warmed up before any cell comes, use it.
    const hedges = new HedgeLayer(date, QUALITY.high);
    const treeMeshes: InstancedMesh[] = [];
    hedges.group.traverse((o) => {
      if (o instanceof InstancedMesh && isTreeMaterial(o.material as Material)) treeMeshes.push(o);
    });
    expect(treeMeshes.length).toBeGreaterThanOrEqual(2);
    for (const m of treeMeshes) expect(m.geometry.getAttribute('crown')).toBeDefined();
  });
});
