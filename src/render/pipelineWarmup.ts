/**
 * Warm-up drawings: drawings behind the loading screen that build pipelines in parallel (docs/world.md, "Warm-up").
 *
 * three builds a pipeline the first time something is drawn with it, with the blocking call (WebGPU's
 * `createRenderPipeline`, or a WebGL program linked and checked at once). The graphics process then compiles those one
 * after another, and the next frame waits for all of them: on a first load after a release, when no driver cache knows
 * the shaders, 58 of them held the loading screen for about ten seconds. Only `compileAsync` asks the parallel way, and it
 * sees only one scene in one render target: not the shadow map, the glow's passes or the pass that draws to the canvas,
 * which three draws from inside the drawing.
 *
 * `drawWarming` runs a real drawing with every new pipeline asked for the parallel way (`createRenderPipelineAsync`,
 * or KHR_parallel_shader_compile on the fallback), so the pipelines are exactly those the same drawing needs later:
 * same render target, sample count, lights, side and pass. What would need a pipeline still compiling is left out of
 * that drawing, so such a drawing is fit only for a loading screen, and only where the next one draws it all again.
 */
import type { WebGPURenderer } from 'three/webgpu';

interface PipelinesLike {
  getForRender(renderObject: unknown, promises?: Promise<unknown>[] | null): unknown;
  updateForRender(renderObject: unknown): unknown;
  /** The render object's data: its pipeline, which counts the render objects using it. */
  get(renderObject: unknown): { pipeline?: { usedTimes: number } };
}
interface WithPipelines {
  _pipelines?: PipelinesLike;
}

/** A pipeline asked for: built once `done`, or no longer wanted once nothing uses it. */
interface Asked {
  promise: Promise<unknown>;
  done: boolean;
  pipeline: { usedTimes: number } | undefined;
}

/** Pipelines asked for by warm-up drawings and not yet built, by renderer. */
const pending = new WeakMap<WebGPURenderer, Set<Asked>>();

function pipelinesOf(renderer: WebGPURenderer): PipelinesLike | null {
  const p = (renderer as unknown as WithPipelines)._pipelines;
  return p && typeof p.getForRender === 'function' && typeof p.updateForRender === 'function' && typeof p.get === 'function' ? p : null;
}

/**
 * Whether this version of three has what `drawWarming` needs: the renderer's pipeline manager, private in r188
 * (Renderer.js `_pipelines`, Pipelines.js), whose `updateForRender(renderObject)` the drawing calls and whose
 * `getForRender(renderObject, promises)` asks the parallel way when given a list. A test fails if that goes away.
 */
export function canDrawWarming(renderer: WebGPURenderer): boolean {
  return pipelinesOf(renderer) !== null;
}

/**
 * Run `draw` as a warm-up drawing (see above). Returns a promise for the pipelines it asked for, with how many there
 * were (none when it drew nothing new), or null when it drew as a plain drawing: when this three lacks what it needs,
 * or inside another warm-up drawing, which then waits for them. `pipelinesBuilt` waits for those of every warm-up
 * drawing so far.
 */
export function drawWarming(renderer: WebGPURenderer, draw: () => void): Promise<number> | null {
  const pipelines = pipelinesOf(renderer);
  if (!pipelines || Object.prototype.hasOwnProperty.call(pipelines, 'updateForRender')) {
    draw();
    return null;
  }
  let waiting = pending.get(renderer);
  if (!waiting) pending.set(renderer, (waiting = new Set()));
  const w = waiting;
  const mine: Asked[] = [];
  const promises: Promise<unknown>[] = [];
  const own = pipelines.getForRender;
  pipelines.updateForRender = function (this: PipelinesLike, renderObject: unknown) {
    const before = promises.length;
    const result = own.call(this, renderObject, promises);
    for (const promise of promises.slice(before)) {
      const a: Asked = { promise, done: false, pipeline: this.get(renderObject).pipeline };
      const settle = (): void => {
        a.done = true;
        w.delete(a);
      };
      promise.then(settle, settle);
      mine.push(a);
      w.add(a);
    }
    return result;
  };
  try {
    draw();
  } finally {
    delete (pipelines as Partial<PipelinesLike>).updateForRender; // the prototype's again
  }
  return settled(mine).then(() => mine.length);
}

/**
 * Resolves once each of `asked` is built or no longer used. three releases a pipeline that nothing uses any more (an
 * object disposed, or given another material, while its pipeline compiled), and the fallback then never finishes one it
 * deleted while it compiled: its promise never resolves.
 */
async function settled(asked: Iterable<Asked>): Promise<void> {
  for (;;) {
    const open = [...asked].filter((a) => !a.done && (a.pipeline?.usedTimes ?? 1) > 0);
    if (!open.length) return;
    await Promise.race([Promise.all(open.map((a) => a.promise)), new Promise((r) => setTimeout(r, 50))]);
  }
}

/** Resolves once every pipeline asked for by `renderer`'s warm-up drawings so far is built or no longer used. */
export async function pipelinesBuilt(renderer: WebGPURenderer): Promise<void> {
  const waiting = pending.get(renderer);
  if (waiting) await settled(waiting);
}
