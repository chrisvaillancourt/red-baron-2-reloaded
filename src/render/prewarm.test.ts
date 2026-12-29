import { BoxGeometry, BufferGeometry, Group, InstancedBufferGeometry, InstancedMesh, Mesh, MeshBasicMaterial, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { drawEverythingOnce } from './prewarm';

function scene() {
  const s = new Scene();
  const mat = new MeshBasicMaterial();
  const hiddenGroup = new Group();
  hiddenGroup.visible = false;
  const inHidden = new Mesh(new BoxGeometry(), mat);
  hiddenGroup.add(inHidden);
  const shown = new Mesh(new BoxGeometry(), mat);
  const instanced = new InstancedMesh(new BoxGeometry(), mat, 4);
  instanced.count = 0;
  const particles = new Mesh(new InstancedBufferGeometry(), mat);
  (particles.geometry as InstancedBufferGeometry).instanceCount = 0;
  const decal = new Mesh(new BufferGeometry(), mat);
  decal.geometry.setDrawRange(0, 0);
  const terrain = new Group();
  const chunk = new Mesh(new BoxGeometry(), mat);
  chunk.visible = false;
  terrain.add(chunk);
  s.add(hiddenGroup, shown, instanced, particles, decal, terrain);
  const state = () => ({
    visible: [hiddenGroup.visible, shown.visible],
    chunk: chunk.visible,
    culled: [inHidden.frustumCulled, shown.frustumCulled],
    counts: [instanced.count, (particles.geometry as InstancedBufferGeometry).instanceCount, decal.geometry.drawRange.count],
  });
  return { s, terrain, state };
}

describe('drawEverythingOnce', () => {
  it('draws hidden, culled and empty objects, then restores them', () => {
    const { s, terrain, state } = scene();
    const before = state();
    let during = before;
    drawEverythingOnce(s, terrain, () => (during = state()));
    expect(during).toEqual({ visible: [true, true], chunk: false, culled: [false, false], counts: [1, 1, 3] });
    expect(state()).toEqual(before);
  });

  it('restores the scene when drawing throws', () => {
    const { s, terrain, state } = scene();
    const before = state();
    expect(() => drawEverythingOnce(s, terrain, () => { throw new Error('context lost'); })).toThrow('context lost');
    expect(state()).toEqual(before);
  });
});
