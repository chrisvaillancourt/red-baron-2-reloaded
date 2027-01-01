// In headless Chrome, on three's WebGL 2 fallback: what settle() changes in three's refresh of an object, and that a
// renderGroup uniform still reaches a settled material.
import { Color, DataTexture, Mesh, OrthographicCamera, PlaneGeometry, Scene, type Material } from 'three';
import { renderGroup, texture, uniform } from 'three/tsl';
import { MeshBasicNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { advanceNodeFrame, createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { settle } from './settled';

const FULL = 2; // RenderObjectRefreshType.FULL
const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

interface RenderObjectLike {
  material: Material;
}
type NeedsRefresh = (renderObject: RenderObjectLike) => number;

async function setup(settled: boolean) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  const tint = uniform(new Color(1, 0, 0)).setGroup(renderGroup);
  const material = new MeshBasicNodeMaterial();
  material.colorNode = tint;
  if (settled) settle(material);
  const mesh = new Mesh(new PlaneGeometry(4, 4), material);
  const scene = new Scene().add(mesh);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  // Record what three decided for the mesh in each drawing.
  const nodes = (renderer as unknown as { _nodes: { needsRefresh: NeedsRefresh } })._nodes;
  const decided: number[] = [];
  const inner = nodes.needsRefresh;
  nodes.needsRefresh = function (this: unknown, ro: RenderObjectLike) {
    const r = inner.call(this, ro);
    if (ro.material === material) decided.push(r);
    return r;
  };
  const draw = () => {
    advanceNodeFrame(renderer);
    renderer.render(scene, camera);
  };
  return { renderer, mesh, material, tint, draw, decided };
}

function centre(renderer: WebGPURenderer): number[] {
  const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  const px = new Uint8Array(4);
  gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return Array.from(px.subarray(0, 3));
}

describe('settle', () => {
  it('lets three skip the full refresh of a node material object that has not changed', async () => {
    const { draw, decided } = await setup(true);
    for (let i = 0; i < 4; i++) draw();
    expect(decided[0]).toBe(FULL); // the first drawing builds it
    expect(decided.slice(1).every((r) => r !== FULL)).toBe(true);
  });

  it('is needed: without it three refreshes that object fully in every drawing', async () => {
    const { draw, decided } = await setup(false);
    for (let i = 0; i < 4; i++) draw();
    expect(decided.every((r) => r === FULL)).toBe(true);
  });

  it('still refreshes fully when the object moves', async () => {
    const { draw, decided, mesh } = await setup(true);
    draw();
    draw();
    mesh.position.x += 0.01;
    mesh.updateMatrixWorld();
    draw();
    expect(decided[2]).toBe(FULL);
  });

  it('still brings a texture repainted or swapped to the picture', async () => {
    const { renderer, draw, material } = await setup(true);
    const red = new DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
    red.needsUpdate = true;
    const tex = texture(red);
    material.colorNode = tex;
    material.needsUpdate = true;
    for (let i = 0; i < 3; i++) draw();
    expect(centre(renderer)).toEqual([255, 0, 0]);
    red.image.data!.set([0, 255, 0, 255]);
    red.needsUpdate = true;
    draw();
    expect(centre(renderer)).toEqual([0, 255, 0]);
    const blue = new DataTexture(new Uint8Array([0, 0, 255, 255]), 1, 1);
    blue.needsUpdate = true;
    tex.value = blue;
    draw();
    expect(centre(renderer)).toEqual([0, 0, 255]);
  });

  it('still brings a renderGroup uniform that changed to the picture', async () => {
    const { renderer, draw, tint } = await setup(true);
    for (let i = 0; i < 3; i++) draw();
    expect(centre(renderer)).toEqual([255, 0, 0]);
    tint.value.setRGB(0, 0, 1);
    draw();
    expect(centre(renderer)).toEqual([0, 0, 255]);
  });
});
