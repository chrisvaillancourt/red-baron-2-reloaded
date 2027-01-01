import { graphicsProbe, type GraphicsProbe } from '../../tools/playtest/graphics-probe.mjs';
import { expect, test, type Page } from './fixtures';

/**
 * The leak and stutter checks trust tools/playtest/graphics-probe.mjs to see every graphics device and shader, so
 * prove that it sees a leak, a late shader and a proper release in a real browser, on WebGL 2 and on WebGPU. Without a
 * GPU (CI) there may be no WebGPU adapter: that half is then skipped, and tools/dev/graphics-probe.test.mjs covers its
 * logic with fakes.
 */

type Win = Window & { __graphics: GraphicsProbe; leaked?: unknown; held?: unknown[]; kept?: unknown[] };

async function open(page: Page) {
  await page.addInitScript(graphicsProbe);
  await page.route('**/graphics-probe-page', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>probe</title>' }),
  );
  await page.goto('/graphics-probe-page');
  const cdp = await page.context().newCDPSession(page);
  return {
    seen: async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      return page.evaluate(() => ({
        ...(window as unknown as Win).__graphics.snapshot(),
        built: (window as unknown as Win).__graphics.take(),
      }));
    },
  };
}

test('the graphics probe sees a WebGL 2 leak, a late shader and a release', async ({ page }) => {
  const { seen } = await open(page);
  await page.evaluate(() => {
    const w = window as unknown as Win;
    const link = (gl: WebGL2RenderingContext, name: string) => {
      const program = gl.createProgram();
      const sources: [number, string][] = [
        [gl.VERTEX_SHADER, `#version 300 es\n#define SHADER_NAME ${name}\nvoid main() { gl_Position = vec4(0); }`],
        [gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float;\nout vec4 c;\nvoid main() { c = vec4(1); }'],
      ];
      for (const [type, source] of sources) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
    };
    const context = () => document.createElement('canvas').getContext('webgl2')!;
    const leaked = context();
    w.leaked = leaked;
    link(leaked, 'Loading');
    const released = context();
    link(released, 'Released');
    released.getExtension('WEBGL_lose_context')!.loseContext();
    context(); // dropped without being lost: released once nothing reaches it
    w.kept = [() => link(leaked, 'Late'), () => leaked.getExtension('WEBGL_lose_context')!.loseContext()];
  });
  let s = await seen();
  expect(s.devices.webgl, 'only the leaked context is still live').toEqual({ live: 1, ever: 3 });
  expect(s.built).toEqual(['Loading', 'Released']);

  await page.evaluate(() => ((window as unknown as Win).kept![0] as () => void)());
  s = await seen();
  expect(s.built, 'a shader built after loading').toEqual(['Late']);
  expect(s.shadersBuilt).toBe(3);

  await page.evaluate(() => ((window as unknown as Win).kept![1] as () => void)());
  s = await seen();
  expect(s.devices).toEqual({ live: 0, ever: 3, webgl: { live: 0, ever: 3 }, webgpu: { live: 0, ever: 0 } });
});

test('the graphics probe sees a WebGPU leak, a late pipeline and a release', async ({ page }) => {
  const { seen } = await open(page);
  const adapter = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()));
  test.skip(!adapter, 'no WebGPU adapter in this browser (software drawing?): tools/dev/graphics-probe.test.mjs covers WebGPU with fakes');
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const device = async () => await (await navigator.gpu.requestAdapter())!.requestDevice();
    const code =
      '@vertex fn v() -> @builtin(position) vec4f { return vec4f(0); } @fragment fn f() -> @location(0) vec4f { return vec4f(1); }';
    const render = (d: GPUDevice, label: string): GPURenderPipelineDescriptor => {
      const module = d.createShaderModule({ code });
      return { label, layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } };
    };
    const leaked = await device();
    w.leaked = leaked;
    leaked.createRenderPipeline(render(leaked, 'loading'));
    // Held, as the renderer holds its buffers: a buffer nothing reaches is freed, destroyed or not.
    w.held = [leaked.createBuffer({ size: 4096, usage: GPUBufferUsage.VERTEX })];
    leaked.createBuffer({ size: 1024, usage: GPUBufferUsage.VERTEX }); // dropped
    const spent = leaked.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM });
    w.held.push(spent); // still reachable, but destroyed
    spent.destroy();
    const released = await device();
    await released.createRenderPipelineAsync(render(released, 'released'));
    w.held.push(released.createTexture({ size: [16, 16], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING }));
    released.destroy();
    w.kept = [
      async () => {
        await leaked.createRenderPipelineAsync(render(leaked, 'late'));
        leaked.createComputePipeline({
          label: 'late compute',
          layout: 'auto',
          compute: { module: leaked.createShaderModule({ code: '@compute @workgroup_size(1) fn c() {}' }) },
        });
      },
      () => leaked.destroy(),
    ];
  });
  let s = await seen();
  expect(s.devices.webgpu, 'only the leaked device is still live').toEqual({ live: 1, ever: 2 });
  expect(s.built).toEqual(['loading', 'released']);
  expect(s.gpuBytes, "the leaked device's buffer").toBe(4096);

  await page.evaluate(() => ((window as unknown as Win).kept![0] as () => Promise<void>)());
  s = await seen();
  expect(s.built, 'pipelines built after loading').toEqual(['late', 'late compute']);

  await page.evaluate(() => ((window as unknown as Win).kept![1] as () => void)());
  s = await seen();
  expect(s.devices).toEqual({ live: 0, ever: 2, webgl: { live: 0, ever: 0 }, webgpu: { live: 0, ever: 2 } });
  expect(s.gpuBytes).toBe(0);
});
