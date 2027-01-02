import { AmbientLight, BoxGeometry, Color, InstancedMesh, Matrix4, OrthographicCamera, RenderTarget, Scene } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { roofSnow } from './facades';
import { SnowTopMaterial } from './snowTop';

const SIZE = 32;

describe('SnowTopMaterial', () => {
  let renderer: WebGPURenderer;
  const target = new RenderTarget(SIZE, SIZE);

  beforeAll(async () => {
    renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
      forceWebGL: true,
    });
    await renderer.init();
  });
  afterEach(() => {
    roofSnow.value = 0;
  });
  afterAll(async () => {
    target.dispose();
    await renderer.dispose();
  });

  /** Mean brightness, 0..255, of a dark green block (colored per instance, like a hedge) seen from above or the side. */
  async function seen(from: 'above' | 'side', snow: number, most = 0.9): Promise<number> {
    roofSnow.value = snow;
    const block = new InstancedMesh(new BoxGeometry(4, 4, 4), new SnowTopMaterial({ roughness: 1 }, most), 1);
    block.setMatrixAt(0, new Matrix4());
    block.setColorAt(0, new Color(0.03, 0.06, 0.02));
    const scene = new Scene();
    scene.add(block, new AmbientLight(0xffffff, 2));
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    camera.position.set(0, from === 'above' ? 10 : 0, from === 'above' ? 0.001 : 10);
    camera.lookAt(0, 0, 0);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint8Array;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
    return sum / (px.length / 4) / 3;
  }

  it('whitens what faces up, whatever its own color, and leaves the sides', async () => {
    const bare = await seen('above', 0);
    expect(bare).toBeLessThan(20);
    expect(await seen('above', 1)).toBeGreaterThan(bare + 60);
    expect(await seen('side', 1)).toBeCloseTo(await seen('side', 0), 0);
  });

  it('is thinner where it is trodden and in a thaw', async () => {
    const whole = await seen('above', 1);
    expect(await seen('above', 1, 0.6)).toBeLessThan(whole - 15);
    expect(await seen('above', 0.5)).toBeLessThan(whole - 15);
  });
});
