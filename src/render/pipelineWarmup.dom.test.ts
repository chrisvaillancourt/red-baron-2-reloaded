// In headless Chrome, on three's WebGL 2 fallback: warm-up drawings ask for every pipeline the parallel way, and the
// drawing after them uses exactly those (docs/world.md, "Warm-up").
import { BoxGeometry, DirectionalLight, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import { pass } from 'three/tsl';
import { RenderPipeline } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { advanceNodeFrame, createGpuRenderer, releaseRenderer } from './gpuRenderer';
import { canDrawWarming, drawWarming, pipelinesBuilt } from './pipelineWarmup';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

interface BackendLike {
  createRenderPipeline(renderObject: unknown, promises: unknown[] | null): void;
}

/** A scene drawn as the game draws it: into a pass, with a shadow map, and through a pipeline to the canvas. */
async function setup() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  renderer.shadowMap.enabled = true;
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 2, 5);
  camera.lookAt(0, 0, 0);
  const sun = new DirectionalLight(0xffffff, 2);
  sun.position.set(3, 6, 2);
  sun.castShadow = true;
  const box = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 0xff0000 }));
  box.castShadow = true;
  let draws = 0;
  box.onBeforeRender = () => draws++;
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
  return { renderer, draw, asked, draws: () => draws };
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

  it('leaves the next drawing nothing to build, and that drawing draws', async () => {
    const { renderer, draw, asked, draws } = await setup();
    void drawWarming(renderer, draw);
    await pipelinesBuilt(renderer);
    const before = asked.length;
    const drawnBefore = draws();
    draw();
    expect(asked.length).toBe(before);
    expect(draws()).toBeGreaterThan(drawnBefore);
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
