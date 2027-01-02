/**
 * Which shaders read the volumetric clouds and carry the new sky and haze is the choice of the renderer that builds
 * them (volumetricShaders.ts): a phone pays for every line of a shader, run or not (D-145), so a renderer without the
 * volumetric clouds must build the shaders the game had before them, whatever another renderer does at the same time.
 */
import { FogExp2, Mesh, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer, type Node } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpotDot } from './aircraft/spotDot';
import { hazeFogNode } from './haze';
import { createSkyMaterial, SKY_GAIN } from './sky';
import { forgetVolumetricShaders, markVolumetricShaders } from './volumetricShaders';

const make = async () => {
  const r = new WebGPURenderer({ canvas: Object.assign(document.createElement('canvas'), { width: 8, height: 8 }), forceWebGL: true });
  await r.init();
  return r;
};
let high: WebGPURenderer;
let low: WebGPURenderer;
let unmarked: WebGPURenderer;

beforeAll(async () => {
  low = await make();
  markVolumetricShaders(low, false);
  // Marked after the Low one, as a recovery that starts late would be.
  high = await make();
  markVolumetricShaders(high, true);
  unmarked = await make();
});
afterAll(async () => {
  for (const r of [high, low, unmarked]) await r.dispose();
});

/** The fragment shader `renderer` builds for `material`, with the scene's haze when `fog`. */
async function fragment(renderer: WebGPURenderer, material: MeshBasicNodeMaterial, fog = false): Promise<string> {
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  const scene = new Scene().add(mesh);
  if (fog) {
    scene.fog = new FogExp2(0xb0c0d0, 0.0001);
    (scene as Scene & { fogNode?: Node }).fogNode = hazeFogNode();
  }
  const camera = new PerspectiveCamera(60, 1, 1, 10_000);
  camera.position.set(0, 0, 5);
  return (await renderer.debug.getShaderAsync(scene, camera, mesh)).fragmentShader ?? '';
}

const reads = (s: string) => (s.match(/\btexture\s*\(/g) ?? []).length;

describe('the shaders a renderer builds', () => {
  const dot = createSpotDot(9).material;
  const sky = createSkyMaterial(SKY_GAIN);
  const lit = new MeshBasicNodeMaterial({ color: 0x808060, fog: true });

  it('read the cloud veil only with the volumetric clouds, with both renderers alive', async () => {
    // The same material, built by each.
    const withClouds = await fragment(high, dot);
    const without = await fragment(low, dot);
    expect(reads(withClouds)).toBeGreaterThan(0);
    expect(reads(without)).toBe(0);
    expect(reads(await fragment(unmarked, dot))).toBe(0);
  });

  it('carry the high cloud and the display mix only with the volumetric clouds: without them, the sky and haze of a425434', async () => {
    const skyHigh = await fragment(high, sky);
    const hazeHigh = await fragment(high, lit, true);
    // What the new sky and haze are made of: the cirrus's noise, the tone map run in the shader, the shafts' read.
    expect(skyHigh).toContain('fxFbm5');
    expect(skyHigh).toContain('fxLinearToDisplay');
    expect(hazeHigh).toContain('fxLinearToDisplay');
    expect(reads(hazeHigh)).toBeGreaterThan(0);
    for (const r of [low, unmarked]) {
      const s = await fragment(r, sky);
      const h = await fragment(r, lit, true);
      for (const code of [s, h]) {
        expect(code).not.toContain('fxFbm5');
        expect(code).not.toContain('fxLinearToDisplay');
        expect(code).not.toContain('fxDisplayToLinear');
        expect(reads(code)).toBe(0);
      }
    }
  });

  it('are plain once the renderer is forgotten (its world disposed)', async () => {
    const r = await make();
    markVolumetricShaders(r, true);
    expect(reads(await fragment(r, createSpotDot(9).material))).toBeGreaterThan(0);
    forgetVolumetricShaders(r);
    expect(reads(await fragment(r, createSpotDot(9).material))).toBe(0);
    await r.dispose();
  });
});
