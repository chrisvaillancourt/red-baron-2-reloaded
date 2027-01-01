/**
 * Photo mode over a paused flight (the pause card's "Photo mode"): the same photo mode as the
 * replay's, kept near the player's own aircraft (LIVE_REACH_M, LIVE_MIN_FOV in photoMode.ts).
 * The flight stays paused throughout, so leaving comes back to the very same moment.
 */
import type { PerspectiveCamera } from 'three';
import type { CombatSystem, WorldRenderer } from '../../core/interfaces';
import type { AircraftEntity } from '../../core/types';
import type { SessionWorld } from '../world';
import { PhotoMode } from './photoMode';

export interface LivePhotoOptions {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  renderer: WorldRenderer;
  world: SessionWorld;
  combat: CombatSystem;
  /** The flight's camera as it is: where the picture starts. */
  camera: PerspectiveCamera;
  pad(): Gamepad | null;
  gamepadEnabled(): boolean;
  onLeave(): void;
}

/** The aircraft a flight's photograph is taken near: the player's, while he has one. */
export function livePhotoFocus(world: SessionWorld): AircraftEntity | null {
  return world.player ?? null;
}

export function openLivePhoto(o: LivePhotoOptions): PhotoMode | null {
  const focus = livePhotoFocus(o.world);
  if (!focus) return null;
  const { renderer, world, combat } = o;
  return new PhotoMode(
    o.root,
    {
      renderer,
      world,
      canvas: o.canvas,
      focus,
      from: o.camera,
      fov: o.camera.fov,
      near: o.camera.near,
      far: o.camera.far,
      live: true,
      pad: o.pad,
      gamepadEnabled: o.gamepadEnabled,
      draw(camera) {
        renderer.update(0, camera, world, combat.bullets, combat.bombs, true);
        renderer.render(camera);
      },
    },
    o.onLeave,
  );
}
