import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FireLights } from './fireLights';
import { FIRE_LIGHT_SLOTS, createSmokeLighting } from './particles';

describe('FireLights', () => {
  it('lights nothing, and does not fail, with no lights and the smoke shader off (Low)', () => {
    const lighting = createSmokeLighting();
    const fl = new FireLights(0, lighting);
    fl.add(0, 0, 0, 100, 40, [1, 0.5, 0.2], 1);
    fl.flash(new Vector3(5, 0, 0), 1000, 50, 0.5, [1, 0.5, 0.2]);
    expect(() => fl.update(1 / 60, new Vector3(), false)).not.toThrow();
    expect(fl.active).toBe(0);
    for (const c of lighting.fireCol) expect(c.x).toBe(0);
  });

  it('gives its fixed lights to the fires that matter most from the camera, nearest and strongest first', () => {
    const lighting = createSmokeLighting();
    const fl = new FireLights(2, lighting);
    const cam = new Vector3();
    fl.add(1000, 0, 0, 100, 40, [1, 0.5, 0.2], 1); // far
    fl.add(10, 0, 0, 100, 40, [1, 0.5, 0.2], 2); // near
    fl.add(0, 0, 30, 100, 40, [1, 0.5, 0.2], 3);
    fl.update(1 / 60, cam, true);
    expect(fl.lights).toHaveLength(2);
    expect(fl.lights[0].position.x).toBe(10);
    expect(fl.lights[1].position.z).toBe(30);
    expect(fl.lights[0].intensity).toBeGreaterThan(0);
    // The smoke reads up to FIRE_LIGHT_SLOTS of them: the far one too.
    expect(FIRE_LIGHT_SLOTS).toBeGreaterThanOrEqual(3);
    expect(lighting.firePos[2].x).toBe(1000);
    // Next frame with nothing offered: all dark again.
    fl.update(1 / 60, cam, true);
    expect(fl.lights.every((l) => l.intensity === 0)).toBe(true);
  });

  it('puts every light and flash out at once with clear(), as a replay jumping needs', () => {
    const lighting = createSmokeLighting();
    const fl = new FireLights(2, lighting);
    const cam = new Vector3();
    fl.flash(new Vector3(5, 0, 0), 1000, 50, 2, [1, 0.5, 0.2]);
    fl.add(10, 0, 0, 100, 40, [1, 0.5, 0.2], 2);
    fl.update(1 / 60, cam, true);
    expect(fl.lights.some((l) => l.intensity > 0)).toBe(true);
    fl.clear();
    expect(fl.lights.every((l) => l.intensity === 0)).toBe(true);
    for (const c of lighting.fireCol) expect(c.x).toBe(0);
    // The flash, with most of its life left, does not come back next frame.
    fl.update(1 / 60, cam, true);
    expect(fl.lights.every((l) => l.intensity === 0)).toBe(true);
  });

  it('drops far fires before it runs out of room: a near explosion among many far fires is lit at once', () => {
    const lighting = createSmokeLighting();
    const fl = new FireLights(2, lighting);
    const cam = new Vector3();
    fl.update(1 / 60, cam, true);
    // More far fires than it keeps, all beyond their reach of the camera, offered before the explosion.
    for (let i = 0; i < 100; i++) fl.add(5000 + i * 10, 0, 0, 260, 45, [1, 0.5, 0.2], i);
    fl.flash(new Vector3(20, 0, 0), 1000, 60, 0.5, [1, 0.8, 0.5]);
    fl.update(1 / 60, cam, true);
    expect(fl.lights[0].position.x).toBe(20);
    expect(fl.lights[0].intensity).toBeGreaterThan(0);
    // With the camera elsewhere, a full list keeps the fires that matter most from it.
    for (let i = 0; i < 100; i++) fl.add(i * 100, 0, 0, 260, 45, [1, 0.5, 0.2], i);
    fl.add(9910, 0, 0, 260, 45, [1, 0.5, 0.2], 999);
    fl.update(1 / 60, new Vector3(9900, 0, 0), true);
    expect(fl.lights.map((l) => l.position.x)).toContain(9910);
  });
});
