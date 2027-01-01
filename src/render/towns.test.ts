import { Group, InstancedMesh, Scene, Vector3, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { TOWNS_WORLD } from '../world/landuse';
import { drawEverythingOnce, SMALL_BATCH } from './prewarm';
import { QUALITY } from './quality';
import { SHADOW_ONLY_LAYER } from './sceneryBatches';
import { gableRoof, spireGeometry, TownLayer } from './towns';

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

describe('TownLayer prewarm', () => {
  it('warms every program of its tiles with its stand-ins, without revealing hidden gardens and streets', () => {
    const layer = new TownLayer('1917-06-01', { ...QUALITY.high });
    const arras = TOWNS_WORLD.find((t) => t.name === 'Arras')!;
    // Far above, so every tile's gardens and lanes are hidden.
    const cam = new Vector3(arras.x, 3000, arras.z);
    for (let f = 0; f < 60 && (f === 0 || layer.nearPendingCount > 0); f++) layer.update(cam);
    const meshes: InstancedMesh[] = [];
    layer.group.traverse((o) => {
      if (o instanceof InstancedMesh && o.name !== 'stand-in') meshes.push(o);
    });
    expect(meshes.length).toBeGreaterThan(5);
    const key = (m: InstancedMesh) =>
      `${m.geometry.uuid}/${(m.material as Material).uuid}/${m.receiveShadow}/${!!m.instanceColor}/${m.castShadow}/${m.instanceMatrix.count > SMALL_BATCH}`;
    const scene = new Scene().add(layer.group);
    const drawn = new Set<string>();
    drawEverythingOnce(scene, new Group(), () =>
      scene.traverseVisible((o) => {
        if (!(o instanceof InstancedMesh)) return;
        if (o.name === 'stand-in') drawn.add(key(o));
      }),
    );
    for (const m of meshes) expect(drawn.has(key(m)), key(m)).toBe(true);
    // And the tiles' gardens and lanes, hidden up here, stay hidden (traverseVisible does not enter a hidden group).
    let revealed = 0;
    drawEverythingOnce(scene, new Group(), () =>
      layer.group.traverseVisible((o) => {
        if (o instanceof InstancedMesh && o.parent?.name === 'detail') revealed++;
      }),
    );
    expect(revealed).toBe(0);
  });
});

describe('TownLayer shadow casters', () => {
  it('casts its buildings, gives garden hedges and fruit trees a simpler shadow shape, and casts no lanes', () => {
    const layer = new TownLayer('1917-06-01', { ...QUALITY.high });
    const arras = TOWNS_WORLD.find((t) => t.name === 'Arras')!;
    const cam = new Vector3(arras.x, 300, arras.z);
    for (let f = 0; f < 60 && (f === 0 || layer.nearPendingCount > 0); f++) layer.update(cam);
    const drawn: InstancedMesh[] = [];
    const proxies: InstancedMesh[] = [];
    layer.group.traverse((o) => {
      if (!(o instanceof InstancedMesh) || o.name === 'stand-in') return;
      (o.name === 'shadow' ? proxies : drawn).push(o);
    });
    const detail = drawn.filter((m) => m.parent?.name === 'detail');
    const buildings = drawn.filter((m) => m.parent?.name !== 'detail');
    expect(buildings.length).toBeGreaterThan(0);
    expect(buildings.every((m) => m.castShadow)).toBe(true);
    // In the gardens nothing drawn casts: the hedges and fruit trees cast through their stand-ins, lanes not at all.
    expect(detail.length).toBeGreaterThan(0);
    expect(detail.every((m) => !m.castShadow)).toBe(true);
    expect(proxies.length).toBeGreaterThan(0);
    for (const p of proxies) {
      expect(p.castShadow).toBe(true);
      expect(p.layers.mask).toBe(1 << SHADOW_ONLY_LAYER);
      const twin = detail.find((m) => m.instanceMatrix === p.instanceMatrix)!;
      expect(twin, 'shares its garden mesh instances').toBeDefined();
      expect(p.geometry.getAttribute('position').count).toBeLessThan(twin.geometry.getAttribute('position').count);
    }
    layer.dispose();
  });
});
