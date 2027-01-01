import {
  BoxGeometry,
  BufferGeometry,
  Group,
  InstancedBufferGeometry,
  InstancedMesh,
  LOD,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import { drawEverythingOnce, warmsWithStandIns } from './prewarm';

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
  particles.geometry.instanceCount = 0;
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
    counts: [instanced.count, particles.geometry.instanceCount, decal.geometry.drawRange.count],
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

  it('draws what is shown all around, terrain and scenery too, not only what the camera faces', () => {
    const s = new Scene();
    const mat = new MeshBasicMaterial();
    const mesh = (visible: boolean) => Object.assign(new Mesh(new BoxGeometry(), mat), { visible });
    const terrain = new Group();
    const layer = new Group();
    const tile = new Group();
    const hiddenTile = Object.assign(new Group(), { visible: false });
    const [chunk, cached, house, garden, far] = [mesh(true), mesh(false), mesh(true), mesh(false), mesh(true)];
    terrain.add(chunk, cached);
    tile.add(house, garden);
    hiddenTile.add(far);
    layer.add(tile, hiddenTile);
    warmsWithStandIns(layer, []);
    s.add(terrain, layer);
    const culled = () => [chunk, cached, house, garden, far].map((m) => m.frustumCulled);
    const visible = () => [chunk, cached, house, garden, hiddenTile].map((m) => m.visible);
    const shownBefore = visible();
    let during: boolean[] = [];
    drawEverythingOnce(s, terrain, () => {
      during = culled();
      expect(visible()).toEqual(shownBefore);
    });
    // Shown ones are drawn wherever they are; hidden ones are left alone.
    expect(during).toEqual([false, true, false, true, true]);
    expect(culled()).toEqual([true, true, true, true, true]);
  });

  it('restores the scene when drawing throws', () => {
    const { s, terrain, state } = scene();
    const before = state();
    expect(() =>
      drawEverythingOnce(s, terrain, () => {
        throw new Error('context lost');
      }),
    ).toThrow('context lost');
    expect(state()).toEqual(before);
  });
});

describe('drawEverythingOnce with objects that choose a version by the camera', () => {
  /** What three does while it collects what to draw: an `isLOD` object with `autoUpdate` chooses first. */
  function collect(o: Object3D, camera: PerspectiveCamera, drawn: Object3D[]): void {
    if (!o.visible) return;
    const lod = o as LOD;
    if (lod.isLOD && lod.autoUpdate) lod.update(camera);
    if ((o as Mesh).isMesh) drawn.push(o);
    for (const c of o.children) collect(c, camera, drawn);
  }

  it('draws every version, and leaves each as it was', () => {
    const s = new Scene();
    const near = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    const far = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
    const lod = new LOD();
    lod.addLevel(near, 0);
    lod.addLevel(far, 500);
    s.add(lod);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 1000);
    s.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    collect(s, camera, []);
    const before = [near.visible, far.visible, lod.autoUpdate];
    expect(before).toEqual([false, true, true]);

    let drawn: Object3D[] = [];
    drawEverythingOnce(s, new Group(), () => collect(s, camera, (drawn = [])));
    expect(drawn).toEqual([near, far]);
    expect([near.visible, far.visible, lod.autoUpdate]).toEqual(before);
  });
});

describe('drawEverythingOnce with groups whose stand-ins are enough', () => {
  it('draws the stand-ins and leaves the rest of the group as it is', () => {
    const s = new Scene();
    const mat = new MeshBasicMaterial();
    const group = new Group();
    const standIn = new InstancedMesh(new BoxGeometry(), mat, 1);
    standIn.count = 0;
    standIn.visible = false;
    const hidden = new Mesh(new BoxGeometry(), mat);
    hidden.visible = false;
    const shown = new Mesh(new BoxGeometry(), mat);
    group.add(standIn, hidden, shown);
    s.add(group);
    warmsWithStandIns(group, [standIn]);
    let during: unknown[] = [];
    drawEverythingOnce(s, new Group(), () => (during = [standIn.visible, standIn.count, hidden.visible, shown.visible]));
    expect(during).toEqual([true, 1, false, true]);
    expect([standIn.visible, standIn.count, hidden.visible]).toEqual([false, 0, false]);
  });
});
