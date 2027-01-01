// In headless Chrome, on three's WebGL 2 fallback: a terrain chunk swapped in is painted over the one it replaces.
import { DataTexture, Group, Mesh, PerspectiveCamera, PlaneGeometry, Vector4 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { createTerrainNodeMaterial } from './terrainNodeMaterial';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

/** A flat chunk `side` metres across with its corner at (x, z), as the terrain system places one. */
function chunk(x: number, z: number, side: number): Mesh {
  const geometry = new PlaneGeometry(side, side, 2, 2).rotateX(-Math.PI / 2).translate(side / 2, 0, side / 2);
  geometry.computeBoundingBox();
  const m = new Mesh(geometry);
  m.position.set(x, 0, z);
  m.updateMatrix();
  return m;
}

describe('the painted ground', () => {
  it('repaints the land under a chunk that is swapped in', async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
    const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
    made.push(() => releaseRenderer(renderer));
    const pixel = () => Object.assign(new DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true });
    const { painted } = createTerrainNodeMaterial({
      mask: pixel(),
      maskRect: new Vector4(0, 0, 1, 1),
      grain: pixel(),
      ground: 'painted',
      painted: { size: 64, levels: 3 },
    });
    const ground = painted!;
    made.push(() => ground.dispose());
    const camera = new PerspectiveCamera(60, 1, 0.5, 1000);
    camera.position.set(0, 20, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const chunks = new Group();
    chunks.add(chunk(-64, -64, 128));
    // Everything painted, then nothing changes: nothing more to paint.
    ground.update(renderer, camera, chunks, Infinity);
    ground.update(renderer, camera, chunks, 0);
    expect(ground.idle).toBe(true);
    // A finer chunk replaces part of it: that land is stale until repainted.
    chunks.add(chunk(-32, -32, 64));
    ground.update(renderer, camera, chunks, 0);
    expect(ground.idle).toBe(false);
    expect(ground.stats().pendingTexels).toBeGreaterThan(0);
  });
});
