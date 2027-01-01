/**
 * Starting three's WebGPURenderer: which backend, which depth mode, and what to report about them.
 *
 * The backend is automatic (native WebGPU, else three's WebGL 2 fallback). `?renderer=webgpu` or
 * `?renderer=webgl` in the page URL forces one, in development and production builds alike, for tests
 * and comparisons. Forcing WebGPU where it is missing fails the start instead of falling back quietly.
 *
 * Depth: reversed on WebGPU, and on the fallback when the browser has `EXT_clip_control`; logarithmic
 * otherwise. Asking three for both does exactly that: the WebGL backend turns reversed depth off without
 * the extension, and `init()` drops logarithmic depth only while reversed depth is still on
 * (three/src/renderers/common/Renderer.js, `init`).
 */
import { WebGPURenderer } from 'three/webgpu';
import { applySettled } from './nodes/settled';

export type RendererBackend = 'webgpu' | 'webgl';
export type DepthMode = 'reversed' | 'logarithmic' | 'standard';

/** What the URL asks for: a forced backend, or null for automatic. */
export function requestedBackend(search: string = globalThis.location?.search ?? ''): RendererBackend | null {
  const v = new URLSearchParams(search).get('renderer');
  return v === 'webgpu' || v === 'webgl' ? v : null;
}

export interface GpuRendererOptions {
  antialias: boolean;
  /** Forced backend; null or absent = automatic (or the URL's choice). */
  backend?: RendererBackend | null;
}

/** The backend a started renderer ended up on. */
export function backendOf(renderer: WebGPURenderer): RendererBackend {
  return (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'webgl';
}

export function depthModeOf(renderer: WebGPURenderer): DepthMode {
  return renderer.reversedDepthBuffer ? 'reversed' : renderer.logarithmicDepthBuffer ? 'logarithmic' : 'standard';
}

/**
 * Build and start a renderer on `canvas`. Resolves once `init()` is done (PMREM, compileAsync and
 * rendering all need that), or rejects; a rejected start leaves nothing to release but the canvas.
 */
export async function createGpuRenderer(canvas: HTMLCanvasElement, opts: GpuRendererOptions): Promise<WebGPURenderer> {
  const backend = opts.backend ?? requestedBackend();
  if (backend === 'webgpu' && !(navigator as Navigator & { gpu?: unknown }).gpu)
    throw new Error('WebGPU was asked for (?renderer=webgpu) but this browser has no WebGPU.');
  const renderer = new WebGPURenderer({
    canvas,
    antialias: opts.antialias,
    powerPreference: 'high-performance',
    // Opaque canvas: otherwise WebGPU composites it premultiplied with the page, and anything that writes alpha
    // below 1 (winter crowns through alpha-to-coverage) lets the page show through.
    alpha: false,
    forceWebGL: backend === 'webgl',
    reversedDepthBuffer: true,
    logarithmicDepthBuffer: true,
    stencil: false,
  });
  try {
    await renderer.init();
  } catch (e) {
    releaseRenderer(renderer);
    throw e;
  }
  if (backend === 'webgpu' && backendOf(renderer) !== 'webgpu') {
    releaseRenderer(renderer);
    throw new Error('WebGPU was asked for (?renderer=webgpu) but no WebGPU adapter was available.');
  }
  // Every preset draws its scene into half-float targets, and the painted ground writes a half-float layer: a WebGL 2
  // that can't render into floating-point color would show a black picture, so it is refused in words instead.
  const gl = (renderer.backend as { gl?: WebGL2RenderingContext }).gl;
  if (gl && !gl.getExtension('EXT_color_buffer_half_float') && !gl.getExtension('EXT_color_buffer_float')) {
    releaseRenderer(renderer);
    throw new Error(
      "This browser's WebGL 2 can't draw into floating-point color buffers, which the game needs. A browser with WebGPU, or another graphics driver, should work.",
    );
  }
  applySettled(renderer); // materials marked with settle() are refreshed only when they change (nodes/settled.ts)
  return renderer;
}

interface WithNodeFrame {
  _nodes?: { nodeFrame?: { update(deltaTime?: number): void } };
}

/**
 * Start a new node frame, so the next draw really draws. three advances its node frame only in its own
 * animation loop, and a pass node (`pass()` in a RenderPipeline) draws its scene once per node frame: a second
 * `render()` before the next animation frame would show the old picture. Prewarm, Airfield Defense and the
 * timing tools draw several times a frame. `_nodes` is private in r188 (Renderer.js); this reads it defensively.
 */
export function advanceNodeFrame(renderer: WebGPURenderer): void {
  (renderer as unknown as WithNodeFrame)._nodes?.nodeFrame?.update();
}

/**
 * Resolve once the graphics card has finished the work submitted so far (the first frame with a cold cache
 * takes it seconds), so that time is spent behind the loading screen. WebGPU: the queue's own promise. The
 * fallback: a fence, polled, since `gl.finish()` returns early in some browsers. Gives up after `timeoutMs`.
 */
export async function waitForGpu(renderer: WebGPURenderer, timeoutMs = 8000): Promise<void> {
  const backend = renderer.backend as { device?: GPUDevice; gl?: WebGL2RenderingContext };
  if (backend.device) {
    await Promise.race([backend.device.queue.onSubmittedWorkDone(), sleep(timeoutMs)]);
    return;
  }
  const gl = backend.gl;
  if (!gl || gl.isContextLost()) return;
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return;
  gl.flush();
  const t0 = performance.now();
  try {
    while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED && performance.now() - t0 < timeoutMs && !gl.isContextLost())
      await sleep(4);
  } finally {
    gl.deleteSync(sync);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Dispose a renderer and free its device now. Each flight gets a fresh canvas and device: release it
 * now rather than when the canvas is garbage-collected, since browsers cap live WebGL contexts (about 16)
 * and hold the GPU memory meanwhile. three destroys a WebGPU device it asked for itself, but loses a
 * WebGL context only on a canvas it made, so the fallback's is lost here.
 */
export function releaseRenderer(renderer: WebGPURenderer): void {
  const gl = (renderer.backend as { gl?: WebGL2RenderingContext }).gl;
  void renderer
    .dispose()
    .catch((e: unknown) => console.warn('[render] renderer dispose failed', e))
    .finally(() => {
      if (gl && !gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
    });
}
