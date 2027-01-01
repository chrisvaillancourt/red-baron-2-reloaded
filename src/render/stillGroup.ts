/**
 * A group for scenery that doesn't move: rivers, roads, towns, terrain chunks, aerodromes, tree batches.
 *
 * three works out every object's world matrix again in every frame, walking the whole scene, and the
 * scene's own update forces it even for objects with `matrixAutoUpdate` off. A still group does it once:
 * for what it holds when the group first draws, and for each object when it is added. Rendering then
 * skips everything inside.
 *
 * Moving something inside without saying so would leave it drawn where it was, a bug that is easy to
 * write and hard to see. So `add` freezes the position, rotation, quaternion and scale of everything it
 * adds, and writing to them throws a TypeError. A part that moves by itself (a windsock) is marked with
 * `movesByItself` before it is added, and whoever moves it calls `moved(part)` afterwards.
 *
 * Add finished objects: a child added later to something already inside isn't placed or frozen. The
 * group itself must sit still too, directly or indirectly in a scene that doesn't move.
 */
import { Group, type Object3D } from 'three';

const MOVING = new WeakSet<Object3D>();

/** Mark a part that moves by itself, before it goes into a still group; see `StillGroup.moved`. */
export function movesByItself<T extends Object3D>(o: T): T {
  MOVING.add(o);
  return o;
}

function freeze(o: Object3D): void {
  o.updateMatrix();
  o.matrixAutoUpdate = false;
  Object.freeze(o.position);
  Object.freeze(o.rotation);
  Object.freeze(o.quaternion);
  Object.freeze(o.scale);
}

export class StillGroup extends Group {
  /** Set until the first frame has placed the group and all it holds. */
  private unplaced = true;
  /** Counts every add and remove, and `changed`: what it shows is different (the far shadow map redraws on it, `sunShadows.ts`). */
  version = 0;

  /** Say that something inside was shown or hidden. */
  changed(): void {
    this.version++;
  }

  constructor(name = '') {
    super();
    this.name = name;
    freeze(this);
  }

  override add(...objects: Object3D[]): this {
    // three's `add` calls `add` again for each of several objects: freeze and place each once, here.
    if (objects.length !== 1) {
      for (const o of objects) this.add(o);
      return this;
    }
    super.add(...objects);
    this.version++;
    for (const o of objects) {
      if (o.parent !== this) continue;
      o.traverse((x) => {
        if (!MOVING.has(x)) freeze(x);
      });
      if (!this.unplaced) o.updateWorldMatrix(false, true);
    }
    return this;
  }

  override remove(...objects: Object3D[]): this {
    super.remove(...objects);
    this.version++;
    return this;
  }

  /** Whatever three asks, only the first call does anything. */
  override updateMatrixWorld(): void {
    if (!this.unplaced) return;
    this.unplaced = false;
    super.updateMatrixWorld(true);
  }

  /** Work out the matrices of `part` (marked with `movesByItself`) and what it holds, after moving it. */
  moved(part: Object3D): void {
    part.updateWorldMatrix(false, true);
  }
}
