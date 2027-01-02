/**
 * A world renderer on WebGPU without a graphics card, for the warm-up's tests (docs/world.md, "Warm-up"): three r188's
 * own pipeline manager and WebGPU pipeline code over a device whose pipelines build when the test says, and a world
 * renderer made without its constructor, with only what prewarm(), whenReady() and the environment map use.
 *
 * A drawing of a mesh does what three's does with its pipeline: ask for it (Renderer.js `_renderObjectDirect`), and
 * draw only once it is ready and did not fail (`Pipelines.isReady`, WebGPUBackend.js `draw`).
 */
import { BufferGeometry, Color, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Vector3, type Camera } from 'three';

/** A mesh the rig draws: its material's name names its pipeline. */
type Drawn = Mesh<BufferGeometry, MeshBasicMaterial>;
import DataMap from 'three/src/renderers/common/DataMap.js';
import Pipelines from 'three/src/renderers/common/Pipelines.js';
import WebGPUBackend from 'three/src/renderers/webgpu/WebGPUBackend.js';
import WebGPUPipelineUtils from 'three/src/renderers/webgpu/utils/WebGPUPipelineUtils.js';
import { WorldRendererImpl } from '../worldRenderer';

/** How the device builds the pipeline with this label: a promise, as `createRenderPipelineAsync` returns. */
export type Compile = (label: string) => Promise<object>;

interface RenderObject {
  object: Drawn;
  material: MeshBasicMaterial;
  geometry: BufferGeometry;
  context: { textures: null };
  getBindings(): [];
  getNodeBuilderState(): { vertexShader: string; fragmentShader: string };
}

const none = (): void => {};
const disposable = { dispose: none };

