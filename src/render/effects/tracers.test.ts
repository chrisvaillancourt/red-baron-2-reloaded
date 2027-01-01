import { PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { Tracers } from './tracers';

/** A streak's length: from its tail to the round. */
function streak(tr: Tracers, at: Vector3): number {
  return new Vector3().fromBufferAttribute(tr.mesh.geometry.getAttribute('iStart'), 0).distanceTo(at);
}

it('a camera moved while time stands still keeps streaks as they are (photo mode)', () => {
  const camera = new PerspectiveCamera(70, 1.5, 0.2, 60000);
  const tr = new Tracers();
  const shot = { position: new Vector3(0, 0, -500), velocity: new Vector3(0, 0, -600), tracer: true, side: 'allied', age: 0.8 } as const;
  for (let i = 0; i < 10; i++) tr.update([shot], camera, 1 / 60);
  const flying = streak(tr, shot.position);
  expect(flying).toBeGreaterThan(10);
  // Paused: the camera is dragged sideways and round the rounds, and no time passes.
  camera.position.set(24, 3, 0);
  camera.lookAt(0, 0, 0);
  tr.update([shot], camera, 0, true);
  expect(streak(tr, shot.position)).toBeLessThan(flying * 1.5);
});

it('a turning camera still smears its own tracers while time runs', () => {
  const camera = new PerspectiveCamera(70, 1.5, 0.2, 60000);
  const tr = new Tracers();
  const shot = { position: new Vector3(0, 0, -500), velocity: new Vector3(0, 0, -600), tracer: true, side: 'allied', age: 0.8 } as const;
  tr.update([shot], camera, 1 / 60);
  const straight = streak(tr, shot.position);
  for (let i = 0; i < 10; i++) {
    camera.rotateY(0.02);
    camera.updateMatrixWorld();
    tr.update([shot], camera, 1 / 60);
  }
  expect(Math.abs(streak(tr, shot.position) - straight)).toBeGreaterThan(1);
});

it('an ordinary pause leaves the streaks exactly as the last frame flown drew them', () => {
  const camera = new PerspectiveCamera(70, 16 / 9, 0.2, 60000);
  const tr = new Tracers();
  const shot = { position: new Vector3(0, 0, -220), velocity: new Vector3(0, 0, -630), tracer: true, side: 'allied', age: 0.35 } as const;
  // Firing in a turn: the camera swings while the round flies away.
  for (let i = 0; i <= 10; i++) {
    camera.rotation.y = (i - 10) * 0.01;
    camera.position.z = (10 - i) * 0.8;
    tr.update([shot], camera, 1 / 60);
  }
  const tailOf = () => new Vector3().fromBufferAttribute(tr.mesh.geometry.getAttribute('iStart'), 0);
  const flying = tailOf();
  tr.update([shot], camera, 0);
  expect(tailOf().distanceTo(flying)).toBeLessThan(1e-9);
  tr.update([shot], camera, 0);
  expect(tailOf().distanceTo(flying)).toBeLessThan(1e-9);
});

it('a camera moved during a pause leaves no beam when time runs again (a paused replay)', () => {
  const camera = new PerspectiveCamera(70, 16 / 9, 0.2, 60000);
  const tr = new Tracers();
  const shot = { position: new Vector3(0, 0, -400), velocity: new Vector3(0, 0, -600), tracer: true, side: 'allied', age: 0.8 } as const;
  for (let i = 0; i < 10; i++) tr.update([shot], camera, 1 / 60);
  const flying = streak(tr, shot.position);
  camera.rotateY(0.39); // less than a camera cut
  tr.update([shot], camera, 0, true);
  for (let i = 0; i < 5; i++) {
    tr.update([shot], camera, 1 / 60);
    expect(streak(tr, shot.position)).toBeLessThan(flying * 1.1);
  }
});
