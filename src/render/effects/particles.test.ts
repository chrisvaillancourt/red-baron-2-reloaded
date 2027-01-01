/**
 * ParticlePool kill (swap-remove) and back-to-front sorting, read through the
 * GPU attributes. Stays below capacity: above it, spawn picks a random slot.
 */
import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { FLAME_SHAPE, ParticlePool } from './particles';

const SHORT = 0.05;

/** Ten particles along +x; odd ones die after one 0.1 s update. Each row's
 * size, colour and stretch encode its x so a torn row is detectable. */
function spawnRow(p: ParticlePool): void {
  for (let i = 0; i < 10; i++) {
    const x = i * 10;
    p.spawn({ x, y: 0, z: 0, life: i % 2 ? SHORT : 10, size0: x + 1, size1: x + 1, color: [x / 100, 0.5, 0.5], stretch: x });
  }
}

function rows(p: ParticlePool): { x: number; size: number; r: number; stretch: number }[] {
  const g = p.mesh.geometry;
  const P = g.getAttribute('iPos').array as Float32Array;
  const C = g.getAttribute('iCol').array as Float32Array;
  const M = g.getAttribute('iMisc').array as Float32Array;
  return Array.from({ length: p.count }, (_, o) => ({ x: P[o * 4], size: P[o * 4 + 3], r: C[o * 4], stretch: M[o * 4 + 2] }));
}