export function warmupRig(compile: Compile = () => Promise.resolve({})) {
  /** Every pipeline asked of the device, as `async:label` or `blocking:label`. */
  const asked: string[] = [];
  /** Reactions attached to the promises three gives for pipelines being built. */
  let reactions = 0;
  /** The names of the meshes drawn, one for each draw the backend submitted. */
  const draws: string[] = [];
  let errorScope: () => Promise<{ message: string } | null> = () => Promise.resolve(null);
  const device = {
    createRenderPipelineAsync: (d: { label: string }) => (asked.push(`async:${d.label}`), compile(d.label)),
    createRenderPipeline: (d: { label: string }) => (asked.push(`blocking:${d.label}`), {}),
    createPipelineLayout: () => ({}),
    pushErrorScope: none,
    popErrorScope: () => errorScope(),
    queue: { onSubmittedWorkDone: () => Promise.resolve() },
  };
  const backend = Object.assign(new DataMap(), {
    device,
    parameters: {},
    utils: {
      getCurrentColorFormat: () => 'rgba8unorm',
      getCurrentColorSpace: () => 'srgb',
      getCurrentColorFormats: () => ['rgba8unorm'],
      getSampleCountRenderContext: () => 1,
      getCurrentDepthStencilFormat: () => undefined,
      getPrimitiveTopology: () => 'triangle-list',
      getStripIndexFormat: () => undefined,
    },
    attributeUtils: { getVertexBufferLayout: () => [], getVertexBufferLayoutCacheKey: () => '' },
    createProgram(this: DataMap, program: object) {
      this.get(program).module = { module: { getCompilationInfo: () => Promise.resolve({ messages: [] }) } };
    },
    destroyProgram: none,
    destroyPipeline: none,
    needsRenderUpdate: WebGPUBackend.prototype.needsRenderUpdate,
    getRenderCacheKey: WebGPUBackend.prototype.getRenderCacheKey,
    createRenderPipeline: (renderObject: object, promises: Promise<unknown>[] | null) => {
      gpu.createRenderPipeline(renderObject, promises);
      const p = promises?.at(-1);
      if (!p) return;
      const then = p.then.bind(p);
      // oxlint-disable-next-line unicorn/no-thenable -- counts the reactions to three's own promise, which stays one
      p.then = ((...a: Parameters<typeof then>) => (reactions++, then(...a))) as typeof p.then;
    },
  });
  const gpu = new WebGPUPipelineUtils(backend);
  const pipelines = new Pipelines(backend, {}, { createProgram: none, destroyProgram: none });
  const renderObjects = new WeakMap<Drawn, RenderObject>();

  const renderObjectOf = (mesh: Drawn): RenderObject => {
    let ro = renderObjects.get(mesh);
    if (!ro) {
      const material = mesh.material;
      ro = {
        object: mesh,
        material,
        geometry: mesh.geometry,
        context: { textures: null },
        getBindings: () => [],
        getNodeBuilderState: () => ({ vertexShader: 'vs', fragmentShader: material.name }),
      };
      renderObjects.set(mesh, ro);
    }
    return ro;
  };
  /** Draw `mesh` as three does. */
  const draw = (mesh: Drawn): void => {
    const ro = renderObjectOf(mesh);
    pipelines.updateForRender(ro);
    const pipeline = pipelines.get(ro).pipeline;
    if (pipelines.isReady(ro) && pipeline && backend.get(pipeline).error !== true) draws.push(mesh.material.name);
  };
  /** Nothing uses `mesh`'s pipeline any more, as when it is disposed. */
  const release = (mesh: Drawn): void => void pipelines.delete(renderObjectOf(mesh));
  const mesh = (name: string): Drawn => new Mesh(undefined, new MeshBasicMaterial({ name }));

  const renderer = {
    _pipelines: pipelines,
    backend,
    info: { reset: none, render: {} },
    domElement: { height: 720 },
    dispose: () => (pipelines.dispose(), Promise.resolve()),
  };

  /** What the world's frame draws: the scene's output, drawn through the canvas pass. */
  const output = mesh('canvas');
  const frame: Drawn[] = [output];
  let end = none;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const world = Object.assign(Object.create(WorldRendererImpl.prototype) as object, {
    backend: 'webgpu',
    renderer,
    scene: new Scene(),
    deviceLost: false,
    disposed: false,
    ended,
    end,
    envBuilt: null,
    envPending: false,
    envError: null,
    paintWarm: null,
    // Its own values of the uniforms every world shares (applySharedUniforms).
    sharedOwn: {
      roofSnow: 0,
      density: 0,
      haze: new Color(),
      whiteOut: 0,
      sunGlow: new Color(),
      shaftDepth: 0,
      airRayleigh: 0,
      airMie: 0,
    },
    sunDirection: new Vector3(0, 1, 0),
    sun: { color: new Color(), intensity: 1 },
    warming: false,
    lastFrame: 0,
    frameTimes: [],
    timings: {},
    lastCpu: {},
    far: 130_000,
    overlay: null,
    terrain: { group: new Group(), whenReady: () => Promise.resolve(), update: none, ...disposable },
    craterGrids: { whenReady: () => Promise.resolve(), ...disposable },
    terrainMaterial: { painted: null },
    trees: { pendingCount: 0, ...disposable },
    towns: { nearPendingCount: 0, ...disposable },
    hedges: { nearPendingCount: 0, ...disposable },
    output: { render: () => frame.forEach(draw), ...disposable },
    pmrem: disposable,
    mask: { texture: disposable },
    grainTexture: disposable,
    effects: disposable,
    clouds: { ready: Promise.resolve(), prepare: none, drawAfresh: none, ...disposable },
    cloudShadows: disposable,
  }) as unknown as WorldRendererImpl;
  const camera: Camera = new PerspectiveCamera(60, 1, 0.2, 130_000);
  return {
    world,
    /** The world's private state, as the tests set and read it. */
    inside: world as unknown as Record<string, unknown>,
    camera,
    renderer,
    backend,
    pipelines,
    asked,
    draws,
    frame,
    output,
    mesh,
    draw,
    release,
    renderObjectOf,
    reactions: () => reactions,
    /** Make every blocking pipeline fail validation, as its error scope reports. */
    failScope: (message: string) => (errorScope = () => Promise.resolve({ message })),
  };
}
