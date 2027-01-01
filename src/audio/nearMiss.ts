/** Finds the bullets that have just gone past the listener, for the crack and whizz of a near miss. */
import { Vector3 } from 'three';
import type { BulletView } from '../core/interfaces';

/** How close a bullet has to pass to be heard, m. */
export const NEAR_MISS_RADIUS = 12;

/** A bullet at the last look: where it was from the listener, and its age. */
interface Track {
  from: Vector3;
  age: number;
}

const step = new Vector3();
const now = new Vector3();
const closest = new Vector3();

export class NearMisses {
  private readonly tracks = new WeakMap<BulletView, Track>();

  /**
   * Call once a frame. A bullet covers 13 m in a 60 fps frame, more than the whole radius in a
   * slower one, so this takes the nearest point of its path since the last look instead of where
   * it happens to be now. `onPass` gets that point, measured from the listener, for this call only.
   */
  update(bullets: readonly BulletView[], ownSide: BulletView['side'], listener: Vector3, onPass: (from: Vector3, distance: number) => void): void {
    for (const b of bullets) {
      if (b.side === ownSide) continue;
      now.subVectors(b.position, listener);
      const track = this.tracks.get(b);
      if (!track) {
        this.tracks.set(b, { from: now.clone(), age: b.age });
        continue;
      }
      step.subVectors(now, track.from);
      const length = step.lengthSq();
      // Bullet objects are pooled: an age lower than the last one means a new bullet.
      if (b.age >= track.age && length > 0) {
        const t = -track.from.dot(step) / length;
        // Nearest within this step (and not at its end, which opens the next one): it has gone past.
        if (t >= 0 && t < 1) {
          closest.copy(track.from).addScaledVector(step, t);
          const distance = closest.length();
          if (distance < NEAR_MISS_RADIUS) onPass(closest, distance);
        }
      }
      track.from.copy(now);
      track.age = b.age;
    }
  }
}
