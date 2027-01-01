// What can be checked of the ported surface materials without a GPU: the settings three reads when it builds
// and draws them. The pictures are checked in a browser (docs/world.md, "QA harness").
import { MeshStandardMaterial, NormalBlending } from 'three';
import { uniform } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { addGroundBounce } from './aircraft/aircraftVisual';
import { FacadeMaterial, RoofTileMaterial } from './facades';
import { isSettled } from './nodes/settled';
import { treeMaterial } from './trees';

describe('tree material', () => {
  it('is opaque and drawn with alpha-to-coverage, never blended', () => {
    const m = treeMaterial(uniform(1));
    expect(m.alphaToCoverage).toBe(true);
    // Three blends only transparent materials (WebGPUPipelineUtils, WebGLState): a crown must not be.
    expect(m.transparent).toBe(false);
    expect(m.blending).toBe(NormalBlending);
    expect(m.depthWrite).toBe(true);
    expect(m.opacityNode).not.toBeNull();
  });

  it('is settled: tree batches never move, so three need not refresh them fully in every drawing', () => {
    expect(isSettled(treeMaterial(uniform(1)))).toBe(true);
  });
});

describe('facade materials', () => {
  it('keep their pattern when cloned', () => {
    for (const m of [new FacadeMaterial({ roughness: 0.92 }), new RoofTileMaterial({ roughness: 0.8 })]) {
      const c = m.clone();
      expect(c).toBeInstanceOf(m.constructor);
      expect(c.name).toBe(m.name);
      expect(c.roughness).toBe(m.roughness);
    }
  });
});

describe('ground bounce', () => {
  it('rides on a plain material as a node three copies when it converts it', () => {
    const m = new MeshStandardMaterial();
    addGroundBounce(m);
    // NodeLibrary.fromMaterial copies every enumerable key onto the node material it builds.
    const copied: Record<string, unknown> = {};
    for (const k in m) copied[k] = (m as unknown as Record<string, unknown>)[k];
    expect((copied.lightMapNode as { isNode?: boolean } | undefined)?.isNode).toBe(true);
  });
});
