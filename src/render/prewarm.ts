/**
 * Draw every object in the scene once, hidden and empty ones too, so each shader is compiled
 * and each buffer uploaded behind the loading screen. three.js compiles a program the first
 * time something is drawn with it: the first hit, burst or look back at the pilot otherwise
 * stalled a frame in the middle of the fight.
 */
import { Color, InstancedBufferGeometry, InstancedMesh, type BufferGeometry, type Material, type Object3D } from 'three';

const STAND_INS = new WeakMap<Object3D, readonly Object3D[]>();

/**
 * Say that `group`'s `standIns` use every program the rest of it can: `drawEverythingOnce` then draws
 * those (and the group) and leaves its other children as they are, drawn if shown and not if hidden.
 * The list is read when drawing, so it may change.
 */
export function warmsWithStandIns(group: Object3D, standIns: readonly Object3D[]): void {
  STAND_INS.set(group, standIns);
}

/** three reads up to this many instance matrices from a uniform buffer (64 KiB) and more from vertex attributes. */
export const SMALL_BATCH = 1024;

/**
 * Hidden, empty stand-ins for the instanced meshes a layer will draw with this geometry and material: one small and
 * one large, because three builds a different shader for more than `SMALL_BATCH` instances (`Instance.js`).
 */
export function instancedStandIns(
  geometry: BufferGeometry,
  material: Material,
  o: { receiveShadow: boolean; colors: boolean },
): InstancedMesh[] {
  return [1, SMALL_BATCH + 1].map((room) => {
    const m = new InstancedMesh(geometry, material, room);
    if (o.colors) m.setColorAt(0, new Color(1, 1, 1));
    m.count = 0;
    m.visible = false;
    m.receiveShadow = o.receiveShadow;
    m.name = 'stand-in';
    return m;
  });
}

/**
 * Call `draw` with everything in `scene` visible, unculled and non-empty, then put it all back.
 * Objects that choose what to draw by the camera (`isLOD` with `autoUpdate`, like an aircraft's root) are
 * stopped from choosing meanwhile, so that every version is drawn. Hidden things in `except` stay hidden: the
 * hundreds of cached terrain chunks out of range share the material of those in range, and drawing them would only
 * upload them early. A group with stand-ins (`warmsWithStandIns`) has only those revealed, for the same reason.
 */
export function drawEverythingOnce(scene: Object3D, except: Object3D, draw: () => void): void {
  const undo = revealEverything(scene, except);
  try {
    draw();
  } finally {
    undo();
  }
}

/**
 * Make everything in `scene` but `except` visible, unculled and non-empty; returns what puts it all back. What is
 * shown in `except`, and in groups with stand-ins, is only unculled, so that everything around the camera is drawn once:
 * the new renderer sets each object up the first time it is drawn, and a first look back took 20 ms for that.
 */
export function revealEverything(scene: Object3D, except: Object3D | null): () => void {
  const undo: (() => void)[] = [];
  const uncull = (o: Object3D): void => {
    if (!o.frustumCulled) return;
    o.frustumCulled = false;
    undo.push(() => (o.frustumCulled = true));
  };
  /** Draw what is shown under `o` wherever it is, and leave the rest alone. */
  const drawShown = (o: Object3D): void => {
    if (!o.visible) return;
    uncull(o);
    o.children.forEach(drawShown);
  };
  const reveal = (o: Object3D): void => {
    if (o === except) return drawShown(o);
    show(o);
    const standIns = STAND_INS.get(o);
    if (!standIns) return o.children.forEach(reveal);
    standIns.forEach(reveal);
    for (const c of o.children) if (!standIns.includes(c)) drawShown(c);
  };
  const show = (o: Object3D): void => {
    const lod = o as Object3D & { isLOD?: boolean; autoUpdate?: boolean };
    if (lod.isLOD === true && lod.autoUpdate === true) {
      lod.autoUpdate = false;
      undo.push(() => (lod.autoUpdate = true));
    }
    if (!o.visible) {
      o.visible = true;
      undo.push(() => (o.visible = false));
    }
    uncull(o);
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
  };
  reveal(scene);
  return () => {
    for (const u of undo) u();
  };
}
