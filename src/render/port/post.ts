// PORT: post effects. Missing: the render pipeline that docs/visuals.md step 2 and docs/world.md describe
// (a scene pass, three's bloom on the high-range picture on High and Ultra, tone mapping, then today's
// grade, vignette and grain on display values, from post/postFx.ts COMPOSITE_FRAG). Until then the
// scene is drawn straight to the canvas, tone-mapped by the renderer, with no effects.
import type { Camera, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { NEUTRAL_GRADE, type PostFxOptions, type PostGrade } from '../post/postFx';

export class PostFx {
  enabled = true;
  readonly options: PostFxOptions;
  readonly grade: PostGrade = { ...NEUTRAL_GRADE, gain: [1, 1, 1], lift: [0, 0, 0] };

  constructor(options: PostFxOptions) {
    this.options = { ...options };
  }

  /** Draw `scene` through `camera` with the effects (or without, when `enabled` is off). */
  render(renderer: WebGPURenderer, scene: Scene, camera: Camera, _dt: number): void {
    renderer.render(scene, camera);
  }

  dispose(): void {}
}
