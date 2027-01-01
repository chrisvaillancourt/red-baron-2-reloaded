import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Scene, Vector3 } from 'three';
import { movesByItself, StillGroup } from './stillGroup';

const box = () => new Mesh(new BoxGeometry(), new MeshBasicMaterial());

describe('StillGroup', () => {
  it('works out the matrices of what it holds once, not in every frame', () => {
    const scene = new Scene();
    const still = new StillGroup();
    scene.add(still);
    const field = new Group();
    field.position.set(100, 5, -40);
    const hut = box();
    hut.position.set(3, 0, 0);
    field.add(hut);
    still.add(field);
    scene.updateMatrixWorld();
    expect(hut.getWorldPosition(new Vector3()).toArray()).toEqual([103, 5, -40]);
    // A frame walks the scene: nothing inside the still group is visited again.
    let visits = 0;
    const count = () => visits++;
    field.updateMatrixWorld = count;
    hut.updateMatrixWorld = count;
    for (let i = 0; i < 10; i++) scene.updateMatrixWorld();
    expect(visits).toBe(0);
  });

  it('refuses a move that nobody announced', () => {
    const still = new StillGroup();
    const hut = box();
    const roof = box();
    hut.add(roof);
    still.add(hut);
    expect(() => hut.position.set(1, 2, 3)).toThrow(TypeError);
    expect(() => (hut.position.x = 1)).toThrow(TypeError);
    expect(() => (roof.rotation.y = 1)).toThrow(TypeError);
    expect(() => roof.scale.setScalar(2)).toThrow(TypeError);
    expect(() => hut.lookAt(10, 0, 0)).toThrow(TypeError);
    expect(() => hut.quaternion.identity()).toThrow(TypeError);
  });

  it('keeps a part that moves by itself up to date when told', () => {
    const scene = new Scene();
    const still = new StillGroup();
    scene.add(still);
    const sock = new Group();
    sock.position.set(10, 0, 0);
    const pivot = movesByItself(new Group());
    pivot.position.y = 6;
    const cone = box();
    cone.position.z = 2;
    pivot.add(cone);
    sock.add(pivot);
    still.add(sock);
    scene.updateMatrixWorld();
    pivot.rotation.y = Math.PI / 2;
    scene.updateMatrixWorld();
    // Not announced yet: the old place.
    expect(new Vector3().setFromMatrixPosition(cone.matrixWorld).z).toBeCloseTo(2);
    still.moved(pivot);
    const p = new Vector3().setFromMatrixPosition(cone.matrixWorld);
    expect(p.x).toBeCloseTo(12);
    expect(p.y).toBeCloseTo(6);
    expect(p.z).toBeCloseTo(0);
    // The part's own children stay still.
    expect(() => cone.position.set(0, 0, 0)).toThrow(TypeError);
  });

  it('places what is added after the group is in the scene', () => {
    const scene = new Scene();
    const still = new StillGroup();
    scene.add(still);
    scene.updateMatrixWorld();
    const hut = box();
    hut.position.set(7, 0, 0);
    still.add(hut);
    expect(new Vector3().setFromMatrixPosition(hut.matrixWorld).x).toBe(7);
  });
});
