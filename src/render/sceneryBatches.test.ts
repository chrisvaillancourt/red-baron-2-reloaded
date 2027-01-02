import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Frustum,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  OctahedronGeometry,
  PerspectiveCamera,
  Scene,
  StaticDrawUsage,
  Vector3,
} from 'three';
import { SHADOW_ONLY_LAYER, SceneryBatches, type SceneryCell } from './sceneryBatches';
import { drawEverythingOnce, SMALL_BATCH } from './prewarm';

const SIZE = 500;

/** A cell of `n` unit objects per kind scattered over its square, standing at height `y`. */
function cell(ix: number, iz: number, counts: number[], y = 40): SceneryCell {
  const kinds = counts.map((n, k) => {
    const m = new Float32Array(n * 16);
    const c = new Float32Array(n * 3).fill(0.5);
    const t = new Matrix4();
    for (let i = 0; i < n; i++) {
      const x = ix * SIZE + ((i * 37 + k * 11) % SIZE);
      const z = iz * SIZE + ((i * 91 + k * 7) % SIZE);
      t.makeTranslation(x, y, z).toArray(m, i * 16);
    }
    return { m, c, n };
  });
  return { key: `${ix},${iz}`, cx: (ix + 0.5) * SIZE, cz: (iz + 0.5) * SIZE, kinds };
}

const NEAR = new BoxGeometry(1, 8, 1);
const FAR = new OctahedronGeometry(4);
const STUB = new BoxGeometry(0.5, 1, 0.5);

function batches() {
  return new SceneryBatches(new MeshStandardMaterial({ vertexColors: true }), {
    nearDistance: 1300,
    farBlock: 1000,
    kinds: [
      { near: { geometry: NEAR, receiveShadow: true }, far: { geometry: FAR, receiveShadow: false } },
      { near: { geometry: STUB, receiveShadow: true }, far: null },
    ],
  });
}

const drawn = (b: SceneryBatches) =>
  b.group.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh && o.visible && o.count > 0);

