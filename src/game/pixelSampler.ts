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
export function read(canvas: HTMLCanvasElement): PixelStats {
  // A picture nobody can see is no picture: a canvas out of the page, of no size, transparent, or under an opaque one.
  if (!shownInPage(canvas)) return { distinctColors: 0, nonBlack: 0, total: GRID * GRID };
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
/** Whether `canvas` is in the page, has a size, is not hidden or transparent, and no opaque canvas lies over it. */
export function shownInPage(canvas: HTMLCanvasElement): boolean {
  if (!canvas.isConnected || canvas.clientWidth === 0 || canvas.clientHeight === 0) return false;
  if (!canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  for (let c = canvas.nextElementSibling; c; c = c.nextElementSibling) {
    if (c instanceof HTMLCanvasElement && c.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  }
  return true;
}
