import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { BulletView } from '../core/interfaces';
import { NearMisses } from './nearMiss';

type Bullet = { -readonly [K in keyof BulletView]: BulletView[K] };
const bullet = (x: number, side: BulletView['side'] = 'central'): Bullet => ({
  position: new Vector3(x, 0, -200),
  velocity: new Vector3(0, 0, 820),
  tracer: false,
  side,
  age: 0,
});

/** Fly bullets for half a second past a listener who moves too, at `fps`; the distance of each pass. */
function passes(bullets: Bullet[], fps: number): number[] {
  const near = new NearMisses();
  const listener = new Vector3();
  const heard: number[] = [];
  for (let t = 0; t <= 0.5; t += 1 / fps) {
    near.update(bullets, 'allied', listener, (_from, distance) => heard.push(distance));
    for (const b of bullets) {
      b.position.addScaledVector(b.velocity, 1 / fps);
      b.age += 1 / fps;
    }
    listener.z -= 50 / fps;
  }
  return heard;
}

describe('NearMisses', () => {
  it.each([10, 30, 60, 120])('hears a bullet pass once at its nearest, at %i fps', (fps) => {
    const heard = passes([bullet(5)], fps);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toBeCloseTo(5, 5);
  });

  it('ignores bullets too far off and those of its own side', () => {
    expect(passes([bullet(13), bullet(5, 'allied')], 60)).toEqual([]);
  });

  it('hears nothing when the camera jumps across a bullet far from both places', () => {
    const near = new NearMisses();
    const b = bullet(5);
    const heard: number[] = [];
    const look = (z: number) => near.update([b], 'allied', new Vector3(0, 0, z), (_from, distance) => heard.push(distance));
    look(0); // the bullet is 200 m off on one side
    look(-400); // and now on the other
    expect(heard).toEqual([]);
  });

  it('does not join the path of a spent bullet to that of a new one in the same object', () => {
    const near = new NearMisses();
    const b = bullet(5);
    const heard: number[] = [];
    const look = () => near.update([b], 'allied', new Vector3(), (_from, distance) => heard.push(distance));
    b.age = 1;
    look();
    b.position.set(5, 0, 200); // fired again, from behind
    b.age = 0;
    look();
    expect(heard).toEqual([]);
  });
});
