import { describe, expect, it } from 'vitest';
import { DirectionalLight, Mesh, Vector3 } from 'three';
import { StillGroup } from './stillGroup';
import { goldenLight, SunShadows } from './sunShadows';

function sun(): DirectionalLight {
  const s = new DirectionalLight();
  const c = s.shadow.camera;
  c.left = c.bottom = -220;
  c.right = c.top = 220;
  s.shadow.mapSize.set(2048, 2048);
  return s;
}

describe('SunShadows', () => {
  it('draws the far map first, then only after moving far or when the still scenery changed a while ago', () => {
    const sh = new SunShadows(sun(), { size: 4096, reach: 4000 });
    sh.setSun(new Vector3(0.5, 0.5, 0.2).normalize());
    const trees = new StillGroup();
    sh.addStill(trees, 'all');
    const cam = new Vector3(0, 300, 0);
    sh.update(cam, 0);
    expect(sh.farDraws).toBe(1);
    expect(sh.farShadow!.needsUpdate).toBe(true);
    // Scenery that keeps changing is drawn every 150 frames.
    for (let i = 0; i < 149; i++) {
      trees.add(new Mesh());
      sh.update(cam.set(i * 5, 300, 0), 0);
    }
    expect(sh.farDraws).toBe(1);
    trees.add(new Mesh());
    sh.update(cam, 0);
    expect(sh.farDraws).toBe(2);
    // Then, once it is still, after 30 quiet frames.
    trees.add(new Mesh());
    for (let i = 0; i < 30; i++) sh.update(cam, 0);
    expect(sh.farDraws).toBe(2);
    sh.update(cam, 0);
    expect(sh.farDraws).toBe(3);
    for (let i = 0; i < 300; i++) sh.update(cam, 0);
    expect(sh.farDraws).toBe(3);
    sh.update(cam.set(2000, 300, 0), 0);
    expect(sh.farDraws).toBe(4);
    sh.dispose();
  });

  it('keeps the near map on whole texels under the camera', () => {
    const s = sun();
    const sh = new SunShadows(s, null);
    const dir = new Vector3(0.3, 0.8, 0.5).normalize();
    sh.setSun(dir);
    sh.update(new Vector3(10.03, 200, -7.31), 0);
    const a = s.target.position.clone();
    sh.update(new Vector3(10.05, 200, -7.3), 0);
    // It moved only along the sun, which doesn't move a texel.
    const moved = s.target.position.clone().sub(a);
    expect(moved.clone().cross(dir).length()).toBeLessThan(1e-6);
    expect(s.position.clone().sub(s.target.position).normalize().distanceTo(dir)).toBeLessThan(1e-9);
    sh.dispose();
  });
});

describe('goldenLight', () => {
  it('strengthens a low sun only, and smoothly', () => {
    expect(goldenLight(30)).toEqual({ sun: 1, sky: 1 });
    expect(goldenLight(14)).toEqual({ sun: 1, sky: 1 });
    expect(goldenLight(3)).toEqual({ sun: 3.5, sky: 0.77 });
    for (let el = 0; el < 20; el += 0.5) {
      expect(goldenLight(el + 0.5).sun).toBeLessThanOrEqual(goldenLight(el).sun);
      expect(goldenLight(el).sun - goldenLight(el + 0.5).sun).toBeLessThan(0.25);
    }
  });
});