describe('SceneryBatches', () => {
  it('uploads a cell once and keeps using its own arrays, however often the camera moves', () => {
    const b = batches();
    const c = cell(0, 0, [50, 10]);
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 3000 });
    b.add(c);
    const first = drawn(b);
    expect(first).toHaveLength(2);
    for (let x = -4000; x <= 4000; x += 50) b.view({ x, z: 250, lift: 0, drawRadius: 3000 });
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 3000 });
    const now = drawn(b);
    expect(now).toEqual(first);
    for (const m of now) {
      expect(c.kinds.some((k) => k.m === m.instanceMatrix.array && k.c === m.instanceColor?.array)).toBe(true);
      expect(m.instanceMatrix.usage).toBe(StaticDrawUsage);
      expect(m.instanceMatrix.version).toBe(0);
      expect(m.instanceColor!.version).toBe(0);
    }
  });

  it('leaves a cell behind the camera out of the draw, by three’s own frustum test', () => {
    const scene = new Scene();
    const b = batches();
    scene.add(b.group);
    b.add(cell(0, 4, [50, 10])); // ahead: the camera looks toward +z
    b.add(cell(0, -5, [50, 10])); // behind
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 5000 });
    const cam = new PerspectiveCamera(60, 1.6, 0.2, 20_000);
    cam.position.set(250, 60, 250);
    cam.lookAt(250, 60, 5000);
    scene.updateMatrixWorld();
    cam.updateMatrixWorld();
    const f = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const ahead = drawn(b).filter((m) => m.boundingSphere!.center.z > 250);
    const behind = drawn(b).filter((m) => m.boundingSphere!.center.z < 250);
    expect(ahead.length).toBeGreaterThan(0);
    expect(behind.length).toBeGreaterThan(0);
    expect(ahead.every((m) => m.frustumCulled && f.intersectsObject(m))).toBe(true);
    expect(behind.some((m) => !m.frustumCulled || f.intersectsObject(m))).toBe(false);
  });

  it('holds every object inside the cell’s bounding sphere', () => {
    const b = batches();
    const c = cell(3, -2, [80, 0], 120);
    b.add(c);
    const p = new Vector3();
    for (const m of b.group.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh && o.count > 0)) {
      const s = m.boundingSphere!;
      for (let i = 0; i < m.count; i++) {
        p.fromArray(m.instanceMatrix.array, i * 16 + 12);
        expect(s.distanceToPoint(p)).toBeLessThanOrEqual(-4); // a whole far shape fits
      }
    }
  });

  it('switches to the far shape past the near distance, except for kinds without one', () => {
    const b = batches();
    b.add(cell(0, 0, [20, 20])); // centre (250, 250)
    const shapes = () => drawn(b).map((m) => [m.geometry, m.receiveShadow]);
    b.view({ x: 250 - 1299, z: 250, lift: 0, drawRadius: 3000 });
    expect(shapes()).toEqual([
      [NEAR, true],
      [STUB, true],
    ]);
    b.view({ x: 250 - 1301, z: 250, lift: 0, drawRadius: 3000 });
    expect(shapes()).toEqual([
      [FAR, false],
      [STUB, true],
    ]);
    // Height counts as distance.
    b.view({ x: 250, z: 250, lift: 1301, drawRadius: 3000 });
    expect(shapes()[0]).toEqual([FAR, false]);
    // Beyond the draw radius, nothing.
    b.view({ x: 250 + 3001, z: 250, lift: 0, drawRadius: 3000 });
    expect(drawn(b)).toHaveLength(0);
  });

  it('draws far cells of one square together, and makes that mesh again only when they change', () => {
    const b = batches();
    const v = { x: -2000, z: 250, lift: 0, drawRadius: 5000 };
    b.view(v);
    for (const [ix, iz] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 0],
    ])
      b.add(cell(ix, iz, [10, 3]));
    const far = () => drawn(b).filter((m) => m.name.startsWith('far'));
    // Two squares, each with the far crown and the stub.
    expect(far().map((m) => [m.geometry, m.count])).toEqual([
      [FAR, 40],
      [STUB, 12],
      [FAR, 10],
      [STUB, 3],
    ]);
    expect(drawn(b)).toHaveLength(4);
    const first = far();
    for (let i = 0; i < 20; i++) b.view({ ...v, x: v.x + i });
    expect(far()).toEqual(first);
    // A cell of the first square comes near: only that square is made again.
    b.view({ ...v, x: 250 - 1200 });
    const now = far();
    expect(now).not.toContain(first[0]);
    expect(now).toContain(first[2]);
    expect(b.shownCount).toBe(5 * 13);
  });

  it('draws a newly added cell at once, in the shape the last view calls for', () => {
    const b = batches();
    b.view({ x: 0, z: 0, lift: 0, drawRadius: 3000 });
    b.add(cell(4, 0, [5, 0]));
    expect(drawn(b).map((m) => m.geometry)).toEqual([FAR]);
    b.add(cell(9, 0, [5, 0]));
    expect(drawn(b)).toHaveLength(1);
  });

  it('frees the GPU buffers of a cell taken away, and everything on dispose', () => {
    const b = batches();
    b.add(cell(0, 0, [5, 5]));
    b.add(cell(1, 0, [5, 5]));
    const freed: string[] = [];
    for (const m of b.group.children) m.addEventListener('dispose', () => freed.push(m.name));
    const gone = b.group.children.filter((m) => m.name.startsWith('0,0'));
    b.remove('0,0');
    expect(freed.sort()).toEqual(gone.map((m) => m.name).sort());
    expect(gone.every((m) => m.parent === null)).toBe(true);
    expect(b.has('0,0')).toBe(false);
    b.dispose();
    expect(b.group.children).toHaveLength(0);
    expect(freed.length).toBeGreaterThan(gone.length + 1);
  });

  it('keeps each far object with its own colour when it draws cells together', () => {
    const b = batches();
    b.view({ x: -2000, z: 250, lift: 0, drawRadius: 5000 });
    // Each object's colour says where it stands, and the two cells have different counts.
    const painted = (ix: number, counts: number[]) => {
      const c = cell(ix, 0, counts);
      for (const k of c.kinds)
        for (let i = 0; i < k.n; i++) {
          k.c[i * 3] = k.m[i * 16 + 12] / 1000;
          k.c[i * 3 + 1] = k.m[i * 16 + 14] / 1000;
          k.c[i * 3 + 2] = ix;
        }
      return c;
    };
    b.add(painted(0, [7, 2]));
    b.add(painted(1, [12, 5]));
    const far = drawn(b).filter((m) => m.name.startsWith('far'));
    expect(far.map((m) => m.count)).toEqual([19, 7]);
    for (const m of far) {
      const mat = m.instanceMatrix.array;
      const col = m.instanceColor!.array;
      for (let i = 0; i < m.count; i++) {
        expect(col[i * 3]).toBeCloseTo(mat[i * 16 + 12] / 1000, 6);
        expect(col[i * 3 + 1]).toBeCloseTo(mat[i * 16 + 14] / 1000, 6);
        expect(col[i * 3 + 2]).toBe(Math.floor(mat[i * 16 + 12] / SIZE));
      }
    }
  });

  it('leaves the far squares alone when a cell that was not far goes', () => {
    const b = batches();
    b.view({ x: -600, z: 250, lift: 0, drawRadius: 5000 });
    b.add(cell(0, 0, [10, 3])); // near, 850 m away
    b.add(cell(1, 0, [10, 3])); // far, 1,350 m away, in the same square
    const far = () => drawn(b).filter((m) => m.name.startsWith('far'));
    const before = far();
    expect(before).toHaveLength(2);
    b.remove('0,0');
    const after = far();
    expect(after).toHaveLength(2);
    expect(
      after.every((m, i) => m === before[i]),
      'the same meshes',
    ).toBe(true);
    // A far cell going still makes its square again.
    b.remove('1,0');
    expect(far()).toHaveLength(0);
  });

  it('warms up with its stand-ins alone, not the hidden meshes of every cell', () => {
    const scene = new Scene();
    const b = batches();
    scene.add(b.group);
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 20_000 });
    b.add(cell(0, 0, [10, 3])); // near
    b.add(cell(4, 0, [10, 3])); // far: its own meshes are hidden
    const hidden = b.group.children.filter((o) => !o.visible && o.name !== 'stand-in');
    expect(hidden).toHaveLength(2);
    let during: string[] = [];
    drawEverythingOnce(scene, new Group(), () => {
      during = b.group.children.filter((o) => o.visible).map((o) => o.name);
    });
    expect(during.filter((n) => n === 'stand-in')).toHaveLength(6); // three shapes, small and large
    for (const h of hidden) expect(during).not.toContain(h.name);
  });

  it('keeps hidden, empty stand-ins of every shape for shader warm-up, small and large', () => {
    const b = batches();
    const standIns = b.group.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh && !o.visible);
    const shapes = [
      [NEAR, true],
      [FAR, false],
      [STUB, true],
    ] as const;
    expect(standIns.map((m) => [m.geometry, m.receiveShadow, m.instanceMatrix.count > SMALL_BATCH, m.count, !!m.instanceColor])).toEqual(
      shapes.flatMap(([g, shadow]) => [
        [g, shadow, false, 0, true],
        [g, shadow, true, 0, true],
      ]),
    );
  });
});

