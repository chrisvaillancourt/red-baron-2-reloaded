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
import { fieldAt } from '../../world/fields';
import { landWeights } from '../../world/landuse';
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
    // One material for each pattern: what changes between pictures are uniforms, and building a shader this size takes
    // CI's software renderer half a second.
    const quadOf = (fragment: NodeMaterial['fragmentNode']) => {
      const material = new NodeMaterial();
      material.fragmentNode = fragment;
      return new QuadMesh(material);
    };
    const draw = async (quad: QuadMesh) => {
      renderer.setRenderTarget(target);
      quad.render(renderer);
      return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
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
    const plain = quadOf(sampleOf(plainU));
    const rich = quadOf(sampleOf(richU));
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
  it('keep a single plowed field in Artois, chalk streaks and all, at its plain color', async () => {
    // The first test averages regions much larger than a field; a feature that is not weighed against its mean
    // shows in one field. Artois plow has chalk streaks along the crowns of its lands. From 2 m, as above: closer,
    // the plain rows of fields() darken the reference.
    const n = 64;
    const renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: n, height: n }),
      forceWebGL: true,
    });
    await renderer.init();
    const target = new RenderTarget(n, n, { type: FloatType, depthBuffer: false });
    const origin = uniform(vec2(0, 0));
    const spacing = uniform(1);
    const px = uniform(1);
    const plainU = createGroundUniforms(1, false);
    const richU = createGroundUniforms(1, true);
    for (const u of [plainU, richU]) u.setPalette(PALETTES.summer);
    richU.kinds.fill(CROP_KINDS.indexOf('plow'));
    const material = new NodeMaterial();
    material.fragmentNode = Fn(() => {
      const p = origin.add(floor(screenCoordinate.xy).mul(spacing)).toVar();
      const data = { p, px, land: vec4(0), front: vec2(1e5, 0), mask: vec4(0), normal: vec3(0, 1, 0) };
      const a = groundPattern(plainU, data);
      const b = groundPattern(richU, data);
      return vec4(a.color.r, a.color.b, b.color.r, b.color.b);
    })();
    const quad = new QuadMesh(material);
    renderer.setRenderTarget(target);
    const draw = async () => {
      quad.render(renderer);
      return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, n, n)) as Float32Array;
    };
    // Which way the target's rows run (WebGL reads bottom up).
    origin.value.set(0, 0);
    spacing.value = 1;
    const rowFlip = await (async () => {
      const m = new NodeMaterial();
      m.fragmentNode = Fn(() => vec4(floor(screenCoordinate.y), 0, 0, 1))();
      new QuadMesh(m).render(renderer);
      const d = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, n, n)) as Float32Array;
      m.dispose();
      return d[0] > d[n * 4];
    })();
    const lines: string[] = [];
    let worst = 0;
    let fields = 0;
    const seen = new Set<string>();
    scan: for (let z = -13000; z < -1000; z += 251)
      for (let x = -21000; x < -9000; x += 263) {
        const f = fieldAt(x, z);
        if (f.pasture || f.edge < 37 || seen.has(`${f.district}:${f.field}`)) continue;
        const w = landWeights(x, z, '1917-07-10');
        if (w.town || w.forest || w.crater || w.water || Math.abs(w.front) < 10000) continue;
        seen.add(`${f.district}:${f.field}`);
        for (const footprint of [2, 4]) {
          spacing.value = footprint;
          px.value = footprint + 0.001;
          const sums = [0, 0, 0, 0];
          let samples = 0;
          const x0 = Math.floor(x / footprint) * footprint - (n * footprint) / 2;
          const z0 = Math.floor(z / footprint) * footprint - (n * footprint) / 2;
          // Every 64 × 64 tile the field reaches, outward from the first.
          const visited = new Set<string>();
          const todo = [[x0, z0]];
          while (todo.length) {
            const [xa, za] = todo.pop()!;
            const key = `${xa},${za}`;
            if (visited.has(key)) continue;
            visited.add(key);
            const inside: number[] = [];
            for (let j = 0; j < n; j++)
              for (let i = 0; i < n; i++) {
                const q = fieldAt(xa + footprint * i, za + footprint * j);
                if (q.field !== f.field || q.district !== f.district) continue;
                if (!i) todo.push([xa - footprint * n, za]);
                if (!j) todo.push([xa, za - footprint * n]);
                if (i === n - 1) todo.push([xa + footprint * n, za]);
                if (j === n - 1) todo.push([xa, za + footprint * n]);
                if (q.edge > 9) inside.push(n * (rowFlip ? n - 1 - j : j) + i);
              }
            if (!inside.length) continue;
            origin.value.set(xa, za);
            const img = await draw();
            for (const k of inside) for (let c = 0; c < 4; c++) sums[c] += img[k * 4 + c];
            samples += inside.length;
          }
          const red = sums[2] / sums[0] - 1;
          const blue = sums[3] / sums[1] - 1;
          worst = Math.max(worst, Math.abs(red), Math.abs(blue));
          lines.push(
            `field at (${x}, ${z}), ${footprint} m, ${samples} samples: red ${(red * 100).toFixed(2)}%, blue ${(blue * 100).toFixed(2)}%`,
          );
        }
        if (++fields === 3) break scan;
      }
    material.dispose();
    target.dispose();
    await renderer.dispose();
    expect(fields).toBe(3);
    expect(worst, lines.join('\n')).toBeLessThan(0.03);
  }, 60_000);
});
