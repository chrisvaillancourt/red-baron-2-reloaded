import { describe, expect, it } from 'vitest';
import { OrthographicCamera, Vector3 } from 'three';
import { sunDirectionFor } from '../world/sun';
import { terrainHeightAt } from '../world/terrain';
import {
  LIGHT_BACK,
  farBox,
  farDrawn,
  farNeedsRedraw,
  farTick,
  keptShadowFar,
  lightAxes,
  nearShadowFar,
  newFarPlan,
  snapToTexels,
} from './farShadowPlan';

const dawnSun = new Vector3(0.9, 0.09, 0.42).normalize();

describe('lightAxes', () => {
  it('match the axes three gives a shadow camera looking down the sun', () => {
    const axes = lightAxes(dawnSun);
    const cam = new OrthographicCamera();
    cam.position.copy(dawnSun).multiplyScalar(100);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const x = new Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const y = new Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    expect(x.distanceTo(axes.right)).toBeLessThan(1e-6);
    expect(y.distanceTo(axes.upL)).toBeLessThan(1e-6);
  });

  it('still give two axes with the sun straight overhead', () => {
    const a = lightAxes(new Vector3(0, 1, 0));
    expect(a.right.length()).toBeCloseTo(1);
    expect(Math.abs(a.right.dot(a.upL))).toBeLessThan(1e-9);
  });
});

describe('snapToTexels', () => {
  it('moves a point by less than a texel, onto whole texels, keeping its depth along the sun', () => {
    const axes = lightAxes(dawnSun);
    const p = new Vector3(1234.567, 88.1, -987.65);
    const q = snapToTexels(p, axes, 1.5, 0.4);
    expect(Math.abs(q.dot(axes.right) - p.dot(axes.right))).toBeLessThanOrEqual(0.75 + 1e-9);
    expect(Math.abs(q.dot(axes.upL) - p.dot(axes.upL))).toBeLessThanOrEqual(0.2 + 1e-9);
    expect(q.dot(axes.sun)).toBeCloseTo(p.dot(axes.sun), 6);
    const tx = q.dot(axes.right) / 1.5;
    expect(Math.abs(tx - Math.round(tx))).toBeLessThan(1e-6);
  });

  it('puts two nearby points on the same grid, so a redraw lands where the last one did', () => {
    const axes = lightAxes(dawnSun);
    const a = snapToTexels(new Vector3(100, 0, 100), axes, 2, 2);
    const b = snapToTexels(new Vector3(871.3, 0, -412.9), axes, 2, 2);
    const shift = b.dot(axes.right) - a.dot(axes.right);
    expect(Math.abs(shift / 2 - Math.round(shift / 2))).toBeLessThan(1e-6);
  });
});

describe('farBox', () => {
  it('is square on the ground: its height shrinks with a low sun, its width does not', () => {
    const noon = farBox(4000, 4096, Math.sin((60 * Math.PI) / 180));
    const dawn = farBox(4000, 4096, Math.sin((6 * Math.PI) / 180));
    expect(noon.halfX).toBe(4000);
    expect(dawn.halfX).toBe(4000);
    expect(dawn.halfY).toBeLessThan(noon.halfY / 4);
    // The ground it covers along the sun's bearing is at least the reach.
    const s = Math.sin((6 * Math.PI) / 180);
    expect(dawn.halfY / s).toBeGreaterThanOrEqual(4000);
    expect(dawn.texelY).toBeLessThan(dawn.texelX);
  });
});

