// In headless Chrome, on three's WebGL 2 fallback: each leafy tree's own bend (treeShapes.ts `treeVariety`), as the game
// draws it on High: the tree material, a multisampled target, instanced meshes of many trees.
import {
  AmbientLight,
  BufferGeometry,
  Color,
  DataUtils,
  DirectionalLight,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PerspectiveCamera,
  Quaternion,
  RenderTarget,
  Scene,
  Vector3,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { farTreeGeometry, leafyTreeGeometry, setTreeSun, treeMaterial } from './treeShapes';

const SIZE = 256;
const LEAF = new Color('#4a6a30');
const NOON = new Vector3(0.5, 0.82, 0.3).normalize();

let renderer: WebGPURenderer;
const target = new RenderTarget(SIZE, SIZE, { samples: 4, type: HalfFloatType });

beforeAll(async () => {
  renderer = new WebGPURenderer({
    canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
    forceWebGL: true,
  });
  await renderer.init();
});
afterAll(async () => {
  target.dispose();
  await renderer.dispose();
});

/** A tree at `at`, turned `yaw` and scaled `scale`. */
const placed = (at: Vector3, yaw = 0.7, scale = 1) =>
  new Matrix4().compose(at, new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw), new Vector3(scale, scale, scale));

interface Shot {
  geometry: BufferGeometry;
  /** Instance matrices: the batch, in its order. */
  trees: Matrix4[];
  /** Where the batch's mesh stands (its own origin); the matrices are relative to it. */
  origin?: Vector3;
  eye: Vector3;
  at: Vector3;
  fov: number;
  season?: 'summer' | 'winter';
  /** Draw with a flat, even light: only the outline and coverage matter. */
  flat?: boolean;
}

/** Linear RGB of every pixel (rows from the bottom), drawn over black. */
async function shoot(s: Shot): Promise<Float32Array> {
  const scene = new Scene();
  scene.background = new Color(0, 0, 0);
  const look = treeMaterial(true);
  look.setSeason(s.season ?? 'summer');
  const mesh = new InstancedMesh(s.geometry, look.material, s.trees.length);
  mesh.instanceMatrix = new InstancedBufferAttribute(new Float32Array(s.trees.flatMap((m) => m.toArray())), 16);
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(s.trees.flatMap(() => [LEAF.r, LEAF.g, LEAF.b])), 3);
  mesh.count = s.trees.length;
  mesh.frustumCulled = false;
  if (s.origin) mesh.position.copy(s.origin);
  const sun = new DirectionalLight(0xffffff, s.flat ? 0 : 2.6);
  sun.position.copy(NOON).multiplyScalar(100);
  setTreeSun(NOON, new Color(1, 1, 1));
  scene.add(mesh, sun, sun.target, new AmbientLight(0xffffff, s.flat ? 3 : 0.6));
  const camera = new PerspectiveCamera(s.fov, 1, 0.2, 5000);
  camera.position.copy(s.eye);
  camera.lookAt(s.at);
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const half = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint16Array;
  const out = new Float32Array(SIZE * SIZE * 3);
  for (let i = 0, j = 0; i < half.length; i += 4, j += 3)
    for (let k = 0; k < 3; k++) out[j + k] = Math.max(0, DataUtils.fromHalfFloat(half[i + k]));
  look.material.dispose();
  return out;
}

const lit = (px: Float32Array, i: number) => px[i * 3] + px[i * 3 + 1] + px[i * 3 + 2] > 1e-4;

/** Pixels that are tree in one picture and sky in the other. */
function changed(a: Float32Array, b: Float32Array): number {
  let n = 0;
  for (let i = 0; i < SIZE * SIZE; i++) if (lit(a, i) !== lit(b, i)) n++;
  return n;
}

/** Trees parked far out of view, to fill the slots before the one looked at. */
const parked = (n: number) => Array.from({ length: n }, (_, i) => placed(new Vector3(9000 + i * 20, 0, 0)));

describe('each tree bent its own way', () => {
  // A far block is built again when a cell comes or goes, and its trees change their number in it.
  it.each([
    ['a hedge pollard', () => leafyTreeGeometry('pollard'), 4.5],
    ['a far oak', () => farTreeGeometry(true), 5.5],
  ] as const)('%s keeps its shape when its number in the batch changes', async (_, geometry, h) => {
    const g = geometry();
    const where = new Vector3(-3468.15, 26.7, -61066.9);
    const tree = placed(where);
    const view = { geometry: g, eye: where.clone().add(new Vector3(0, h, 40)), at: where.clone().add(new Vector3(0, h, 0)), fov: 20 };
    let worst = 0;
    const first = await shoot({ ...view, trees: [tree] });
    for (const before of [15, 45, 103]) worst = Math.max(worst, changed(first, await shoot({ ...view, trees: [...parked(before), tree] })));
    expect(worst, 'pixels that turned between tree and sky').toBe(0);
  });

  it('a tree keeps its shape in a batch with its own origin', async () => {
    const g = leafyTreeGeometry('pollard');
    const where = new Vector3(-3468.0, 26.7, -61067.0);
    const view = { geometry: g, eye: where.clone().add(new Vector3(0, 4.5, 40)), at: where.clone().add(new Vector3(0, 4.5, 0)), fov: 20 };
    const world = await shoot({ ...view, trees: [placed(where)] });
    const origin = new Vector3(-3500, 0, -61000);
    const local = await shoot({ ...view, origin, trees: [placed(where.clone().sub(origin))] });
    // The same tree, to within the rounding of its place: a pixel or two at its edge, not a new outline.
    expect(changed(world, local), 'pixels that turned between tree and sky').toBeLessThan(8);
  });

  it('two trees side by side are still bent differently', async () => {
    const g = leafyTreeGeometry('broadleaf');
    const view = { geometry: g, eye: new Vector3(0, 5.5, 45), at: new Vector3(0, 5.5, 0), fov: 20 };
    const a = await shoot({ ...view, trees: [placed(new Vector3(0, 0, 0))] });
    const moved = await shoot({
      ...view,
      trees: [placed(new Vector3(137, 0, -58))],
      eye: new Vector3(137, 5.5, -13),
      at: new Vector3(137, 5.5, -58),
    });
    expect(changed(a, moved), 'a tree elsewhere has another outline').toBeGreaterThan(50);
  });
});
