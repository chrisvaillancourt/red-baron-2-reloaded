// In headless Chrome: warm-up drawings ask for every pipeline the parallel way, and the drawing after them draws with
// exactly those (docs/world.md, "Warm-up"). On three's WebGL 2 fallback everywhere, and on WebGPU, the backend the game
// warms up on, where the browser has an adapter (this machine's Chrome does; CI's has none).
import { BoxGeometry, DirectionalLight, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import { pass } from 'three/tsl';
import { RenderPipeline } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { drawCalls } from './drawCalls';
import { advanceNodeFrame, createGpuRenderer, releaseRenderer } from './gpuRenderer';
import type { RendererBackend } from './gpuRenderer';
import { canDrawWarming, drawWarming, pipelinesBuilt } from './pipelineWarmup';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

interface BackendLike {
  createRenderPipeline(renderObject: unknown, promises: unknown[] | null): void;
}

/** A scene drawn as the game draws it: into a pass, with a shadow map, and through a pipeline to the canvas. */
async function setup(kind: RendererBackend = 'webgl') {
  const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: kind });
  made.push(() => releaseRenderer(renderer));
  renderer.shadowMap.enabled = true;
  renderer.info.autoReset = false;
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 2, 5);
  camera.lookAt(0, 0, 0);
  const sun = new DirectionalLight(0xffffff, 2);
  sun.position.set(3, 6, 2);
  sun.castShadow = true;
  const box = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0xff0000 }));
  box.castShadow = true;
  const ground = new Mesh(new PlaneGeometry(10, 10).rotateX(-Math.PI / 2), new MeshStandardMaterial());
  ground.receiveShadow = true;
  scene.add(sun, box, ground);
  const pipeline = new RenderPipeline(renderer, pass(scene, camera));
  made.push(() => pipeline.dispose());
  // Every pipeline three asks its backend for, and whether it asked the parallel way (with a list for the promise).
  const asked: ('parallel' | 'blocking')[] = [];
  const backend = renderer.backend as unknown as BackendLike;
  const own = backend.createRenderPipeline;
  backend.createRenderPipeline = function (this: unknown, renderObject, promises) {
    asked.push(promises === null ? 'blocking' : 'parallel');
    return own.call(this, renderObject, promises);
  };
  const draw = () => {
    advanceNodeFrame(renderer);
    pipeline.render();
  };
  /** How many draws the backend submitted in `draw()`: three counts only those whose pipeline was ready. */
  const drawsIn = (d = draw) => {
    renderer.info.reset();
    d();
    return drawCalls(renderer);
  };
  return { renderer, draw, drawsIn, asked };
}

describe('drawWarming', () => {
  it('asks for every pipeline of the scene pass, the shadow map and the output the parallel way', async () => {
    const { renderer, draw, asked } = await setup();
    expect(drawWarming(renderer, draw)).not.toBeNull();
    await pipelinesBuilt(renderer);
    // The box and the ground in the pass, the box in the shadow map, the output: at least four.
    expect(asked.length).toBeGreaterThanOrEqual(4);
    expect(asked.filter((a) => a === 'blocking')).toEqual([]);
  });

  it('leaves the next drawing nothing to build, and that drawing draws it all', async () => {
    const { renderer, draw, drawsIn, asked } = await setup();
    const plain = await setup();
    const all = plain.drawsIn(); // a plain drawing, built the blocking way: every draw
    const warming = drawsIn(() => void drawWarming(renderer, draw));
    // What waits for a pipeline is left out. Software WebGL (CI) can't compile in parallel: there each is ready at once.
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (gl.getExtension('KHR_parallel_shader_compile')) expect(warming).toBeLessThan(all);
    await pipelinesBuilt(renderer);
    const before = asked.length;
    expect(drawsIn()).toBe(all);
    expect(asked.length).toBe(before);
  });

  it('is needed: a plain first drawing builds them the blocking way', async () => {
    const { draw, asked } = await setup();
    draw();
    expect(asked.length).toBeGreaterThanOrEqual(4);
    expect(asked.every((a) => a === 'blocking')).toBe(true);
  });

  it('has what it needs in this version of three', async () => {
    const { renderer } = await setup();
    expect(canDrawWarming(renderer)).toBe(true);
  });
});

const adapter = async () => !!(await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter());

describe('on WebGPU', async () => {
  it.skipIf(!(await adapter()))('draws it all, built the parallel way, once they are built', async () => {
    const { renderer, draw, drawsIn, asked } = await setup('webgpu');
    const plain = await setup('webgpu');
    const all = plain.drawsIn();
    expect(plain.asked.every((a) => a === 'blocking')).toBe(true);
    expect(drawsIn(() => void drawWarming(renderer, draw))).toBeLessThan(all);
    await pipelinesBuilt(renderer);
    expect(drawsIn()).toBe(all);
    expect(asked.length).toBeGreaterThanOrEqual(4);
    expect(asked.filter((a) => a === 'blocking')).toEqual([]);
  });
});

describe('pipelinesBuilt', () => {
  it('does not wait for a pipeline released while it compiled, which the fallback never finishes', async () => {
    const { renderer, draw } = await setup();
    const scene = new Scene();
    const camera = new PerspectiveCamera(60, 1, 0.1, 50);
    camera.position.z = 3;
    const material = new MeshStandardMaterial({ color: 0x00ff00 });
    const mesh = new Mesh(new BoxGeometry(), material);
    scene.add(mesh);
    void drawWarming(renderer, () => {
      draw();
      renderer.render(scene, camera);
    });
    material.dispose(); // three releases its pipeline, and the fallback deletes the program being compiled
    const outcome = await Promise.race([
      pipelinesBuilt(renderer).then(() => 'built'),
      new Promise((r) => setTimeout(() => r('still waiting'), 5000)),
    ]);
    expect(outcome).toBe('built');
    // three polls that deleted program in every animation frame for good, and once the context is lost, it throws:
    // this renderer stays until the page goes (see docs/world.md, "Warm-up").
    made.splice(0);
  });
});