describe('SceneryBatches shadow stand-ins', () => {
  const SHADOW = new BoxGeometry(0.8, 7, 0.8);
  function withShadow() {
    return new SceneryBatches(new MeshStandardMaterial({ vertexColors: true }), {
      nearDistance: 1300,
      farBlock: 1000,
      kinds: [
        {
          near: { geometry: NEAR, receiveShadow: true },
          far: { geometry: FAR, receiveShadow: false },
          shadow: { geometry: SHADOW, receiveShadow: false },
        },
        { near: { geometry: STUB, receiveShadow: true }, far: null },
      ],
    });
  }
  const meshes = (b: SceneryBatches) =>
    b.group.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh && o.name !== 'stand-in');

  it('casts a near cell through a simpler shape that only the shadow cameras see, drawn from the same buffers', () => {
    const b = withShadow();
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 3000 });
    b.add(cell(0, 0, [50, 10]));
    const all = meshes(b);
    const proxy = all.find((m) => m.geometry === SHADOW)!;
    const near = all.find((m) => m.geometry === NEAR)!;
    expect(proxy.visible && near.visible).toBe(true);
    expect(proxy.instanceMatrix).toBe(near.instanceMatrix);
    expect(proxy.instanceColor).toBe(near.instanceColor);
    expect(proxy.count).toBe(50);
    expect(near.userData.castsThroughProxy).toBe(true);
    // Not on the main camera's layer; on the one the sun's shadow cameras add.
    const cam = new PerspectiveCamera();
    expect(proxy.layers.test(cam.layers)).toBe(false);
    cam.layers.enable(SHADOW_ONLY_LAYER);
    expect(proxy.layers.test(cam.layers)).toBe(true);
    // A kind without a shadow shape casts itself.
    expect(all.find((m) => m.geometry === STUB)!.userData.castsThroughProxy).toBeUndefined();
  });

  it('keeps casting through the shadow shape when a kind keeps its near shape far', () => {
    // A hedge pollard: no far shape, so its far block draws the near one, whose leaf cards cast uncut.
    const b = new SceneryBatches(new MeshStandardMaterial({ vertexColors: true }), {
      nearDistance: 1300,
      farBlock: 1000,
      kinds: [{ near: { geometry: STUB, receiveShadow: true }, far: null, shadow: { geometry: SHADOW, receiveShadow: false } }],
    });
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 3000 });
    b.add(cell(0, 0, [20]));
    b.view({ x: 2250, z: 250, lift: 0, drawRadius: 3000 });
    const far = meshes(b).filter((m) => m.name.startsWith('far '));
    const drawnFar = far.find((m) => m.geometry === STUB)!;
    const proxy = far.find((m) => m.geometry === SHADOW)!;
    expect(proxy, 'a shadow shape in the far block').toBeDefined();
    expect(drawnFar.userData.castsThroughProxy).toBe(true);
    expect(proxy.instanceMatrix).toBe(drawnFar.instanceMatrix);
    expect(proxy.count).toBe(20);
    expect(proxy.layers.mask).toBe(1 << SHADOW_ONLY_LAYER);
    b.remove('0,0');
    expect(meshes(b).filter((m) => m.geometry === SHADOW)).toHaveLength(0);
  });

  it('hides the stand-in with its cell when the cell goes far, and frees it with the cell', () => {
    const b = withShadow();
    b.view({ x: 250, z: 250, lift: 0, drawRadius: 3000 });
    b.add(cell(0, 0, [50, 10]));
    b.view({ x: 2250, z: 250, lift: 0, drawRadius: 3000 });
    expect(meshes(b).filter((m) => m.geometry === SHADOW && m.visible)).toHaveLength(0);
    b.remove('0,0');
    expect(meshes(b).filter((m) => m.geometry === SHADOW)).toHaveLength(0);
  });
});
