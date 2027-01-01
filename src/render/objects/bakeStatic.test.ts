import {
  Box3,
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  Texture,
  Vector3,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import type { GroundTargetType } from '../../core/types';
import { bakeStatic } from './bakeStatic';
import { createGroundTargetVisual, setGroundTargetDestroyed } from './groundTargets';

const red = new MeshBasicMaterial();
const blue = new MeshBasicMaterial();

const meshes = (o: Object3D): Mesh[] => {
  const out: Mesh[] = [];
  o.traverse((c) => {
    if (c instanceof Mesh) out.push(c);
  });
  return out;
};
const drawn = (list: readonly Mesh[]): number =>
  list.reduce((n, m) => n + (m.geometry.index?.count ?? m.geometry.attributes.position.count), 0);

describe('bakeStatic', () => {
  it('draws the same shape with one mesh per material', () => {
    const root = new Group();
    const arm = new Group();
    arm.position.set(3, 1, 0);
    arm.rotation.y = 0.7;
    const box = new Mesh(new BoxGeometry(1, 2, 3), red);
    box.rotation.x = 0.4;
    const ball = new Mesh(new SphereGeometry(1, 8, 6), red);
    ball.scale.set(1, 1, 0.4);
    ball.position.y = 4;
    arm.add(box, ball);
    root.add(arm, new Mesh(new BoxGeometry(), blue));
    const before = new Box3().setFromObject(root, true);
    const out = bakeStatic(root);
    expect(out.map((m) => m.material)).toEqual([red, blue]);
    expect(drawn(out)).toBe(drawn(meshes(root)));
    const after = new Box3().setFromObject(new Group().add(...out), true);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-5);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-5);
    // Squashing the ball must leave its normals unit length.
    const normals = out[0].geometry.attributes.normal;
    for (let i = 0; i < normals.count; i++) expect(new Vector3().fromBufferAttribute(normals, i).length()).toBeCloseTo(1, 4);
  });

  it("works in the root's own frame, wherever the root stands", () => {
    const root = new Group();
    root.position.set(1000, 50, -20);
    root.rotation.y = 1;
    root.add(new Mesh(new BoxGeometry(2, 2, 2), red));
    const box = new Box3().setFromObject(bakeStatic(root)[0], true);
    expect(box.max.x).toBeCloseTo(1, 4);
    expect(box.min.z).toBeCloseTo(-1, 4);
  });

  it('refuses to lose the texture coordinates of a textured part', () => {
    const brick = new MeshBasicMaterial({ map: new Texture() });
    const bare = new BoxGeometry(1, 1, 1);
    bare.deleteAttribute('uv');
    const root = new Group().add(new Mesh(new BoxGeometry(1, 1, 1), brick));
    expect(bakeStatic(root)[0].geometry.attributes.uv).toBeDefined();
    root.add(new Mesh(bare, brick));
    expect(() => bakeStatic(root)).toThrow('uv');
  });

  it('keeps apart meshes of one material that throw or take shadows differently', () => {
    const root = new Group();
    const a = new Mesh(new BoxGeometry(), red);
    const b = new Mesh(new BoxGeometry(), red);
    b.castShadow = true;
    root.add(a, b, a.clone());
    expect(bakeStatic(root).map((m) => m.castShadow)).toEqual([false, true]);
  });

  it('merges parts with and without an index or texture coordinates', () => {
    const plain = new BufferGeometry();
    plain.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    plain.computeVertexNormals();
    const root = new Group().add(new Mesh(plain, red), new Mesh(new BoxGeometry(), red));
    const out = bakeStatic(root);
    expect(drawn(out)).toBe(3 + 36);
    expect(Object.keys(out[0].geometry.attributes).sort()).toEqual(['normal', 'position']);
    expect(plain.index).toBeNull();
  });
});

describe('ground targets', () => {
  const types: GroundTargetType[] = ['aa-gun', 'truck', 'artillery', 'hangar', 'tent-hangar', 'supply-dump', 'trench-mg', 'train'];

  it('draw each material once', () => {
    for (const type of types) {
      const parts = meshes(createGroundTargetVisual(type, 'central'));
      expect(new Set(parts.map((m) => `${(m.material as MeshBasicMaterial).uuid} ${m.receiveShadow}`)).size, type).toBe(parts.length);
      expect(parts.length, type).toBeLessThanOrEqual(7);
    }
  });

  it('share their geometry, but not their fate', () => {
    const [hit, spared] = [createGroundTargetVisual('truck', 'allied'), createGroundTargetVisual('truck', 'allied')];
    expect(meshes(hit)[0].geometry).toBe(meshes(spared)[0].geometry);
    const paint = meshes(spared).map((m) => m.material);
    setGroundTargetDestroyed(hit);
    expect(new Set(meshes(hit).map((m) => m.material)).size).toBe(1);
    expect(meshes(spared).map((m) => m.material)).toEqual(paint);
    expect(meshes(createGroundTargetVisual('truck', 'allied')).map((m) => m.material)).toEqual(paint);
    expect(spared.scale.y).toBe(1);
  });
});
