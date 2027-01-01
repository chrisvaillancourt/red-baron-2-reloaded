// In headless Chrome, on three's WebGL 2 fallback: see-through things and edges average as they look (sceneEncoding.ts).
import { ACESFilmicToneMapping, Color, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { linearToDisplay } from '../sky';
import { PostFx } from './postFx';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

/** The display value (0 to 1) of a flat picture: `dark` at `opacity` in front of `bright`, both linear greys. */
async function shown(dark: number, bright: number, opacity: number, compileFirst = false): Promise<number> {
  const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  renderer.toneMapping = ACESFilmicToneMapping;
  const post = new PostFx({ effects: false, bloom: false, bloomStrength: 0, bloomThreshold: 1, vignette: 0, grain: 0 });
  made.push(() => (post.dispose(), releaseRenderer(renderer)));
  const plane = (c: number, z: number, o: number) => {
    const m = new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial({ color: new Color(c, c, c), transparent: o < 1, opacity: o }));
    m.position.z = z;
    return m;
  };
  const scene = new Scene().add(plane(bright, 0, 1), plane(dark, 0.5, opacity));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  if (compileFirst) await post.compile(renderer, scene, camera);
  post.render(renderer, scene, camera, 0);
  const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  const px = new Uint8Array(4);
  gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px[1] / 255;
}
const display = (c: number) => linearToDisplay([c, c, c], 1)[1];

describe('PostFx', () => {
  it('shows an opaque color as the tone map alone would', async () => {
    for (const c of [0.02, 0.3, 1]) expect(Math.abs((await shown(c, 1, 1)) - display(c))).toBeLessThan(0.01);
  });

  it('shows half a dark thing over a bright one halfway between how the two look', async () => {
    const halfway = (display(0.02) + display(1)) / 2;
    expect(Math.abs((await shown(0.02, 1, 0.5)) - halfway)).toBeLessThan(0.04);
    expect(Math.abs((await shown(0.02, 1, 0.5, true)) - halfway)).toBeLessThan(0.04); // the pipelines built ahead are the same
  });
});
