/**
 * GLB model loading with a per-type template cache. Instances are cheap
 * clones (shared geometry); materials are assigned per instance by the
 * visual. Falls back to a procedural model if the GLB can't be loaded.
 */
import { BufferAttribute, type Mesh, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AircraftId, AircraftSpec } from '../../core/types';
import { getAircraft } from '../../data/aircraft';
import { buildFallbackModel } from './fallbackModel';
import { bakeFixedParts } from './parts';

const templates = new Map<AircraftId, Promise<Object3D>>();
let loader: GLTFLoader | null = null;

const MODEL_BASE_URL = `${(import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'}models/`;

function findRoot(scene: Object3D, id: string): Object3D {
  return scene.getObjectByName(`Aircraft_${id}`) ?? scene.children[0] ?? scene;
}

/**
 * The GLBs store normals as signed bytes (KHR_mesh_quantization, tools/blender/quantize-normals.mjs), to
 * download less. Turn them back into floats, so that merging, damage and the distant version see what
 * they saw before.
 */
export function dequantizeNormals(root: Object3D): void {
  root.traverse((o) => {
    const g = (o as Mesh).isMesh ? (o as Mesh).geometry : null;
    const n = g?.getAttribute('normal');
    if (!g || !n || (!('isInterleavedBufferAttribute' in n) && n.array instanceof Float32Array)) return;
    const out = new Float32Array(n.count * 3);
    for (let i = 0; i < n.count; i++) {
      const x = n.getX(i),
        y = n.getY(i),
        z = n.getZ(i);
      const l = Math.hypot(x, y, z) || 1;
      out[i * 3] = x / l;
      out[i * 3 + 1] = y / l;
      out[i * 3 + 2] = z / l;
    }
    g.setAttribute('normal', new BufferAttribute(out, 3));
  });
}

export function loadTemplate(spec: AircraftSpec): Promise<Object3D> {
  let p = templates.get(spec.id);
  if (!p) {
    loader ??= new GLTFLoader();
    p = loader
      .loadAsync(`${MODEL_BASE_URL}${spec.id}.glb`)
      .then((gltf) => {
        const root = findRoot(gltf.scene, spec.id);
        root.removeFromParent();
        dequantizeNormals(root);
        root.updateMatrixWorld(true);
        bakeFixedParts(root);
        return root;
      })
      .catch((err) => {
        console.warn(`[aircraft] ${spec.id}.glb failed to load; using procedural fallback`, err);
        return buildFallbackModel(spec);
      });
    templates.set(spec.id, p);
  }
  return p;
}

/** Warm the cache so the first spawn of each type doesn't hitch. */
export async function preloadAircraftModels(ids: readonly AircraftId[]): Promise<void> {
  await Promise.all(ids.map((id) => loadTemplate(getAircraft(id))));
}
