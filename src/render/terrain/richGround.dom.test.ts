/**
 * The rich ground pattern (Medium and up, groundPattern.ts) over the inside of fields, drawn by three's WebGPU
 * renderer on its WebGL 2 fallback in headless Chrome: what the day's ground and each crop kind do there.
 */
import { Color, FloatType, RenderTarget } from 'three';
import { dot, floor, Fn, screenCoordinate, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { NodeMaterial, QuadMesh, WebGPURenderer } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROAD_RIBBON_COLOR, ROAD_SNOW } from '../roadRibbons';
import { SNOW_TOP } from '../snowTop';
import { createGroundUniforms, fieldLayout, groundPattern, th22 } from './groundPattern';
import { CROP_KINDS, PALETTES } from './terrainMaterial';

const SIZE = 64;
const STEP = 6;
/** Fields near Poperinghe, far from the front. */
const ORIGIN = { x: -4600, z: -61400 };
/** The finest painted footprint (High), m. */
const FINEST = 0.251;

describe('rich ground over the inside of fields', () => {
  let renderer: WebGPURenderer;
  const target = new RenderTarget(SIZE, SIZE, { type: FloatType, depthBuffer: false });
  const u = createGroundUniforms(1, true);
  const px = uniform(1);
  /** The feature mask (R water coverage, G roads), the same at every sample. */
  const mask = uniform(vec4(0, 0, 0, 1));
  /** The land use (forest, town, crater, beach), the same at every sample. */
  const land = uniform(vec4(0, 0, 0, 0));

  beforeAll(async () => {
    renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
      forceWebGL: true,
    });
    await renderer.init();
  });
  afterAll(async () => {
    target.dispose();
    await renderer.dispose();
  });

  const setState = (s: Partial<Record<'snow' | 'thaw' | 'wet' | 'sodden' | 'frost', number>>) => {
    for (const k of ['snow', 'thaw', 'wet', 'sodden', 'frost'] as const) u.state[k].value = s[k] ?? 0;
  };

  /** Rec. 709 luminance of a linear color. */
  const LUMA = [0.2126, 0.7152, 0.0722] as const;

  /**
   * Per sample: red (or the luminance), then bump and water, and whether it is inside a crop field (9 m from its
   * edge).
   */
  async function draw(first: 'red' | 'luma' = 'red'): Promise<Float32Array> {
    const quad = (quads[first] ??= new QuadMesh(pattern(first)));
    renderer.setRenderTarget(target);
    quad.render(renderer);
    return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
  }
  /** Each built once: what changes between pictures are uniforms, and CI's software renderer is slow to build them. */
  const quads: Partial<Record<'red' | 'luma', QuadMesh>> = {};
  function pattern(first: 'red' | 'luma'): NodeMaterial {
    const material = new NodeMaterial();
    material.fragmentNode = Fn(() => {
      const cell = floor(screenCoordinate.xy);
      const p = vec2(ORIGIN.x, ORIGIN.z)
        .add(cell.add(th22(cell.add(0.5))).mul(STEP))
        .toVar();
      const flanders = smoothstep(50.52, 50.64, p.y.div(111200).negate().add(50.3));
      const f = fieldLayout(p, flanders);
      const inside = f.pasture.not().and(f.edge.greaterThan(9)).select(1, 0);
      const g = groundPattern(u, { p, land, front: vec2(1e5, 0), px, mask, normal: vec3(0, 1, 0) });
      return vec4(first === 'luma' ? dot(g.color, vec3(...LUMA)) : g.color.r, g.bump, g.water, inside);
    })();
    return material;
  }

  /** The largest difference in red, bump and water between two drawings, over field interiors. */
  function largest(a: Float32Array, b: Float32Array): { red: number; bump: number; water: number; n: number } {
    const r = { red: 0, bump: 0, water: 0, n: 0 };
    for (let k = 0; k < SIZE * SIZE; k++) {
      if (a[k * 4 + 3] < 0.5) continue;
      r.n++;
      r.red = Math.max(r.red, Math.abs(a[k * 4] - b[k * 4]));
      r.bump = Math.max(r.bump, Math.abs(a[k * 4 + 1] - b[k * 4 + 1]));
      r.water = Math.max(r.water, Math.abs(a[k * 4 + 2] - b[k * 4 + 2]));
    }
    return r;
  }

  it("near the camera, the mask's wide road and river strokes leave a field as it is (the ribbons draw the real ones)", async () => {
    u.setPalette(PALETTES.winter);
    land.value.set(0, 0, 0, 0);
    u.kinds.fill(CROP_KINDS.indexOf('plow'));
    for (const [state, stroke] of [
      [{ wet: 1, sodden: 1 }, [0, 1]], // a wet December day beside a road: no puddles in the field
      [{ snow: 1 }, [1, 0]], // a snowy January day beside a river: the snow stays
    ] as const) {
      setState(state);
      const out: string[] = [];
      for (const footprint of [FINEST, 0.6]) {
        px.value = footprint;
        mask.value.set(0, 0, 0, 1);
        const none = await draw();
        mask.value.set(stroke[0], stroke[1], 0, 1);
        const d = largest(none, await draw());
        expect(d.n).toBeGreaterThan(SIZE * SIZE * 0.2);
        out.push(`${JSON.stringify(state)} ${footprint} m: red ${d.red.toFixed(3)}, water ${d.water.toFixed(3)}`);
        expect(Math.max(d.red, d.water), out.join('\n')).toBeLessThan(1e-4);
      }
      // Farther out, where no ribbon is drawn, the mask is the road or river.
      px.value = 8;
      mask.value.set(0, 0, 0, 1);
      const none = await draw();
      mask.value.set(stroke[0], stroke[1], 0, 1);
      expect(largest(none, await draw()).red).toBeGreaterThan(0.01);
    }
  });

  it('hay raises no swaths or haycocks in towns, woods or the churned belt, as the other crops', async () => {
    u.setPalette(PALETTES.summer);
    setState({});
    mask.value.set(0, 0, 0, 1);
    px.value = FINEST;
    for (const l of [
      [0, 1, 0, 0],
      [1, 0, 0, 0],
      [0, 0, 1, 0],
    ] as const) {
      land.value.set(l[0], l[1], l[2], l[3]);
      u.kinds.fill(CROP_KINDS.indexOf('grain'));
      const grain = await draw();
      u.kinds.fill(CROP_KINDS.indexOf('hay'));
      const hay = await draw();
      expect(largest(grain, hay).bump, `land ${l.join(',')}`).toBeLessThan(1e-4);
    }
    // In open country hay has its relief.
    land.value.set(0, 0, 0, 0);
    u.kinds.fill(CROP_KINDS.indexOf('grain'));
    const grain = await draw();
    u.kinds.fill(CROP_KINDS.indexOf('hay'));
    expect(largest(grain, await draw()).bump).toBeGreaterThan(0.1);
  });

  it('draws every crop kind its own way', async () => {
    u.setPalette(PALETTES.summer);
    setState({});
    mask.value.set(0, 0, 0, 1);
    land.value.set(0, 0, 0, 0);
    px.value = 1;
    const drawn: Float32Array[] = [];
    for (let kind = 0; kind < CROP_KINDS.length; kind++) {
      u.kinds.fill(kind);
      drawn.push(await draw());
    }
    for (let i = 0; i < drawn.length; i++)
      for (let j = i + 1; j < drawn.length; j++) {
        const d = largest(drawn[i], drawn[j]);
        expect(Math.max(d.red, d.bump), `${CROP_KINDS[i]} against ${CROP_KINDS[j]}`).toBeGreaterThan(0.01);
      }
  });

  it('gives the road ribbons near the camera about the snow of the painted roads farther out', async () => {
    u.setPalette(PALETTES.winter);
    land.value.set(0, 0, 0, 0);
    u.kinds.fill(CROP_KINDS.indexOf('plow'));
    setState({ snow: 1 });
    // A painted road, where no ribbon is drawn: the mask's road stroke at an 8 m footprint.
    px.value = 8;
    mask.value.set(0, 1, 0, 1);
    const d = await draw('luma');
    let painted = 0;
    for (let k = 0; k < SIZE * SIZE; k++) painted += d[k * 4] / (SIZE * SIZE);
    // A ribbon's albedo under the same snow: its color toward the snow's by ROAD_SNOW (snowTop.ts).
    const c = new Color(ROAD_RIBBON_COLOR);
    const ribbon = [c.r, c.g, c.b].reduce((y, v, i) => y + LUMA[i] * (v + (SNOW_TOP[i] - v) * ROAD_SNOW), 0);
    expect(Math.abs(ribbon - painted), `ribbon ${ribbon.toFixed(3)}, painted ${painted.toFixed(3)}`).toBeLessThan(0.03);
  });
});
