// In headless Chrome, on three's WebGL 2 fallback: near the camera the painted relief is lit from its world slope
// (H-32), the rest from screen derivatives. Where the share of the two jumps, the screen derivative of the relief
// jumps with it, and a crater field is stippled with dark dots along the line (the rows of dots at a level's edge).
import { Mesh, OrthographicCamera, PlaneGeometry, RenderTarget, Scene } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { float, uv, vec4 } from 'three/tsl';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { reliefSlopeWeight } from './paintedGround';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

const W = 240;
const LEVELS = 3;

/** The weight across a row of pixels, reading level 0 at the left to level 3 at the right, at footprint px. */
async function weights(px: number): Promise<number[]> {
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: 4 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  const material = new MeshBasicNodeMaterial();
  const k = reliefSlopeWeight(float(px), uv().x.mul(LEVELS), 0.4);
  material.colorNode = vec4(k, k, k, 1);
  material.toneMapped = false;
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const target = new RenderTarget(W, 4);
  made.push(() => target.dispose());
  renderer.setRenderTarget(target);
  renderer.render(new Scene().add(new Mesh(new PlaneGeometry(2, 2), material)), camera);
  renderer.setRenderTarget(null);
  const px8 = (await renderer.readRenderTargetPixelsAsync(target, 0, 1, W, 1)) as Uint8Array;
  return Array.from({ length: W }, (_, i) => px8[i * 4] / 255);
}

describe('the painted relief lit from its world slope (Medium and up)', () => {
  it('hands over to the screen derivatives without a jump as the levels read change', async () => {
    for (const px of [0.1, 0.25, 0.35]) {
      const w = await weights(px);
      // Level 0 read alone, near the camera: most of the light from the world slope.
      expect(w[0]).toBeGreaterThan(0.1);
      let jump = 0;
      for (let i = 1; i < W; i++) jump = Math.max(jump, Math.abs(w[i] - w[i - 1]));
      // A smooth handover moves about 1/80 a pixel here.
      expect(jump).toBeLessThan(0.05);
    }
  });

  it('lights nothing from the world slope at and beyond the footprint threshold', async () => {
    for (const v of await weights(0.4)) expect(v).toBeLessThan(0.01);
  });
});
