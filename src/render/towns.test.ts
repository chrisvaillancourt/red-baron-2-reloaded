import { Group, InstancedMesh, Vector3, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { QUALITY } from './quality';
import { TownLayer, gableRoof, spireGeometry } from './towns';

describe('gableRoof', () => {
  it('faces every triangle outward, so the roof is visible from outside with front-face culling', () => {
    const pos = gableRoof().getAttribute('position');
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3();
    for (let t = 0; t < pos.count / 3; t++) {
      a.fromBufferAttribute(pos, t * 3);
      b.fromBufferAttribute(pos, t * 3 + 1);
      c.fromBufferAttribute(pos, t * 3 + 2);
      const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      const centroid = a.clone().add(b).add(c).divideScalar(3);
      // Outward: away from the roof's interior axis (x = 0, y = 0.3), never down.
      const out = centroid.clone().sub(new Vector3(0, 0.3, centroid.z));
      if (Math.abs(n.z) > 0.9) out.set(0, 0, Math.sign(centroid.z));
      expect(n.dot(out), `triangle ${t}`).toBeGreaterThan(0);
      expect(n.y, `triangle ${t}`).toBeGreaterThanOrEqual(-1e-6);
    }
  });
});

describe('spireGeometry', () => {
  it('faces every triangle up and away from the spire axis', () => {
    const pos = spireGeometry().getAttribute('position');
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3();
    for (let t = 0; t < pos.count / 3; t++) {
      a.fromBufferAttribute(pos, t * 3);
      b.fromBufferAttribute(pos, t * 3 + 1);
      c.fromBufferAttribute(pos, t * 3 + 2);
      const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      const centroid = a.clone().add(b).add(c).divideScalar(3);
      expect(n.dot(new Vector3(centroid.x, 0, centroid.z)), `triangle ${t}`).toBeGreaterThan(0);
      expect(n.y, `triangle ${t}`).toBeGreaterThan(0);
    }
  });
});

describe('TownLayer stand-ins', () => {
  it('has a hidden stand-in for every kind of mesh a tile makes, so prewarm builds their pipelines', () => {
    const layer = new TownLayer('1917-06-01', QUALITY.low);
    const one = (colors: boolean) => ({ m: new Float32Array(16), c: colors ? new Float32Array(3) : null, n: 1 });
    const tile = { key: 't', group: new Group(), built: false, requested: false, cx: 0, cz: 0 };
    const data = { walls: one(true), roofs: one(true), ruins: one(true), churches: one(false), ruinedChurches: one(false) };
    (layer as unknown as { addTile(t: unknown, d: unknown): void }).addTile(tile, data);
    const key = (m: InstancedMesh) => `${m.geometry.uuid}|${(m.material as Material).uuid}|${m.instanceColor !== null}|${m.receiveShadow}`;
    const meshes = (g: Group) => g.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh);
    const standIns = meshes(layer.group).filter((m) => m.name === 'stand-in');
    const drawn = meshes(tile.group);
    expect(drawn).toHaveLength(5);
    for (const m of drawn) expect(standIns.map(key), m.name).toContain(key(m));
    expect(standIns.every((m) => !m.visible && m.count === 0)).toBe(true);
    // No material is drawn both with and without instance colours (three would re-derive its shader every draw).
    const uses = new Map<unknown, Set<boolean>>();
    for (const m of drawn) uses.set(m.material, (uses.get(m.material) ?? new Set()).add(m.instanceColor !== null));
    for (const s of uses.values()) expect(s.size).toBe(1);
    layer.dispose();
  });
});
