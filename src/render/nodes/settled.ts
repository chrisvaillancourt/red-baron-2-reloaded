/**
 * Node materials that three need not refresh for every object in every drawing (docs/world.md, "Renderer").
 *
 * three r188 gives an object whose material has any node property (`colorNode`, `positionNode`, `opacityNode`...)
 * a full refresh in every `render()` call, moved or not: its nodes updated, its geometry checked, and every one
 * of its uniform buffers compared and uploaded (`NodeMaterialObserver.needsRefresh`, its `hasNode`). An object
 * with a plain material gets that only when its matrix, its material's properties, its geometry or the lights
 * changed, and otherwise only the shared (renderGroup) uniforms, once a drawing for each material.
 *
 * `settle(material)` asks for the plain rule. It is right for a material whose nodes read nothing that changes
 * besides what three watches itself: every uniform of its own that changes after it is built is in `renderGroup`
 * (as three's own camera, light and fog uniforms are), so no `uniform()` in the default objectGroup changes
 * value, and none has `onObjectUpdate`. Textures may change: an object that samples a texture with new contents,
 * or a texture node given another texture, still gets its full refresh. Leave out materials of objects that move
 * in every frame: three refreshes them fully anyway.
 */
import type { Material } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

const settled = new WeakSet<Material>();

/** Mark `material` as refreshed only when three sees a change (see above). Returns it. */
export function settle<M extends Material>(material: M): M {
  settled.add(material);
  return material;
}

export function isSettled(material: Material): boolean {
  return settled.has(material);
}

interface Monitor {
  hasNode: boolean;
}
interface BindingLike {
  isSampledTexture?: boolean;
  texture?: { version: number } | null;
  version?: number;
  textureNode?: { value: unknown };
}
interface RenderObjectLike {
  material: Material;
  getMonitor(): Monitor;
  getBindings(): { bindings: BindingLike[] }[];
}

/**
 * Whether a texture the object samples has new contents or was swapped for another (the cloud-shadow map is
 * repainted as clouds drift). three uploads a texture and rebinds it only in a full refresh (Bindings `_update`),
 * and its check of a material's own textures doesn't see those read by nodes.
 */
function texturesChanged(renderObject: RenderObjectLike): boolean {
  for (const group of renderObject.getBindings()) {
    for (const b of group.bindings) {
      if (b.isSampledTexture !== true || !b.texture) continue;
      if (b.texture.version !== b.version || (b.textureNode && b.textureNode.value !== b.texture)) return true;
    }
  }
  return false;
}
interface WithNodes {
  _nodes?: { needsRefresh?: (renderObject: RenderObjectLike) => number };
}

/**
 * Make a started renderer apply `settle`. It wraps the renderer's node manager's `needsRefresh`, private in r188
 * (Renderer.js `_nodes`, NodeManager.js), and for a settled material's object answers as for a plain material:
 * the observer's `hasNode` is off during that one call only, since objects of other materials can share it.
 * Without the private field it does nothing, and three refreshes everything as before.
 */
export function applySettled(renderer: WebGPURenderer): void {
  const nodes = (renderer as unknown as WithNodes)._nodes;
  const own = nodes?.needsRefresh;
  if (!nodes || typeof own !== 'function') return;
  nodes.needsRefresh = function (this: unknown, renderObject: RenderObjectLike): number {
    if (!settled.has(renderObject.material) || texturesChanged(renderObject)) return own.call(this, renderObject);
    const monitor = renderObject.getMonitor();
    const hasNode = monitor.hasNode;
    monitor.hasNode = false;
    try {
      return own.call(this, renderObject);
    } finally {
      monitor.hasNode = hasNode;
    }
  };
}
