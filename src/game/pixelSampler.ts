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
    const stats = read(renderer.renderer.getContext());
    const requests = this.requests;
    this.requests = [];
    requests.forEach((r) => r(stats));
  }
}

function read(gl: WebGLRenderingContext | WebGL2RenderingContext): PixelStats {
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const n = 32;
  const buf = new Uint8Array(4);
  const colors = new Set<number>();
  let nonBlack = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      gl.readPixels(Math.floor(((i + 0.5) / n) * w), Math.floor(((j + 0.5) / n) * h), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      colors.add((buf[0] << 16) | (buf[1] << 8) | buf[2]);
      if (buf[0] + buf[1] + buf[2] > 24) nonBlack++;
    }
  return { distinctColors: colors.size, nonBlack, total: n * n };
}
