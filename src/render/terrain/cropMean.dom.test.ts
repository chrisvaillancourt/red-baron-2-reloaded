/**
 * Medium and up draw each crop kind with its own texture (groundPattern.ts `fieldsRich`). The texture may vary around
 * the field's color but must not shift it: over the inside of a field, the mean color of every kind equals the plain
 * field color that Low draws (`fields`), at every footprint the painted ground is painted at. Drawn by three's WebGPU
 * renderer on its WebGL 2 fallback in headless Chrome.
 */
import { FloatType, RenderTarget } from 'three';
import { floor, Fn, screenCoordinate, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { NodeMaterial, QuadMesh, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createGroundUniforms, fieldLayout, groundPattern, th22 } from './groundPattern';
import { CROP_KINDS, PALETTES } from './terrainMaterial';

const SIZE = 128;
// Away from the front (no trenches or shell holes), in Flanders, Artois and the Somme.
const REGIONS = [
  { x: -4600, z: -61400 },
  { x: -9000, z: 3000 },
  { x: -19500, z: 42500 },
];
const STEP = 6;
/** Texel footprints of painted levels, m: beyond the 1–2 m where fields() fades its rows, which darken a field up close. */
const FOOTPRINTS = [2, 5, 12, 24];

describe('crop textures (Medium and up)', () => {
  it('keep each kind at the plain field color on average', async () => {
    const renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
      forceWebGL: true,
    });
    await renderer.init();
    const target = new RenderTarget(SIZE, SIZE, { type: FloatType, depthBuffer: false });
    const origin = uniform(vec2(0, 0));
    const px = uniform(1);
    const cell = floor(screenCoordinate.xy);
    const plainU = createGroundUniforms(1, false);
    const richU = createGroundUniforms(1, true);
    for (const u of [plainU, richU]) u.setPalette(PALETTES.summer);
    const sampleOf = (u: typeof plainU) =>
      Fn(() => {
        // A point jittered within its cell, so that no periodic feature lines up with the grid.
        const p = origin.add(cell.add(th22(cell.add(0.5))).mul(STEP)).toVar();
        const flanders = smoothstep(50.52, 50.64, p.y.div(111200).negate().add(50.3));
        const f = fieldLayout(p, flanders);
        const inside = f.pasture.not().and(f.edge.greaterThan(9)).select(1, 0);
        const g = groundPattern(u, { p, land: vec4(0), front: vec2(1e5, 0), px, mask: vec4(0), normal: vec3(0, 1, 0) });
        return vec4(g.color, inside);
      })();
    const draw = async (fragment: NodeMaterial['fragmentNode']) => {
      const material = new NodeMaterial();
      material.fragmentNode = fragment;
      renderer.setRenderTarget(target);
      new QuadMesh(material).render(renderer);
      const out = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
      material.dispose();
      return out;
    };
    const mean = (d: Float32Array) => {
      const s = [0, 0, 0];
      let n = 0;
      for (let k = 0; k < SIZE * SIZE; k++) {
        if (d[k * 4 + 3] < 0.5) continue;
        for (let c = 0; c < 3; c++) s[c] += d[k * 4 + c];
        n++;
      }
      return { rgb: s.map((v) => v / n), n };
    };
    const plain = sampleOf(plainU);
    const rich = sampleOf(richU);
    const off: string[] = [];
    let worst = 0;
    for (const r of REGIONS) {
      origin.value.set(r.x, r.z);
      for (const footprint of FOOTPRINTS) {
        px.value = footprint;
        const want = mean(await draw(plain));
        expect(want.n).toBeGreaterThan(SIZE * SIZE * 0.3);
        for (let kind = 0; kind < CROP_KINDS.length; kind++) {
          richU.kinds.fill(kind);
          const got = mean(await draw(rich));
          const ratios = got.rgb.map((v, c) => v / want.rgb[c]);
          const err = Math.max(...ratios.map((q) => Math.abs(q - 1)));
          worst = Math.max(worst, err);
          off.push(
            `${CROP_KINDS[kind]} at (${r.x}, ${r.z}), ${footprint} m: ${ratios.map((q) => `${((q - 1) * 100).toFixed(1)}%`).join(' ')}`,
          );
        }
      }
    }
    target.dispose();
    await renderer.dispose();
    expect(worst, `the mean color of a crop kind against the plain field color (r g b)\n${off.join('\n')}`).toBeLessThan(0.03);
  });
});
