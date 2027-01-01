/**
 * The TSL field layout (groundPattern.ts `fieldLayout`, drawn by three's WebGPU renderer on its WebGL 2 fallback in
 * headless Chrome) and its copy in src/world/fields.ts, which places the hedgerows, must agree: a change to either
 * alone fails here. FIELD_GLSL, the GLSL material's copy, has the same test on the villages branch.
 */
import { FloatType, RenderTarget } from 'three';
import { floor, Fn, screenCoordinate, smoothstep, uniform, vec2, vec4 } from 'three/tsl';
import { NodeMaterial, QuadMesh, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { fieldAt, newFieldSample } from '../../world/fields';
import { fieldLayout } from './groundPattern';

const SIZE = 48;
const REGIONS = [
  { name: 'poperinghe', x: -4600, z: -61400, step: 2.5 },
  { name: 'ypres-west', x: -1500, z: -58800, step: 2.5 },
  { name: 'arras-west', x: -9000, z: 3000, step: 7 },
  { name: 'somme', x: -19500, z: 42500, step: 7 },
  { name: 'far-east', x: 60000, z: -20000, step: 11 },
];

describe('field layout: TSL against fields.ts', () => {
  it('gives every point the same furlong, field, flags and edge', async () => {
    const renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
      forceWebGL: true,
    });
    await renderer.init();
    const target = new RenderTarget(SIZE, SIZE, { type: FloatType, depthBuffer: false });
    const origin = uniform(vec2(0, 0));
    const step = uniform(0);
    const cell = floor(screenCoordinate.xy);
    const draw = async (fragment: NodeMaterial['fragmentNode']) => {
      const material = new NodeMaterial();
      material.fragmentNode = fragment;
      const quad = new QuadMesh(material);
      renderer.setRenderTarget(target);
      quad.render(renderer);
      const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
      material.dispose();
      return px;
    };
    // Which pixel of the read-back is which fragment: the rows may come back either way up.
    const where = await draw(vec4(cell, 0, 1));
    const fields = Fn(() => {
      const p = origin.add(cell.mul(step)).toVar();
      const flanders = smoothstep(50.52, 50.64, p.y.div(111200).negate().add(50.3));
      const f = fieldLayout(p, flanders);
      const flags = f.pasture.select(1, 0).add(f.hedge.select(2, 0)).add(f.irregular.select(4, 0));
      return vec4(f.fid, f.did, f.edge, flags);
    })();
    const s = newFieldSample();
    const report: string[] = [];
    let bad = 0;
    for (const r of REGIONS) {
      origin.value.set(r.x, r.z);
      step.value = r.step;
      const px = await draw(fields);
      let field = 0,
        district = 0,
        flags = 0,
        edge = 0;
      for (let k = 0; k < SIZE * SIZE; k++) {
        const o = k * 4;
        const i = where[o],
          j = where[o + 1];
        fieldAt(Math.fround(r.x + Math.fround(i * r.step)), Math.fround(r.z + Math.fround(j * r.step)), s);
        if (s.field !== px[o]) field++;
        if (s.district !== px[o + 1]) district++;
        if ((s.pasture ? 1 : 0) + (s.hedge ? 2 : 0) + (s.irregular ? 4 : 0) !== px[o + 3]) flags++;
        if (Math.abs(s.edge - px[o + 2]) > 0.05) edge++;
      }
      // A point within a rounding error of a line may land on its other side: allow a few in 2,304.
      if (field + district + flags + edge > 6) bad++;
      report.push(`${r.name}: field ${field}, furlong ${district}, flags ${flags}, edge off by over 5 cm ${edge}`);
    }
    target.dispose();
    await renderer.dispose();
    expect(bad, `the TSL fields and fields.ts disagree\n${report.join('\n')}`).toBe(0);
  });
});
