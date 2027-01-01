// In headless Chrome, on three's WebGL 2 fallback: each leafy tree's own bend (treeShapes.ts `treeVariety`), as the game
// draws it on High: the tree material, a multisampled target, instanced meshes of many trees.
import {
  AmbientLight,
  BufferGeometry,
  Color,
  DataUtils,
  DirectionalLight,
  Float32BufferAttribute,
  FrontSide,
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
import {
  farPoplarGeometry,
  farTreeGeometry,
  leafyShadowGeometry,
  leafyTreeGeometry,
  setTreeSun,
  TREE_VARIETY,
  treeMaterial,
} from './treeShapes';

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
  /** The bend to draw with, in place of TREE_VARIETY's. */
  variety?: Partial<typeof TREE_VARIETY>;
  /** With the round crowns' material (Low and Medium) in place of the leafy one. */
  round?: boolean;
  /** Draw front faces only. */
  frontOnly?: boolean;
}

/** Linear RGB of every pixel (rows from the bottom), drawn over black. */
async function shoot(s: Shot): Promise<Float32Array> {
  const scene = new Scene();
  scene.background = new Color(0, 0, 0);
  const keep = { ...TREE_VARIETY };
  Object.assign(TREE_VARIETY, s.variety ?? {});
  const look = treeMaterial(!s.round);
  look.setSeason(s.season ?? 'summer');
  if (s.frontOnly) look.material.side = FrontSide;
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
  // The shader is built at its first drawing, reading TREE_VARIETY then.
  Object.assign(TREE_VARIETY, keep);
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

/** Sky inside the outline: in each row, the unlit pixels between the first and last lit one. */
function holes(px: Float32Array): number {
  let n = 0;
  for (let y = 0; y < SIZE; y++) {
    let l = -1,
      r = -1;
    for (let x = 0; x < SIZE; x++)
      if (lit(px, y * SIZE + x)) {
        if (l < 0) l = x;
        r = x;
      }
    for (let x = l + 1; x < r; x++) if (!lit(px, y * SIZE + x)) n++;
  }
  return n;
}

/**
 * The closed pieces of a shape (its trunk, each ball), each a geometry of its own: triangles that share a corner are one
 * piece. A piece is round, so sky inside its outline is a gap; between two pieces it may be the shape's own hollow.
 */
function pieces(g: BufferGeometry): BufferGeometry[] {
  const p = g.getAttribute('position');
  const tris = p.count / 3;
  const up = Array.from({ length: tris }, (_, i) => i);
  const find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])));
  const firstAt = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(4)},${p.getY(i).toFixed(4)},${p.getZ(i).toFixed(4)}`;
    const t = Math.floor(i / 3);
    const other = firstAt.get(k);
    if (other === undefined) firstAt.set(k, t);
    else up[find(t)] = find(other);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tris; t++) {
    const root = find(t);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(t);
  }
  return [...groups.values()].map((ts) => {
    const out = new BufferGeometry();
    for (const [name, a] of Object.entries(g.attributes)) {
      const v = new Float32Array(ts.length * 3 * a.itemSize);
      ts.forEach((t, j) => {
        for (let c = 0; c < 3; c++) for (let e = 0; e < a.itemSize; e++) v[(j * 3 + c) * a.itemSize + e] = a.getComponent(t * 3 + c, e);
      });
      out.setAttribute(name, new Float32BufferAttribute(v, a.itemSize));
    }
    return out;
  });
}

describe('a bent shape of flat faces', () => {
  // The far shapes and the shadow shapes have a copy of each corner for every face, each with its face's normal.
  it.each([
    ['far oak', () => farTreeGeometry(true), 5.5, 14],
    ['far poplar', () => farPoplarGeometry(), 8.5, 20],
    ['oak shadow', () => leafyShadowGeometry('broadleaf'), 5.5, 14],
    ['poplar shadow', () => leafyShadowGeometry('poplar'), 8.5, 20],
    ['pollard shadow', () => leafyShadowGeometry('pollard'), 4.5, 9],
    ['apple shadow', () => leafyShadowGeometry('orchard'), 3, 7],
  ] as const)('the %s stays closed: no sky between its faces', async (_, geometry, h, tall) => {
    const parts = pieces(geometry());
    let worst = 0;
    for (const g of parts)
      for (let i = 0; i < 6; i++) {
        const where = new Vector3(-3468.15 + i * 37.3, 0, -61066.9 + i * 11.9);
        // Front faces only, as a shadow map draws its back faces only: a gap shows the sky through the shape.
        const px = await shoot({
          geometry: g,
          trees: [placed(where, i)],
          eye: where.clone().add(new Vector3(0, h, tall * 2.4)),
          at: where.clone().add(new Vector3(0, h, 0)),
          fov: 30,
          flat: true,
          frontOnly: true,
        });
        worst = Math.max(worst, holes(px));
      }
    expect(worst, 'sky pixels inside the outline').toBeLessThan(4);
  });
});

/** The highest row with any tree in it. */
function topRow(px: Float32Array): number {
  for (let y = SIZE - 1; y >= 0; y--) for (let x = 0; x < SIZE; x++) if (lit(px, y * SIZE + x)) return y;
  return -1;
}

describe('a tree taller or shorter than its shape', () => {
  it('by no more than TREE_VARIETY.height of its own height, however small it was placed', async () => {
    const g = leafyTreeGeometry('orchard');
    const scale = 0.58;
    // From the side, the ground at the bottom of the picture: a row is 2 cm.
    const view = (where: Vector3) => ({
      geometry: g,
      eye: where.clone().add(new Vector3(0, 2.56, 200)),
      at: where.clone().add(new Vector3(0, 2.56, 0)),
      fov: (2 * Math.atan(2.56 / 200) * 180) / Math.PI,
      flat: true,
    });
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < 24; i++) {
      const where = new Vector3(-8000 + i * 7.3, 0, 72111 + i * 3.1);
      const trees = [placed(where, i, scale)];
      const flat = topRow(await shoot({ ...view(where), trees, variety: { lean: 0, bulge: 0, height: 0 } }));
      const bent = topRow(await shoot({ ...view(where), trees, variety: { lean: 0, bulge: 0 } }));
      lo = Math.min(lo, bent / flat);
      hi = Math.max(hi, bent / flat);
    }
    const said = `height from ${lo.toFixed(3)} to ${hi.toFixed(3)} of the shape's`;
    expect(hi, said).toBeLessThan(1 + TREE_VARIETY.height + 0.01);
    expect(lo, said).toBeGreaterThan(1 - TREE_VARIETY.height - 0.01);
    // And it does vary.
    expect(hi - lo, said).toBeGreaterThan(TREE_VARIETY.height);
  });
});

