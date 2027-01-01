/** Test hook: statistics of the next drawn frame's pixels, to tell a real picture from a blank one. */
import type { Camera } from 'three';
import type { WorldRenderer } from '../core/interfaces';

export interface PixelStats {
  distinctColors: number;
  nonBlack: number;
  total: number;
}

export class PixelSampler {
  private requests: ((s: PixelStats) => void)[] = [];

  /** Resolves after the next rendered frame. */
  request(): Promise<PixelStats> {
    return new Promise((resolve) => this.requests.push(resolve));
  }

  /** Call right after drawing a frame, while its pixels can still be read. */
  answer(renderer: WorldRenderer, camera: Camera): void {
    if (!this.requests.length) return;
    // Judge the scene, not the film grain: re-render this frame without post effects.
    const post = renderer.post;
    if (post?.enabled) {
      post.enabled = false;
      renderer.render(camera);
      post.enabled = true;
    }
    const stats = read(renderer.renderer.domElement);
    const requests = this.requests;
    this.requests = [];
    requests.forEach((r) => r(stats));
  }
}

const GRID = 32;
let small: HTMLCanvasElement | null = null;

/**
 * Sample a GRID × GRID lattice of the frame just drawn. Copying the canvas into a small 2D canvas works
 * on both of WebGPURenderer's backends while the frame is current (same task as the draw), and
 * nearest-neighbor scaling picks single pixels, as the old per-pixel readPixels did.
 */
function read(canvas: HTMLCanvasElement): PixelStats {
  small ??= Object.assign(document.createElement('canvas'), { width: GRID, height: GRID });
  const ctx = small.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, GRID, GRID);
  ctx.drawImage(canvas, 0, 0, GRID, GRID);
  const px = ctx.getImageData(0, 0, GRID, GRID).data;
  const colors = new Set<number>();
  let nonBlack = 0;
  for (let k = 0; k < GRID * GRID; k++) {
    const r = px[k * 4],
      g = px[k * 4 + 1],
      b = px[k * 4 + 2];
    colors.add((r << 16) | (g << 8) | b);
    if (r + g + b > 24) nonBlack++;
  }
  return { distinctColors: colors.size, nonBlack, total: GRID * GRID };
}
