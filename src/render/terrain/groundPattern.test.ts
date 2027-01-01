import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { createGroundUniforms } from './groundPattern';
import { PALETTES } from './terrainMaterial';

describe('ground pattern uniforms', () => {
  it('hold the palette as the linear RGB the GLSL material uploads for its Color uniforms', () => {
    const u = createGroundUniforms();
    const pal = PALETTES.autumn;
    u.setPalette(pal);
    const c = new Color();
    pal.fields.forEach((hex, i) => {
      c.set(hex);
      expect(u.fields[i].toArray()).toEqual([c.r, c.g, c.b]);
    });
    c.set(pal.chalk);
    expect(u.colors.chalk.value.toArray()).toEqual([c.r, c.g, c.b]);
    c.set(pal.deadWood);
    expect(u.colors.deadWood.value.toArray()).toEqual([c.r, c.g, c.b]);
  });

  it('start with the trench network on and the detail asked for', () => {
    const u = createGroundUniforms(0);
    expect(u.trenches.value).toBe(1);
    expect(u.detail.value).toBe(0);
    u.detail.value = 1;
    expect(u.detail.value).toBe(1);
  });
});
