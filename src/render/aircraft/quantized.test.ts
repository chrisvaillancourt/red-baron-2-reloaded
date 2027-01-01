import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Mesh, Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT_LIST } from '../../data/aircraft';
import { dequantizeNormals } from './modelLoader';

const MODELS = fileURLToPath(new URL('../../../public/models/', import.meta.url));

// tools/blender/quantize-normals.mjs runs after every build (docs/models.md): a model built without it is a fifth larger.
describe('quantized normals', () => {
  it('every GLB stores its normals as signed bytes', () => {
    for (const spec of AIRCRAFT_LIST) {
      const glb = readFileSync(`${MODELS}${spec.id}.glb`);
      const jsonLength = new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
      expect(json.extensionsRequired, spec.id).toContain('KHR_mesh_quantization');
      for (const m of json.meshes)
        for (const p of m.primitives) expect(json.accessors[p.attributes.NORMAL].componentType, `${spec.id} ${m.name}`).toBe(5120);
    }
  });

  it('come back as unit float normals when a model loads', async () => {
    const buf = readFileSync(`${MODELS}sopwith_camel.glb`);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const scene = await new Promise<Object3D>((res, rej) => new GLTFLoader().parse(ab, '', (g) => res(g.scene), rej));
    dequantizeNormals(scene);
    let meshes = 0;
    scene.traverse((o) => {
      const n = (o as Mesh).isMesh ? (o as Mesh).geometry.getAttribute('normal') : null;
      if (!n) return;
      meshes++;
      expect(n.array).toBeInstanceOf(Float32Array);
      for (let i = 0; i < n.count; i += 7) expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 5);
    });
    expect(meshes).toBeGreaterThan(20);
  });
});
