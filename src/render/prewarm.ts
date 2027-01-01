/**
 * Draw every object in the scene once, hidden and empty ones too, so each shader is compiled
 * and each buffer uploaded behind the loading screen. three.js compiles a program the first
 * time something is drawn with it: the first hit, burst or look back at the pilot otherwise
 * stalled a frame in the middle of the fight.
 */
import { InstancedBufferGeometry, InstancedMesh, type BufferGeometry, type Object3D } from 'three';

/**
 * Call `draw` with everything in `scene` visible, unculled and non-empty, then put it all back.
 * Objects that choose what to draw by the camera (`isLOD` with `autoUpdate`, like an aircraft's root) are
 * stopped from choosing meanwhile, so that every version is drawn. Leaves `except` and what's under it alone: the hundreds of cached terrain chunks out of view
 * share the material of those in view, and drawing them would only upload them early.
 */
export function drawEverythingOnce(scene: Object3D, except: Object3D, draw: () => void): void {
  const undo: (() => void)[] = [];
  const reveal = (o: Object3D): void => {
    if (o === except) return;
    const lod = o as Object3D & { isLOD?: boolean; autoUpdate?: boolean };
    if (lod.isLOD === true && lod.autoUpdate === true) {
      lod.autoUpdate = false;
      undo.push(() => (lod.autoUpdate = true));
    }
    if (!o.visible) {
      o.visible = true;
      undo.push(() => (o.visible = false));
    }
    if (o.frustumCulled) {
      o.frustumCulled = false;
      undo.push(() => (o.frustumCulled = true));
    }
    if (o instanceof InstancedMesh && o.count === 0) {
      o.count = 1;
      undo.push(() => (o.count = 0));
    }
    const g = (o as { geometry?: BufferGeometry }).geometry;
    if (g instanceof InstancedBufferGeometry && g.instanceCount === 0) {
      g.instanceCount = 1;
      undo.push(() => (g.instanceCount = 0));
    }
    if (g && g.drawRange.count === 0) {
      g.setDrawRange(g.drawRange.start, 3);
      undo.push(() => g.setDrawRange(g.drawRange.start, 0));
    }
    o.children.forEach(reveal);
  };
  reveal(scene);
  try {
    draw();
  } finally {
    for (const u of undo) u();
  }
}
