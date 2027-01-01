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
    forceWebGL: backend === 'webgl',
    reversedDepthBuffer: true,
    logarithmicDepthBuffer: true,
    stencil: false,
  });
  try {
    await renderer.init();
  } catch (e) {
    void renderer.dispose();
    throw e;
  }
  if (backend === 'webgpu' && backendOf(renderer) !== 'webgpu') {
    void renderer.dispose();
    throw new Error('WebGPU was asked for (?renderer=webgpu) but no WebGPU adapter was available.');
  }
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
