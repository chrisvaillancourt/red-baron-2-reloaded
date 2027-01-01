import { BoxGeometry, Color, Mesh, PerspectiveCamera, PlaneGeometry, RenderTarget, Scene } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { expect, it } from 'vitest';
import { pullToEye } from './shared';

const SIZE = 512;

/** How many pixels of a 300 m hedge, 1.5 m high, show over the garden plot it stands on, seen from 60 m up and 600 m away. */
async function hedgePixels(plot: MeshBasicNodeMaterial | null): Promise<{ hedge: number; plot: number }> {
  const renderer = new WebGPURenderer({
    canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
    forceWebGL: true,
    reversedDepthBuffer: true,
  });
  await renderer.init();
  const scene = new Scene();
  scene.background = new Color(0, 0, 0);
  const ground = new Mesh(new PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), new MeshBasicNodeMaterial({ color: 0x0000ff }));
  const hedge = new Mesh(new BoxGeometry(300, 1.5, 1).translate(0, 0.75, 0), new MeshBasicNodeMaterial({ color: 0x00ff00 }));
  scene.add(ground, hedge);
  if (plot) scene.add(new Mesh(new PlaneGeometry(320, 80).rotateX(-Math.PI / 2).translate(0, 0.08, 0), plot));
  const camera = new PerspectiveCamera(55, 1, 0.2, 60_000);
  camera.position.set(0, 60, 600);
  camera.lookAt(0, 0, 0);
  const target = new RenderTarget(SIZE, SIZE);
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint8Array;
  const count = { hedge: 0, plot: 0 };
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 1] > 100) count.hedge++;
    else if (px[i] > 100) count.plot++;
  }
  target.dispose();
  await renderer.dispose();
  return count;
}

it('a garden plot pulled to the eye lies over the ground and leaves the hedge on it standing', async () => {
  const alone = await hedgePixels(null);
  expect(alone.hedge).toBeGreaterThan(200);
  const pulled = await hedgePixels(pullToEye(new MeshBasicNodeMaterial({ color: 0xff0000 }), 0.002));
  expect(pulled.plot).toBeGreaterThan(1000);
  expect(pulled.hedge).toBeGreaterThan(alone.hedge * 0.9);
  // What it replaced, for comparison: a slope-scaled offset hides the hedge.
  const offset = await hedgePixels(
    new MeshBasicNodeMaterial({ color: 0xff0000, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
  );
  expect(offset.hedge).toBeLessThan(alone.hedge * 0.5);
});
