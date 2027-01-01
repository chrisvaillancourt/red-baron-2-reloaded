// In headless Chrome: three's WebGL 2 fallback draws here, with or without a GPU.
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene } from 'three';
import { pass } from 'three/tsl';
import { RenderPipeline } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { advanceNodeFrame, createGpuRenderer, releaseRenderer } from './gpuRenderer';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

async function setup() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 10);
  camera.position.z = 3;
  const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ color: 0xff0000 }));
  let draws = 0;
  mesh.onBeforeRender = () => draws++;
  scene.add(mesh);
  const pipeline = new RenderPipeline(renderer, pass(scene, camera));
  made.push(() => pipeline.dispose());
  return { renderer, pipeline, draws: () => draws };
}

describe('advanceNodeFrame', () => {
  it('makes every render of a pass draw its scene, not only the first of a frame', async () => {
    const { renderer, pipeline, draws } = await setup();
    for (let i = 0; i < 3; i++) {
      advanceNodeFrame(renderer);
      pipeline.render();
    }
    expect(draws()).toBe(3);
  });

  it('is needed: without it a pass draws its scene once per node frame', async () => {
    const { renderer, pipeline, draws } = await setup();
    advanceNodeFrame(renderer);
    for (let i = 0; i < 3; i++) pipeline.render();
    expect(draws()).toBe(1);
  });
});

describe('a WebGL 2 that cannot draw into floating-point color buffers', () => {
  it('is refused with a message saying so, not drawn black', async () => {
    const proto = WebGL2RenderingContext.prototype;
    const getExtension = proto.getExtension;
    proto.getExtension = function (this: WebGL2RenderingContext, name: string) {
      return /^EXT_color_buffer_(half_)?float$/.test(name) ? null : getExtension.call(this, name as never);
    } as typeof getExtension;
    made.push(() => (proto.getExtension = getExtension));
    const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
    await expect(createGpuRenderer(canvas, { antialias: false, backend: 'webgl' })).rejects.toThrow(/floating-point color/);
  });
});
