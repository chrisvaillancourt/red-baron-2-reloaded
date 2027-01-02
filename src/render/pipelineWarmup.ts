/**
 * Warm-up drawings: drawings behind the loading screen that build pipelines in parallel (docs/world.md, "Warm-up").
 *
 * three builds a pipeline the first time something is drawn with it, with the blocking call (WebGPU's
 * `createRenderPipeline`, or a WebGL program linked and checked at once). The graphics process then compiles those one
 * after another, and the next frame waits for all of them: on a first load after a release, when no driver cache knows
 * the shaders, 52 of a flight's 61 on High held the loading screen for about ten seconds (D-156). Only `compileAsync` asks the parallel way, and it
 * sees only one scene in one render target: not the shadow map, the glow's passes or the pass that draws to the canvas,
 * which three draws from inside the drawing.
 *
 * `drawWarming` runs a real drawing with every new pipeline asked for the parallel way (`createRenderPipelineAsync`,
 * or KHR_parallel_shader_compile on the fallback), so the pipelines are exactly those the same drawing needs later:
 * same render target, sample count, lights, side and pass. What would need a pipeline still compiling is left out of
 * that drawing, so such a drawing is fit only for a loading screen, and only where the next one draws it all again.
 *
 * A pipeline that fails to build counts as built, as it does for the blocking call: three logs the failure with the
 * pipeline's name and never draws with it.
 */
import type { WebGPURenderer } from 'three/webgpu';

type Pipeline = object;
interface PipelinesLike {
  getForRender(renderObject: unknown, promises?: Promise<unknown>[] | null): unknown;
  updateForRender(renderObject: unknown): unknown;
  /** The render object's data: its pipeline. */
  get(renderObject: unknown): { pipeline?: Pipeline };
  /** Called once nothing uses `pipeline` any more. */
  _releasePipeline(pipeline: Pipeline): void;
}
interface WithPipelines {
  _pipelines?: PipelinesLike;
}

/** A pipeline asked for: `done` resolves once it is built, or failed, or no longer used; `end` resolves it. */
interface Asked {
  done: Promise<void>;
  end: () => void;
}

/** Pipelines asked for by warm-up drawings and not yet done, by renderer. */
const open = new WeakMap<WebGPURenderer, Map<Pipeline, Asked>>();

function pipelinesOf(renderer: WebGPURenderer): PipelinesLike | null {
  const p = (renderer as unknown as WithPipelines)._pipelines;
  const has = (k: keyof PipelinesLike) => typeof p?.[k] === 'function';
  return p && has('getForRender') && has('updateForRender') && has('get') && has('_releasePipeline') ? p : null;
}

/**
 * Whether this version of three has what `drawWarming` needs: the renderer's pipeline manager, private in r188
 * (Renderer.js `_pipelines`, Pipelines.js), whose `updateForRender(renderObject)` the drawing calls, whose
 * `getForRender(renderObject, promises)` asks the parallel way when given a list, and whose `_releasePipeline` says
 * when nothing uses a pipeline any more. A test fails if that goes away.
 */
export function canDrawWarming(renderer: WebGPURenderer): boolean {
  return pipelinesOf(renderer) !== null;
}

/**
 * Run `draw` as a warm-up drawing (see above). Returns a promise for the pipelines it asked for, with how many there
 * were (none when it drew nothing new), or null when it drew as a plain drawing: when this three lacks what it needs,
 * or inside another warm-up drawing, which then waits for them. `pipelinesBuilt` waits for those of every warm-up
 * drawing so far. Nothing polls: each pipeline's promise gets one reaction, and a release ends the wait for it.
 */
export function drawWarming(renderer: WebGPURenderer, draw: () => void): Promise<number> | null {
  const pipelines = pipelinesOf(renderer);
  if (!pipelines || Object.prototype.hasOwnProperty.call(pipelines, 'updateForRender')) {
    draw();
    return null;
  }
  let waiting = open.get(renderer);
  if (!waiting) open.set(renderer, (waiting = new Map()));
  const w = waiting;
  const mine: Promise<void>[] = [];
  const promises: Promise<unknown>[] = [];
  const own = pipelines.getForRender;
  pipelines.updateForRender = function (this: PipelinesLike, renderObject: unknown) {
    const before = promises.length;
    const result = own.call(this, renderObject, promises);
    const pipeline = this.get(renderObject).pipeline;
    if (pipeline && promises.length > before) {
      const a = ask(pipelines, w, pipeline);
      void Promise.all(promises.slice(before)).then(a.end, a.end);
      mine.push(a.done);
    }
    return result;
  };
  try {
    draw();
  } finally {
    delete (pipelines as Partial<PipelinesLike>).updateForRender; // the prototype's again
  }
  return Promise.all(mine).then(() => mine.length);
}

/**
 * Open `pipeline` in `w`. While any is open, three's release of a pipeline ends it too: nothing uses it any more (an
 * object disposed, or given another material, while its pipeline compiled), and the fallback then never finishes one
 * it deleted meanwhile.
 */
function ask(pipelines: PipelinesLike, w: Map<Pipeline, Asked>, pipeline: Pipeline): Asked {
  let resolve = (): void => {};
  const done = new Promise<void>((r) => (resolve = r));
  const a: Asked = {
    done,
    end: () => {
      if (w.get(pipeline) === a) w.delete(pipeline);
      if (!w.size) delete (pipelines as Partial<PipelinesLike>)._releasePipeline; // the prototype's again
      resolve();
    },
  };
  w.set(pipeline, a);
  if (!Object.prototype.hasOwnProperty.call(pipelines, '_releasePipeline')) {
    const release = pipelines._releasePipeline;
    pipelines._releasePipeline = function (this: PipelinesLike, p: Pipeline) {
      release.call(this, p);
      w.get(p)?.end();
    };
  }
  return a;
}

/** Whether a pipeline that `renderer`'s warm-up drawings asked for is still being built. */
export function pipelinesPending(renderer: WebGPURenderer): boolean {
  return !!open.get(renderer)?.size;
}

/** Resolves once every pipeline asked for by `renderer`'s warm-up drawings so far is built, failed or no longer used. */
export async function pipelinesBuilt(renderer: WebGPURenderer): Promise<void> {
  await Promise.all([...(open.get(renderer)?.values() ?? [])].map((a) => a.done));
}
