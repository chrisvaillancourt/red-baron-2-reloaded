// Typings for the parts of three r188's WebGPU renderer that warmupRig.ts builds a renderer from. @types/three
// doesn't declare these modules; they are private to three, so only tests use them.
declare module 'three/src/renderers/common/DataMap.js' {
  export default class DataMap {
    get(object: object): Record<string, unknown>;
    delete(object: object): unknown;
  }
}
declare module 'three/src/renderers/common/Pipelines.js' {
  export default class Pipelines {
    constructor(backend: object, nodes: object, info: object);
    get(renderObject: object): { pipeline?: { usedTimes: number } };
    getForRender(renderObject: object, promises?: Promise<unknown>[] | null): object;
    updateForRender(renderObject: object): void;
    isReady(renderObject: object): boolean;
    delete(renderObject: object): unknown;
    dispose(): void;
  }
}
declare module 'three/src/renderers/webgpu/utils/WebGPUPipelineUtils.js' {
  export default class WebGPUPipelineUtils {
    constructor(backend: object);
    createRenderPipeline(renderObject: object, promises: Promise<unknown>[] | null): void;
  }
}
declare module 'three/src/renderers/webgpu/WebGPUBackend.js' {
  export default class WebGPUBackend {
    needsRenderUpdate(renderObject: object): boolean;
    getRenderCacheKey(renderObject: object): string;
  }
}
