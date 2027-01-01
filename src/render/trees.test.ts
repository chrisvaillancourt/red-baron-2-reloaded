/**
 * What the tree layer draws, seen through three's own frustum test. Vitest runs in node without a
 * Worker, so cells are built on the main thread.
 */
import { describe, expect, it } from 'vitest';
import { Frustum, InstancedMesh, Matrix4, PerspectiveCamera, Scene, Vector3 } from 'three';
import { terrainHeightAt } from '../world/terrain';
import { QUALITY } from './quality';
import { buildTreeCell, CELL, KIND_STUMP, KINDS } from './treeCells';
import { TreeLayer } from './trees';

const DATE = '1917-06-01';

function settle(tr: TreeLayer, cam: Vector3): void {
  for (let f = 0; f < 400 && (f === 0 || tr.pendingCount > 0); f++) tr.update(cam);
}

/** The meshes that would draw something, before frustum culling. */
function drawn(tr: TreeLayer): InstancedMesh[] {
  const out: InstancedMesh[] = [];
  const walk = (o: { visible: boolean; children: unknown[] }) => {
    if (!o.visible) return;
    if (o instanceof InstancedMesh && o.count > 0) out.push(o);
    for (const c of o.children) walk(c as typeof o);
  };
  walk(tr.group);
  return out;
}

const total = (ms: InstancedMesh[]) => ms.reduce((n, m) => n + m.count, 0);

/** Camera at (x, agl above ground, z), looking along +x. */
function camera(x: number, agl: number, z: number) {
  const pos = new Vector3(x, terrainHeightAt(x, z) + agl, z);
  const cam = new PerspectiveCamera(60, 1.7, 0.2, 20_000);
  cam.position.copy(pos);
  cam.lookAt(pos.x + 1000, pos.y - 60, pos.z);
  cam.updateMatrixWorld();
  return { pos, cam, agl };
}

describe('TreeLayer', () => {
  const q = { ...QUALITY.low };
  // Woods west of Arras on Low: 1,800 m radius.
  const { pos, cam } = camera(0, 60, 0);

  it('draws the trees of every cell in range, as the cells hold them', () => {
    const tr = new TreeLayer(DATE, q);
    settle(tr, pos);
    const agl = pos.y - terrainHeightAt(pos.x, pos.z);
    const R = agl > 2500 ? q.treeRadius / 2 : q.treeRadius;
    let expected = 0;
    const cx = Math.floor(pos.x / CELL),
      cz = Math.floor(pos.z / CELL);
    const rc = Math.ceil(q.treeRadius / CELL);
    for (let i = -rc; i <= rc; i++)
      for (let j = -rc; j <= rc; j++) {
        const x = (cx + i + 0.5) * CELL,
          z = (cz + j + 0.5) * CELL;
        if (Math.hypot(x - pos.x, z - pos.z, Math.max(0, agl - 50)) > R + CELL) continue;
        const c = buildTreeCell(cx + i, cz + j, DATE, 'summer', q.treeDensity);
        for (let k = 0; k < KINDS; k++) expected += c.kinds[k].n;
      }
    expect(expected).toBeGreaterThan(1000);
    expect(total(drawn(tr))).toBe(expected);
    tr.dispose();
  });

  it('leaves the cells behind the camera to three’s frustum test', () => {
    const tr = new TreeLayer(DATE, q);
    settle(tr, pos);
    const scene = new Scene().add(tr.group);
    scene.updateMatrixWorld();
    const f = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const ms = drawn(tr);
    const seen = ms.filter((m) => !m.frustumCulled || f.intersectsObject(m));
    expect(seen.length).toBeGreaterThan(0);
    // Looking east: most of the trees around are behind or beside the camera.
    expect(total(seen)).toBeLessThan(total(ms) * 0.6);
    tr.dispose();
  });

  it('uploads a cell once however the camera moves', () => {
    const tr = new TreeLayer(DATE, q);
    settle(tr, pos);
    // A cell's own meshes; far cells are drawn in shared squares, made again when one of their cells changes.
    const first = new Map(
      drawn(tr)
        .filter((m) => !m.name.startsWith('far'))
        .map((m) => [m.name, m]),
    );
    expect(first.size).toBeGreaterThan(3);
    const p = pos.clone();
    for (let i = 0; i < 40; i++) {
      p.x += 7;
      p.z += (i % 2) * 11;
      tr.update(p);
    }
    settle(tr, pos);
    for (const m of drawn(tr)) {
      expect(m.instanceMatrix.version).toBe(0);
      expect(m.instanceColor?.version ?? 0).toBe(0);
      if (first.has(m.name)) expect(first.get(m.name)).toBe(m);
    }
    tr.dispose();
  });

  it('draws far cells with the simple crown, and stumps always as stumps', () => {
    const tr = new TreeLayer(DATE, q);
    settle(tr, pos);
    const nearGeo: unknown[] = [];
    const farGeo = new Set<unknown>();
    const cellDistance = (x: number, z: number) =>
      Math.hypot((Math.floor(x / CELL) + 0.5) * CELL - pos.x, (Math.floor(z / CELL) + 0.5) * CELL - pos.z);
    const p = new Vector3();
    for (const m of drawn(tr)) {
      const far = m.name.startsWith('far');
      for (let i = 0; i < m.count; i++) {
        p.fromArray(m.instanceMatrix.array, i * 16 + 12);
        // Poplars stand 9 m off their road, which may lie in the next cell.
        const edge = (v: number) => Math.abs(v - Math.round(v / CELL) * CELL) < 10;
        if (edge(p.x) || edge(p.z)) continue;
        expect(cellDistance(p.x, p.z) < 1300).toBe(!far);
      }
      if (far) farGeo.add(m.geometry);
      else {
        const k = Number(m.name.split(':')[1]);
        nearGeo[k] ??= m.geometry;
        expect(m.geometry).toBe(nearGeo[k]);
        expect(m.receiveShadow).toBe(true);
      }
    }
    // Far: the one simple crown, without shadows, and the stumps as they are.
    expect(nearGeo.filter(Boolean).length).toBeGreaterThan(1);
    for (const m of drawn(tr).filter((x) => x.name.startsWith('far'))) {
      if (m.geometry === nearGeo[KIND_STUMP]) expect(m.receiveShadow).toBe(true);
      else {
        expect(nearGeo).not.toContain(m.geometry);
        expect(m.receiveShadow).toBe(false);
      }
    }
    expect(farGeo.size).toBeGreaterThanOrEqual(1);
    expect([...farGeo].filter((g) => g !== nearGeo[KIND_STUMP])).toHaveLength(1);
    tr.dispose();
  });
});
