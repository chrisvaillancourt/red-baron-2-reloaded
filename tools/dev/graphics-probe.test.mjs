import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { graphicsProbe } from '../playtest/graphics-probe.mjs';

// The real browsers are in tests/e2e/graphics-probe.spec.ts. CI draws in software, where WebGPU may
// have no adapter, so these fakes are what covers the WebGPU half there.

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');
/** Collect garbage after the current task, so nothing on this stack still holds what was dropped. */
const collect = async () => {
  await new Promise((r) => setTimeout(r, 0));
  gc();
  await new Promise((r) => setTimeout(r, 0));
  gc();
};

function fakeWebGPU() {
  class GPUBuffer {
    destroy() {}
  }
  class GPUTexture {
    destroy() {}
  }
  class GPUDevice {
    constructor() {
      this.lost = new Promise((resolve) => {
        this.lose = (reason) => resolve({ reason });
      });
    }
    destroy() {
      this.lose('destroyed');
    }
    createRenderPipeline(d) {
      return { label: d?.label };
    }
    createRenderPipelineAsync(d) {
      return Promise.resolve({ label: d?.label });
    }
    createComputePipeline(d) {
      return { label: d?.label };
    }
    createComputePipelineAsync(d) {
      return Promise.resolve({ label: d?.label });
    }
    createBuffer() {
      return new GPUBuffer();
    }
    createTexture() {
      return new GPUTexture();
    }
  }
  class GPUAdapter {
    async requestDevice() {
      return new GPUDevice();
    }
  }
  return { GPUAdapter, GPUDevice, GPUBuffer, GPUTexture };
}

function fakeWebGL() {
  class WebGL2RenderingContext {
    lost = false;
    isContextLost() {
      return this.lost;
    }
    getAttachedShaders(program) {
      return program.shaders;
    }
    getShaderSource(shader) {
      return shader;
    }
    linkProgram() {}
  }
  class HTMLCanvasElement {
    getContext(id) {
      if (id !== 'webgl2') return null;
      this.context ??= new WebGL2RenderingContext();
      return this.context;
    }
  }
  return { HTMLCanvasElement, WebGL2RenderingContext };
}

function install(classes) {
  const scope = { ...classes };
  graphicsProbe({ scope });
  return { scope, probe: scope.__graphics };
}

test('a WebGPU device stays live until it is destroyed or lost', async () => {
  const { scope, probe } = install(fakeWebGPU());
  const adapter = new scope.GPUAdapter();
  const leaked = await adapter.requestDevice();
  const destroyed = await adapter.requestDevice();
  const lost = await adapter.requestDevice();
  assert.deepEqual(probe.devices().webgpu, { live: 3, ever: 3 });
  destroyed.destroy();
  assert.deepEqual(probe.devices().webgpu, { live: 2, ever: 3 }, 'destroy() counts at once, before `lost` settles');
  lost.lose('unknown');
  await Promise.resolve();
  assert.deepEqual(probe.devices(), { live: 1, ever: 3, webgl: { live: 0, ever: 0 }, webgpu: { live: 1, ever: 3 } });
  assert.ok(leaked, 'the leak is still held here');
});

test('names every WebGPU pipeline built, in order, by its label', async () => {
  const { scope, probe } = install(fakeWebGPU());
  const device = await new scope.GPUAdapter().requestDevice();
  device.createRenderPipeline({ label: 'renderPipeline_MeshStandardMaterial_7' });
  assert.deepEqual(probe.take(), ['renderPipeline_MeshStandardMaterial_7']);
  await device.createRenderPipelineAsync({ label: 'sky' });
  device.createComputePipeline({ label: 'particles' });
  await device.createComputePipelineAsync({});
  assert.deepEqual(probe.take(), ['sky', 'particles', 'unnamed']);
  assert.deepEqual(probe.take(), []);
  assert.equal(probe.shadersBuilt(), 4);
});

test('tells the pipelines no frame waits for from those that block', async () => {
  const { scope, probe } = install({ ...fakeWebGPU(), ...fakeWebGL() });
  const device = await new scope.GPUAdapter().requestDevice();
  device.createRenderPipeline({ label: 'sky' });
  await device.createRenderPipelineAsync({ label: 'smoke' });
  await device.createComputePipelineAsync({ label: 'particles' });
  new scope.HTMLCanvasElement().getContext('webgl2').linkProgram({ shaders: ['#define SHADER_NAME Terrain'] });
  assert.deepEqual(probe.takeEach(), [
    { name: 'sky', blocking: true },
    { name: 'smoke', blocking: false },
    { name: 'particles', blocking: false },
    { name: 'Terrain', blocking: true },
  ]);
  assert.deepEqual(probe.take(), [], 'take and takeEach empty the same list');
});

test('counts WebGPU memory until a buffer or texture is destroyed, or its device is', async () => {
  const { scope, probe } = install(fakeWebGPU());
  const device = await new scope.GPUAdapter().requestDevice();
  const buffer = device.createBuffer({ size: 1024 });
  const texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', mipLevelCount: 3 }); // 16 + 4 + 1 texels
  device.createTexture({ size: { width: 2, height: 2, depthOrArrayLayers: 2 }, format: 'rgba16float', sampleCount: 4 });
  assert.equal(probe.gpuBytes(), 1024 + 21 * 4 + 8 * 8 * 4);
  buffer.destroy();
  texture.destroy();
  assert.equal(probe.gpuBytes(), 8 * 8 * 4);
  device.destroy();
  assert.equal(probe.gpuBytes(), 0);
});

test('names every WebGL program linked, and counts a context once', () => {
  const { scope, probe } = install(fakeWebGL());
  const canvas = new scope.HTMLCanvasElement();
  const gl = canvas.getContext('webgl2');
  assert.equal(canvas.getContext('webgl2'), gl);
  gl.linkProgram({ shaders: ['#define SHADER_NAME Terrain\nvoid main() {}', 'void main() {}'] });
  gl.linkProgram({ shaders: ['#define SHADER_TYPE MeshBasicMaterial\n'] });
  gl.linkProgram({ shaders: [] });
  assert.deepEqual(probe.take(), ['Terrain', 'MeshBasicMaterial', 'unnamed']);
  assert.deepEqual(probe.devices().webgl, { live: 1, ever: 1 });
  gl.lost = true;
  assert.deepEqual(probe.devices().webgl, { live: 0, ever: 1 });
});

test('holds nothing alive itself', async () => {
  const { scope, probe } = install({ ...fakeWebGPU(), ...fakeWebGL() });
  await (async () => {
    const device = await new scope.GPUAdapter().requestDevice();
    device.createBuffer({ size: 64 });
    new scope.HTMLCanvasElement().getContext('webgl2');
  })();
  await collect();
  assert.deepEqual(probe.devices(), { live: 0, ever: 2, webgl: { live: 0, ever: 1 }, webgpu: { live: 0, ever: 1 } });
  assert.equal(probe.gpuBytes(), 0);
});

test('sees nothing where there are no graphics classes, which a check must treat as blind', () => {
  const { probe } = install({});
  assert.deepEqual(probe.snapshot(), {
    devices: { live: 0, ever: 0, webgl: { live: 0, ever: 0 }, webgpu: { live: 0, ever: 0 } },
    shadersBuilt: 0,
    gpuBytes: 0,
  });
});
