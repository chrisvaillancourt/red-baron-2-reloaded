/** The aerodromes' windsocks turn with the wind inside a still group (stillGroup.ts), which places nothing by itself. */
import { Mesh, Scene, Vector3, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { AerodromeLayer, bessonneauGeometry } from './aerodromes';

const weather = (wind: [number, number, number]): Weather => ({
  cloudCover: 0,
  cloudBaseM: 1800,
  cloudTopM: 2600,
  wind,
  visibilityM: 30000,
  turbulence: 0,
});

describe('bessonneauGeometry', () => {
  it('faces outward everywhere, or the canvas shades itself', () => {
    const g = bessonneauGeometry();
    const { position, normal } = g.attributes;
    const inside = new Vector3(0, 2, 0);
    const at = new Vector3();
    const n = new Vector3();
    for (let i = 0; i < position.count; i++) {
      at.fromBufferAttribute(position, i).sub(inside);
      expect(n.fromBufferAttribute(normal, i).dot(at)).toBeGreaterThan(0);
    }
  });
});

describe('AerodromeLayer', () => {
  it('turns each windsock with the wind, where it is drawn', () => {
    const layer = new AerodromeLayer('1917-06-01');
    const scene = new Scene();
    scene.add(layer.group);
    layer.update(0, weather([6, 0, 0]));
    scene.updateMatrixWorld();
    // The socks' pivots are the only parts left free to move.
    const pivots: Object3D[] = [];
    layer.group.traverse((o) => {
      if (o !== layer.group && o.matrixAutoUpdate) pivots.push(o);
    });
    expect(pivots.length).toBeGreaterThan(3);
    const cones = pivots.map((p) => p.children.find((c): c is Mesh => (c as Mesh).isMesh)!);
    const tip = (m: Mesh) => new Vector3(3, 0, 0).applyMatrix4(m.matrixWorld);
    const before = cones.map(tip);
    layer.update(0, weather([0, 0, 6]));
    scene.updateMatrixWorld();
    const after = cones.map(tip);
    // A quarter turn of the wind swings each 3 m sock's tip about 4 m.
    for (let i = 0; i < cones.length; i++) expect(after[i].distanceTo(before[i])).toBeGreaterThan(2);
  });
});
