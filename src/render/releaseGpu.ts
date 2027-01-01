/**
 * Release every GPU resource a renderer touched through the scene, so a
 * disposed renderer can be garbage-collected.
 *
 * Why this exists: when three first uploads a geometry, material or texture
 * it adds a 'dispose' listener to that object, and the listener's closure
 * holds the renderer. WebGPURenderer, like WebGLRenderer before it, does not
 * remove those listeners when it is disposed. Any resource that outlives the
 * flight - module-level caches (aircraft templates, livery canvases, shared
 * balloon materials) - therefore pins every past renderer, its device and
 * everything it built. Calling `dispose()` on the resource fires the event,
 * which frees the GPU copy and removes the listener. A shared resource stays
 * valid: three uploads it again the next time it is drawn.
 */
import type { BufferGeometry, Material, Object3D, Scene, Texture } from 'three';

interface Disposable {
  dispose(): void;
}

function isTexture(v: unknown): v is Texture {
  return !!v && typeof v === 'object' && (v as Texture).isTexture === true;
}

function collectTextures(values: Iterable<unknown>, out: Set<Disposable>): void {
  for (const v of values) {
    if (isTexture(v)) out.add(v);
    else if (v && typeof v === 'object' && 'value' in v) {
      // Uniform, or a TSL uniform node: { value: Texture | Texture[] }
      const u = v.value;
      if (isTexture(u)) out.add(u);
      else if (Array.isArray(u)) for (const t of u) if (isTexture(t)) out.add(t);
    }
  }
}

function collectMaterial(m: Material, out: Set<Disposable>): void {
  out.add(m);
  collectTextures(Object.values(m), out);
  const shader = m as Material & { uniforms?: Record<string, unknown> };
  if (shader.uniforms) collectTextures(Object.values(shader.uniforms), out);
  const ud = m.userData as { uniforms?: Record<string, unknown> } | undefined;
  if (ud?.uniforms) collectTextures(Object.values(ud.uniforms), out);
}

/** Dispose every geometry/material/texture reachable from `roots` (plus scene env/background). */
export function releaseGpuResources(scene: Scene, extraRoots: Object3D[] = []): number {
  const out = new Set<Disposable>();
  const visit = (o: Object3D) => {
    const mesh = o as Object3D & { geometry?: BufferGeometry; material?: Material | Material[] };
    if (mesh.geometry) out.add(mesh.geometry);
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) collectMaterial(m, out);
    const withMats = o as Object3D & { customDepthMaterial?: Material; customDistanceMaterial?: Material };
    if (withMats.customDepthMaterial) collectMaterial(withMats.customDepthMaterial, out);
    if (withMats.customDistanceMaterial) collectMaterial(withMats.customDistanceMaterial, out);
  };
  scene.traverse(visit);
  for (const r of extraRoots) r.traverse(visit);
  if (isTexture(scene.environment)) out.add(scene.environment);
  if (isTexture(scene.background)) out.add(scene.background);
  if (scene.overrideMaterial) collectMaterial(scene.overrideMaterial, out);
  for (const d of out) d.dispose();
  return out.size;
}
