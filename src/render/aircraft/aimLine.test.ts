import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DoubleSide, Mesh, Raycaster, Vector3, type Material, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT_LIST } from '../../data/aircraft';

const MODELS = fileURLToPath(new URL('../../../public/models/', import.meta.url));

function parse(file: string): Promise<Object3D> {
  const buf = readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((res, rej) => new GLTFLoader().parse(ab, '', (g) => res(g.scene), rej));
}

/**
 * Parts a ray of sight may pass: the spinning propeller (a faint disc in flight), glass, the pilot (hidden in cockpit
 * view) and the crew: a front observer (B.E.2c, F.E.2b, the twins) does sit in the pilot's way.
 */
const SEE_THROUGH = /^(Propeller|PropBlades|RotaryEngine|RotaryDetail|Pilot|Gunner)/;
const seeThrough = (o: Object3D, m: Material): boolean => {
  if (m.name.startsWith('Glass')) return true;
  for (let p: Object3D | null = o; p; p = p.parent) if (SEE_THROUGH.test(p.name)) return true;
  return false;
};

// The HUD puts the guns' convergence 150 m ahead of the centre of gravity (hudView.ts), and the cockpit
// camera sits at EyePoint: the line between them is where the player aims, and nothing opaque may cover it.
// Only pilots with a fixed gun aim along it; the others fly while a gunner shoots. Around the line, an enemy at 200 m is
// about 2.5 degrees wide, so a sight may not hide much of that either.
describe('the line of aim from the cockpit', () => {
  for (const spec of AIRCRAFT_LIST.filter((s) => s.flyable && s.guns.some((g) => g.mount.startsWith('fixed')))) {
    it(`${spec.id}: nothing opaque between the eye and the convergence point`, async () => {
      const root = await parse(`${MODELS}${spec.id}.glb`);
      root.updateMatrixWorld(true);
      const eye = root.getObjectByName('EyePoint')!.getWorldPosition(new Vector3());
      const aim = new Vector3(0, 0, -150);
      // A cone of 0.15 degrees round the line, as a few rays: the aim mark has a size.
      const dir = aim.clone().sub(eye).normalize();
      const side = new Vector3(1, 0, 0),
        up = new Vector3().crossVectors(side, dir).normalize();
      const around: Vector3[] = []; // spread evenly over a disc of 2.5 degrees
      for (let i = 0; i < 400; i++) {
        const r = Math.tan((2.5 * Math.PI) / 180) * Math.sqrt((i + 0.5) / 400);
        const a = i * 2.399963; // the golden angle
        around.push(
          dir
            .clone()
            .addScaledVector(side, r * Math.cos(a))
            .addScaledVector(up, r * Math.sin(a))
            .normalize(),
        );
      }
      const rays = [new Vector3(0, 0, 0), side, side.clone().negate(), up, up.clone().negate()].map((o) =>
        dir
          .clone()
          .addScaledVector(o, Math.tan((0.15 * Math.PI) / 180))
          .normalize(),
      );
      const meshes: Mesh[] = [];
      root.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) mat.side = DoubleSide;
        meshes.push(m);
      });
      const blocking = (d: Vector3): string[] =>
        new Raycaster(eye, d, 0.05, 20).intersectObjects(meshes, false).flatMap((h) => {
          const mesh = h.object as Mesh;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const mat = mats[h.face?.materialIndex ?? 0] ?? mats[0];
          return seeThrough(mesh, mat) ? [] : [`${mesh.name} (${mat.name}) at ${h.distance.toFixed(2)} m`];
        });
      expect([...new Set(rays.flatMap(blocking))]).toEqual([]);
      const hidden = around.filter((d) => blocking(d).length > 0).length / around.length;
      // Before the sights, 0 to 21%, most of it a high engine. A sight the pilot had to look through hid about 60%.
      expect(hidden).toBeLessThan(0.35);
    });
  }
});