/** The triangles of a shape that `keep` says yes to (by their first corner), as a geometry of their own. */
function part(g: BufferGeometry, keep: (crown: number, u: number, v: number) => boolean): BufferGeometry {
  const crown = g.getAttribute('crown');
  const uv = g.getAttribute('uv');
  const tris: number[] = [];
  for (let t = 0; t < crown.count / 3; t++) if (keep(crown.getX(t * 3), uv.getX(t * 3), uv.getY(t * 3))) tris.push(t);
  const out = new BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const v = new Float32Array(tris.length * 3 * a.itemSize);
    tris.forEach((t, j) => {
      for (let c = 0; c < 3; c++) for (let e = 0; e < a.itemSize; e++) v[(j * 3 + c) * a.itemSize + e] = a.getComponent(t * 3 + c, e);
    });
    out.setAttribute(name, new Float32BufferAttribute(v, a.itemSize));
  }
  return out;
}

const light = (px: Float32Array) => px.reduce((a, v) => a + v, 0);
const solid = (u: number, v: number) => u === 0.5 && v === 0.5;

describe('a leafy tree in winter', () => {
  const tree = leafyTreeGeometry('broadleaf');
  const view = { trees: [placed(new Vector3(0, 0, 0))], eye: new Vector3(0, 5.5, 32), at: new Vector3(0, 5.5, 0), fov: 30, flat: true };
  it('keeps about BARE_ALPHA of its crown and all of its bark, drawn as the game draws it', async () => {
    const leaves = part(tree, (c) => c === 1);
    const bark = part(tree, (c) => c === 0);
    const crown = light(await shoot({ ...view, geometry: leaves, season: 'winter' })) / light(await shoot({ ...view, geometry: leaves }));
    const wood = light(await shoot({ ...view, geometry: bark, season: 'winter' })) / light(await shoot({ ...view, geometry: bark }));
    const said = `winter against summer: crown ${crown.toFixed(3)}, bark ${wood.toFixed(3)}`;
    // The bare crown keeps 0.38 of its samples (treeShapes.ts), the bark all of them.
    expect(crown, said).toBeGreaterThan(0.25);
    expect(crown, said).toBeLessThan(0.5);
    expect(wood, said).toBeGreaterThan(0.97);
    expect(wood, said).toBeLessThan(1.03);
  });
});

describe('the leaf mask on solid parts', () => {
  // Bark and the dark cores carry uv (0.5, 0.5), where `leafMask` must be 1: the leafy material draws them as whole as
  // the round one, which has no mask.
  it.each([
    ['bark', (c: number, u: number, v: number) => c === 0 && solid(u, v)],
    ['cores', (c: number, u: number, v: number) => c === 1 && solid(u, v)],
  ] as const)('%s: drawn whole', async (_, keep) => {
    const g = part(leafyTreeGeometry('broadleaf'), keep);
    const unbent = { lean: 0, height: 0, bulge: 0 };
    const view = { trees: [placed(new Vector3(0, 0, 0))], eye: new Vector3(0, 5, 14), at: new Vector3(0, 5, 0), fov: 50 };
    const leafy = await shoot({
      ...view,
      geometry: g,
      flat: true,
      variety: unbent,
    });
    const round = await shoot({
      ...view,
      geometry: g,
      flat: true,
      round: true,
    });
    let n = 0;
    for (let i = 0; i < SIZE * SIZE; i++) if (lit(round, i)) n++;
    expect(n, 'pixels of the part').toBeGreaterThan(500);
    expect(changed(leafy, round), 'pixels one draws and the other does not').toBeLessThan(n * 0.002 + 2);
  });
});
