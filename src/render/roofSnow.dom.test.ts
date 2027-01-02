/**
 * Churches, hangars, huts and tents take the day's snow on their roofs, as the houses' roofs do (facades.ts), and
 * their steep or downward faces stay bare. Drawn by three's WebGPU renderer on its WebGL 2 fallback in headless Chrome.
 */
import { AmbientLight, Box3, InstancedMesh, Matrix4, Mesh, OrthographicCamera, RenderTarget, Scene, Vector3, type Material } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AerodromeLayer } from './aerodromes';
import { roofSnow } from './facades';
import { QUALITY } from './quality';
import { TownLayer } from './towns';

const SIZE = 64;

describe('roofs under snow', () => {
  let renderer: WebGPURenderer;
  const target = new RenderTarget(SIZE, SIZE);

  beforeAll(async () => {
    vi.stubGlobal('Worker', undefined);
    renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
      forceWebGL: true,
    });
    await renderer.init();
  });
  afterAll(async () => {
    roofSnow.value = 0;
    target.dispose();
    await renderer.dispose();
    vi.unstubAllGlobals();
  });

  /** Of the pixels `mesh` covers, seen straight down (or up), the share whose linear color snow changes a lot (a pale tent turns from buff
   * to bluish white more than it brightens). */
  async function whitened(mesh: Mesh, from: 'above' | 'below' = 'above'): Promise<{ share: number; seen: number }> {
    const box = new Box3().setFromObject(mesh);
    const c = box.getCenter(new Vector3());
    const s = box.getSize(new Vector3());
    const r = Math.max(s.x, s.z) / 2 + 1;
    const camera = new OrthographicCamera(-r, r, r, -r, 1, 400);
    camera.position.set(c.x, from === 'above' ? box.max.y + 50 : box.min.y - 50, c.z);
    camera.up.set(0, 0, -1);
    camera.lookAt(c);
    const scene = new Scene().add(mesh, new AmbientLight(0xffffff, 1));
    const draw = async (snow: number) => {
      roofSnow.value = snow;
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      return (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint8Array;
    };
    const bare = await draw(0);
    const snowed = await draw(1);
    scene.remove(mesh);
    let seen = 0;
    let white = 0;
    for (let i = 0; i < bare.length; i += 4) {
      const b = bare[i] + bare[i + 1] + bare[i + 2];
      if (b === 0) continue;
      seen++;
      if (Math.abs(snowed[i] - bare[i]) + Math.abs(snowed[i + 1] - bare[i + 1]) + Math.abs(snowed[i + 2] - bare[i + 2]) > 20) white++;
    }
    return { share: white / Math.max(1, seen), seen };
  }

  it("whitens a church's nave roof, not all of its tower", async () => {
    const layer = new TownLayer('1917-01-28', { ...QUALITY.high });
    const church = new InstancedMesh(layer['churchGeo'], layer['churchMat'], 1);
    church.setMatrixAt(0, new Matrix4());
    const r = await whitened(church);
    layer.dispose();
    expect(r.seen).toBeGreaterThan(200);
    expect(r.share).toBeGreaterThan(0.6);
    expect(r.share).toBeLessThan(0.98);
  });

  it('whitens the hangars, huts and tents of an aerodrome from above, not from inside', async () => {
    const layer = new AerodromeLayer('1917-01-28');
    const camp = layer['camp'](3, 'allied');
    const by = (m: Material) => camp.find((x) => x.material === m)!;
    for (const [name, m] of [
      ['hangars', layer['canvasMat']],
      ['huts', layer['woodMat']],
      ['tents', layer['tentMat']],
    ] as const) {
      const r = await whitened(by(m));
      expect(r.seen, name).toBeGreaterThan(50);
      expect(r.share, name).toBeGreaterThan(0.5);
    }
    const inside = await whitened(by(layer['canvasMat']), 'below');
    expect(inside.seen).toBeGreaterThan(100);
    expect(inside.share).toBeLessThan(0.05);
  });
});
