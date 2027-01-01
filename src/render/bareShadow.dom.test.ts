import { Color, Float32BufferAttribute, IcosahedronGeometry, Mesh, OrthographicCamera, RenderTarget, Scene, Vector3 } from 'three';
import { uniform } from 'three/tsl';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { expect, it } from 'vitest';
import { BARE_SHADOW, bareShadowMask } from './treeShapes';

const SIZE = 128;
/** Metres a texel of the map covers: the near maps have 0.11 to 0.43 m, the far ones more. */
const TEXEL = 0.4;

it('a bare crown casts the same thin shadow on the same ground however far the shadow map has moved', async () => {
  const renderer = new WebGPURenderer({
    canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
    forceWebGL: true,
  });
  await renderer.init();
  const crown = new IcosahedronGeometry(16, 2);
  crown.setAttribute('crown', new Float32BufferAttribute(new Float32Array(crown.getAttribute('position').count).fill(1), 1));
  const material = new MeshBasicNodeMaterial({ color: 0xffffff });
  material.maskNode = bareShadowMask(uniform(1));
  const scene = new Scene();
  scene.background = new Color(0, 0, 0);
  const at = new Vector3(-27_400, 30, 16_300);
  const tree = new Mesh(crown, material);
  tree.position.copy(at);
  scene.add(tree);
  // A shadow camera: orthographic, looking down from the sun.
  const half = (SIZE * TEXEL) / 2;
  const camera = new OrthographicCamera(-half, half, half, -half, 1, 1000);
  camera.position.copy(at).add(new Vector3(300, 250, 120));
  camera.lookAt(at);
  camera.updateMatrixWorld();
  const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const start = camera.position.clone();
  const target = new RenderTarget(SIZE, SIZE);
  const draw = async (dx: number, dy: number) => {
    camera.position
      .copy(start)
      .addScaledVector(right, dx * TEXEL)
      .addScaledVector(up, dy * TEXEL);
    camera.updateMatrixWorld();
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint8Array;
    return (x: number, y: number) => px[(y * SIZE + x) * 4] > 127;
  };
  const first = await draw(0, 0);
  for (const [dx, dy] of [
    [1, 0],
    [7, -4],
    [-12, 9],
  ]) {
    const moved = await draw(dx, dy);
    let cast = 0;
    let inside = 0;
    let changed = 0;
    // The disc of the crown, left alone at its rim, and read at the same ground texel in both maps.
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        if (Math.hypot(x - SIZE / 2, y - SIZE / 2) > 30) continue;
        inside++;
        const was = first(x, y);
        if (was) cast++;
        if (was !== moved(x - dx, y - dy)) changed++;
      }
    expect(cast / inside).toBeGreaterThan(BARE_SHADOW - 0.06);
    expect(cast / inside).toBeLessThan(BARE_SHADOW + 0.06);
    expect(changed / inside).toBeLessThan(0.05);
  }
  target.dispose();
  await renderer.dispose();
});