describe('farNeedsRedraw', () => {
  const lim = { recentre: 1200, quietFrames: 30, maxFrames: 150 };

  it('draws at first, then only once the camera has left the middle', () => {
    const s = newFarPlan();
    expect(farNeedsRedraw(s, 0, 0, lim)).toBe(true);
    farDrawn(s, 0, 0);
    expect(farNeedsRedraw(s, 800, 800, lim)).toBe(false);
    expect(farNeedsRedraw(s, 1000, 800, lim)).toBe(true);
  });

  it('draws changed scenery once it has been still a while, or after a longer wait while it keeps changing', () => {
    const s = newFarPlan();
    farDrawn(s, 0, 0);
    for (let i = 0; i < 10; i++) farTick(s, i === 0);
    expect(farNeedsRedraw(s, 0, 0, lim)).toBe(false);
    for (let i = 0; i < 21; i++) farTick(s, false);
    expect(farNeedsRedraw(s, 0, 0, lim)).toBe(true);
    farDrawn(s, 0, 0);
    expect(s.stale).toBe(false);
    for (let i = 0; i < 149; i++) farTick(s, true);
    expect(farNeedsRedraw(s, 0, 0, lim)).toBe(false);
    farTick(s, true);
    expect(farNeedsRedraw(s, 0, 0, lim)).toBe(true);
  });
});

describe('nearShadowFar', () => {
  /** How far along the sun's ray from `from` the real ground is. */
  const groundAlongRay = (from: Vector3, sun: Vector3) => {
    let lo = 0;
    let hi = 400_000;
    for (let i = 0; i < 60; i++) {
      const m = (lo + hi) / 2;
      const p = from.clone().addScaledVector(sun, -m);
      if (p.y > Math.max(0, terrainHeightAt(p.x, p.z))) lo = m;
      else hi = m;
    }
    return hi;
  };

  it('reaches the ground along the sun’s ray from the camera, at dawn and dusk, up to the highest ceiling', () => {
    // A shadow camera `LIGHT_BACK` up the ray; with a reversed depth buffer, ground beyond its far plane reads as
    // shadowed. At 1,000 m above (0, 0) on 1 July at dawn the ground is 15.8 km down the ray; the far plane reached
    // 12.1 km of it.
    for (const date of ['1917-07-01', '1917-12-21', '1918-03-21'])
      for (const tod of ['dawn', 'dusk'] as const)
        for (const agl of [50, 1000, 7000]) {
          const sun = sunDirectionFor(date, tod);
          const cam = new Vector3(0, terrainHeightAt(0, 0) + agl, 0);
          expect(nearShadowFar(cam.y, sun.y), `${date} ${tod} ${agl} m`).toBeGreaterThan(LIGHT_BACK + groundAlongRay(cam, sun));
        }
  });

  it('stays near the ground up close at midday', () => {
    const sun = sunDirectionFor('1917-07-01', 'midday');
    expect(nearShadowFar(100, sun.y)).toBeLessThan(5000);
  });
});

describe('keptShadowFar', () => {
  it('grows at once in a climb, so the ground down the sun’s ray never falls past the far plane', () => {
    // A climb from 6,400 to 7,000 m on 21 December: kept until it was 8% off, the far plane stopped 180 m short of
    // the ground at midday (26,968 m for 27,147) and 1.8 km short at dawn, and the ground under the camera went black.
    for (const tod of ['midday', 'dawn'] as const) {
      const sun = sunDirectionFor('1917-12-21', tod);
      let applied = nearShadowFar(6400, sun.y);
      for (let y = 6400; y <= 7000; y += 5) {
        applied = keptShadowFar(applied, nearShadowFar(y, sun.y));
        expect(applied, `${tod} ${y} m`).toBeGreaterThanOrEqual(nearShadowFar(y, sun.y));
      }
    }
  });

  it('shrinks only when well past what is needed, and holds still in level flight', () => {
    const sun = sunDirectionFor('1917-07-01', 'midday');
    const at = nearShadowFar(3000, sun.y);
    const applied = keptShadowFar(0, at);
    expect(keptShadowFar(applied, at)).toBe(applied);
    expect(keptShadowFar(applied, nearShadowFar(2950, sun.y))).toBe(applied);
    expect(keptShadowFar(applied, nearShadowFar(500, sun.y))).toBeLessThan(applied);
  });
});
