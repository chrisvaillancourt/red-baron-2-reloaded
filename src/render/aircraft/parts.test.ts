import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Mesh, Vector3, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT_LIST } from '../../data/aircraft';
import { GAUGE_KINDS } from './gauges';
import { bakeFixedParts, separateGauges, takesHoles, zoneOf } from './parts';

const MODELS = fileURLToPath(new URL('../../../public/models/', import.meta.url));

async function model(id: string): Promise<Object3D> {
  const buf = readFileSync(`${MODELS}${id}.glb`);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new GLTFLoader().parseAsync(ab, '');
  return gltf.scene.getObjectByName(`Aircraft_${id}`)!;
}

function meshes(root: Object3D, drawn: boolean): Mesh[] {
  const out: Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof Mesh && (o.layers.mask !== 0) === drawn) out.push(o);
  });
  return out;
}

const name = (m: Mesh) => (Array.isArray(m.material) ? m.material[0] : m.material).name;

/** The corners of the meshes' triangles in turn, in the model's frame. */
function corners(root: Object3D, list: Mesh[]): Vector3[] {
  const toRoot = root.matrixWorld.clone().invert();
  return list.flatMap((m) => {
    const pos = m.geometry.getAttribute('position');
    const index = m.geometry.getIndex();
    const at = toRoot.clone().multiply(m.matrixWorld);
    return Array.from({ length: index?.count ?? pos.count }, (_, i) =>
      new Vector3().fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(at),
    );
  });
}

describe('fixed aircraft parts drawn together', () => {
  for (const spec of AIRCRAFT_LIST) {
    it(`${spec.id}: the same surfaces, fewer meshes`, async () => {
      const before = await model(spec.id);
      const after = await model(spec.id);
      bakeFixedParts(after);
      after.updateWorldMatrix(true, true);
      const baked = meshes(after, true).filter((m) => m.name.startsWith('Fixed_'));
      const undrawn = meshes(after, false);
      expect(meshes(after, true).length - baked.length + undrawn.length).toBe(meshes(before, true).length);

      // One mesh per material, holding just the parts it stands for.
      expect(new Set(baked.map(name)).size).toBe(baked.length);
      expect(new Set(undrawn.map(name))).toEqual(new Set(baked.map(name)));
      for (const m of baked) {
        const is = corners(after, [m]);
        const was = corners(
          after,
          undrawn.filter((u) => name(u) === name(m)),
        );
        expect(is.length).toBe(was.length);
        // Textures are put on later, and need these.
        expect(Object.keys(m.geometry.attributes)).toEqual(expect.arrayContaining(['normal', 'uv']));
        expect(Math.max(...is.map((p, i) => p.distanceTo(was[i])))).toBeLessThan(1e-5);
      }

      // Worth it, and nothing that moves is among them.
      expect(meshes(after, true).length).toBeLessThanOrEqual(meshes(before, true).length - 15);
      for (const m of undrawn)
        for (let o: Object3D | null = m; o && o !== after; o = o.parent) {
          expect(o.name).not.toMatch(/^(Wing|Aileron|Elevator|Rudder|Stabilizer|Fin|Prop|Rotary|Bomb|Gun_|Pilot|Gunner)/);
        }

      // Paint still belongs to the zone it chars with, and holes still go on the parts.
      for (const m of baked.filter((b) => name(b).startsWith('Livery_'))) {
        for (const part of undrawn.filter((u) => name(u) === name(m))) expect(zoneOf(part)).toBe(zoneOf(m));
      }
      const holed = (root: Object3D) =>
        [...meshes(root, true), ...meshes(root, false)]
          .filter(takesHoles)
          .map((m) => m.name)
          .sort();
      expect(holed(after)).toEqual(holed(before));

      // For live gauges, exactly the five faces come back in place of the one mesh.
      const drawnGauges = () =>
        meshes(after, true)
          .filter((m) => m.visible && name(m).startsWith('Gauge'))
          .map((m) => m.name)
          .sort();
      expect(drawnGauges()).toHaveLength(1);
      expect(
        separateGauges(after)
          .map((m) => m.name)
          .sort(),
      ).toEqual([...GAUGE_KINDS].sort());
      expect(drawnGauges()).toEqual([...GAUGE_KINDS].sort());
    });
  }
});

describe('close-up detail of the finer models', () => {
  for (const id of ['sopwith_camel', 'albatros_dv'] as const)
    it(`${id}: cockpit, engine and gear detail are drawn with the fixed parts; the rotary's fins spin with it`, async () => {
      const root = await model(id);
      bakeFixedParts(root);
      const undrawn = new Set(meshes(root, false).map((m) => (m.parent?.name === root.name ? m.name : (m.parent?.name ?? m.name))));
      const all = (n: string) => root.getObjectByName(n);
      for (const n of ['CockpitDetail', 'GearDetail', ...(id === 'albatros_dv' ? ['EngineDetail'] : [])]) {
        expect(all(n), n).toBeDefined();
        expect(
          [...undrawn].some((u) => u.startsWith(n)),
          n,
        ).toBe(true);
      }
      if (id === 'sopwith_camel') {
        const fins = all('RotaryDetail')!;
        expect(fins.parent?.name).toBe('Propeller');
        expect(meshes(fins, true).length).toBeGreaterThan(0);
      }
    });
});

describe('bullet holes', () => {
  for (const id of ['sopwith_camel', 'albatros_dv', 'fokker_dri'] as const)
    it(`${id}: none on the guns, whose sights the pilot looks past at his target`, async () => {
      const root = await model(id);
      const guns: string[] = [];
      root.traverse((o) => {
        if (!(o as Mesh).isMesh) return;
        for (let p: Object3D | null = o; p; p = p.parent)
          if (p.name === 'Guns') {
            guns.push(o.name);
            expect(takesHoles(o as Mesh), o.name).toBe(false);
            break;
          }
      });
      expect(guns.length).toBeGreaterThan(0);
    });
});