describe('ParticlePool', () => {
  it('clear drops every particle, and spawning starts again from none (a replay jumping back)', () => {
    const p = new ParticlePool(100, false);
    spawnRow(p);
    p.clear();
    expect(p.count).toBe(0);
    expect((p.mesh.geometry as unknown as { instanceCount: number }).instanceCount).toBe(0);
    spawnRow(p);
    expect(p.count).toBe(10);
  });

  it('removes dead particles without tearing attribute rows', () => {
    const p = new ParticlePool(100, false);
    spawnRow(p);
    const cam = new PerspectiveCamera();
    p.update(0.1, new Vector3(), cam, false);
    expect(p.count).toBe(5);
    const r = rows(p);
    expect(r.map((o) => o.x).sort((a, b) => a - b)).toEqual([0, 20, 40, 60, 80]);
    for (const o of r) {
      expect(o.size).toBeCloseTo(o.x + 1, 4);
      expect(o.r).toBeCloseTo(o.x / 100, 5);
      expect(o.stretch).toBe(o.x);
    }
    expect((p.mesh.geometry as unknown as { instanceCount: number }).instanceCount).toBe(5);
  });

  it("orders survivors back to front along the camera's view when sorting", () => {
    const p = new ParticlePool(100, false);
    spawnRow(p);
    const cam = new PerspectiveCamera();
    cam.position.set(-100, 0, 0);
    cam.lookAt(0, 0, 0);
    p.update(0.1, new Vector3(), cam, true);
    const d = rows(p).map((o) => Math.abs(o.x - cam.position.x));
    expect(d.length).toBe(5);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeLessThanOrEqual(d[i - 1]);
  });

  it('stays back to front in every frame while puffs are born and die and the camera moves (no popping)', () => {
    // A burning aircraft's trail: a puff or two born each frame along a line, the oldest dying, the camera
    // flying alongside. The old rule sorted every third frame and drew the pool unsorted whenever its count had
    // changed, so flame and smoke swapped places from one frame to the next.
    const p = new ParticlePool(400, false);
    const cam = new PerspectiveCamera();
    let unsorted = 0;
    for (let f = 0; f < 60; f++) {
      const z = -f * 0.8;
      for (let k = 0; k < 1 + (f % 2); k++)
        p.spawn({ x: 0, y: 0, z: z + k * 0.4, life: 0.5 + (f % 5) * 0.1, size0: 1, size1: 2, color: [0, 0, 0] });
      cam.position.set(12, 2, z + 10 - f * 0.3);
      p.update(1 / 30, new Vector3(), cam, true);
      const P = p.mesh.geometry.getAttribute('iPos').array as Float32Array;
      // The camera looks down -z: depth is how far in front of it along z. Puffs behind it are not seen, and the
      // sort leaves their order alone.
      const d = Array.from({ length: p.count }, (_, o) => cam.position.z - P[o * 4 + 2]).filter((v) => v > 0);
      if (d.some((v, i) => i > 0 && v > d[i - 1] + 0.02)) unsorted++;
    }
    expect(unsorted).toBe(0);
  });

  it('orders by depth along the view, not distance: billboards lie parallel to the picture', () => {
    // A flame in front of a smoke puff that is nearer the eye but deeper in the picture: drawn by distance, the
    // flame went first and the smoke covered it, and moving the camera sideways swapped them.
    const p = new ParticlePool(8, false);
    p.spawn({ x: 5, y: 0, z: -10, life: 2, size0: 3, size1: 3, color: [1, 0, 0], shape: FLAME_SHAPE });
    p.spawn({ x: 3.5, y: 0, z: -10.3, life: 2, size0: 3, size1: 3, color: [0, 0, 0] });
    const cam = new PerspectiveCamera(60, 1, 0.01, 1000);
    const shapes = () => {
      p.update(0.1, new Vector3(), cam, true);
      const M = p.mesh.geometry.getAttribute('iMisc').array as Float32Array;
      return [M[1], M[5]];
    };
    expect(shapes()).toEqual([0, FLAME_SHAPE]);
    cam.position.x = 3;
    expect(shapes()).toEqual([0, FLAME_SHAPE]);
    cam.position.x = 0;
    cam.rotation.y = Math.PI; // looking the other way, the flame is the deeper one
    cam.position.z = -20;
    expect(shapes()).toEqual([FLAME_SHAPE, 0]);
  });

  it('fades a particle in over its fadeIn seconds, not a twelfth of its life', () => {
    const p = new ParticlePool(10, false);
    p.spawn({ x: 0, y: 0, z: 0, life: 12, size0: 1, size1: 1, color: [0, 0, 0], alpha0: 1, alpha1: 1, fadeIn: 0.2 });
    p.spawn({ x: 1, y: 0, z: 0, life: 12, size0: 1, size1: 1, color: [0, 0, 0], alpha0: 1, alpha1: 1 });
    const cam = new PerspectiveCamera();
    p.update(0.1, new Vector3(), cam, false);
    const C = () => p.mesh.geometry.getAttribute('iCol').array as Float32Array;
    expect(C()[3]).toBeCloseTo(0.5, 2);
    expect(C()[7]).toBeCloseTo(0.1, 2);
    p.update(0.15, new Vector3(), cam, false);
    expect(C()[3]).toBeCloseTo(1, 3);
    expect(C()[7]).toBeCloseTo(0.25, 2);
  });

  it('moves a particle born old on as far as updates over its age would have', () => {
    // A trail laid at once (EffectsSystem layTrail): each puff is where a puff born that long ago would be by now.
    const cam = new PerspectiveCamera();
    const wind = new Vector3(4, 0, -2);
    const spec = { x: 1, y: 2, z: 3, vx: 30, vy: -5, vz: -20, life: 5, size0: 1, size1: 1, color: [1, 1, 1] as [number, number, number] };
    for (const phys of [
      { drag: 2.5, lift: 2, windFollow: 0 },
      { drag: 0.6, lift: 0.7, windFollow: 1 },
      { drag: 0, lift: -9.8 },
    ]) {
      const stepped = new ParticlePool(4, false);
      const born = new ParticlePool(4, false);
      stepped.update(0, wind, cam, false);
      born.update(0, wind, cam, false);
      stepped.spawn({ ...spec, ...phys });
      for (let i = 0; i < 1200; i++) stepped.update(1.2 / 1200, wind, cam, false);
      born.spawn({ ...spec, ...phys, age: 1.2 });
      born.update(0, wind, cam, false);
      const at = (p: ParticlePool) => Array.from((p.mesh.geometry.getAttribute('iPos').array as Float32Array).slice(0, 3));
      at(born).forEach((v, c) => expect(v, JSON.stringify(phys)).toBeCloseTo(at(stepped)[c], 1));
    }
    // Older than its life, it is not born.
    const p = new ParticlePool(4, false);
    p.spawn({ ...spec, age: 6 });
    expect(p.count).toBe(0);
  });
});
