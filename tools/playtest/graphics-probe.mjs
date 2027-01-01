// What a page's graphics are doing, on WebGL and on WebGPU, for the checks that watch for leaks and
// stutter (tests/e2e/soak.spec.ts, tools/playtest/perf-check.mjs).
//
//   await context.addInitScript(graphicsProbe); // before the app's first script
//   await page.evaluate(() => window.__graphics.snapshot());
//
// `graphicsProbe` is self-contained, because Playwright sends it to the page as source text: it may
// use nothing from this module. It holds every context, device, buffer and texture only weakly, so
// that it can't keep alive what it is meant to see released.
//
// A check built on it must fail when the probe saw nothing: no device ever made, or no shader built
// while the game loaded, means the probe was blind (say, the game moved to an API it doesn't wrap),
// not that the game is clean.

/**
 * Installs `__graphics` on the page (or on `options.scope`, for tests with fake graphics classes):
 * - `devices()`: `{ live, ever, webgl: { live, ever }, webgpu: { live, ever } }`. A WebGL context is
 *   live while it is still reachable and not lost; a WebGPU device while it is reachable and neither
 *   destroyed nor lost.
 * - `shadersBuilt()`: how many WebGL programs were linked and WebGPU pipelines created, ever.
 * - `take()`: the names of those built since the last `take()` or `takeEach()`, oldest first. WebGL programs are
 *   named by their `SHADER_NAME` or `SHADER_TYPE` define, WebGPU pipelines by their label.
 * - `takeEach()`: the same, as `{ name, blocking }`. WebGPU pipelines made with `createRenderPipelineAsync` or
 *   `createComputePipelineAsync` are not blocking: they compile without holding up a frame.
 * - `gpuBytes()`: an estimate of the memory held by WebGPU buffers and textures that were created
 *   and neither destroyed, collected, nor freed with their device. WebGL memory isn't counted.
 * - `snapshot()`: all of the above but `take()`, as one plain object.
 */
export function graphicsProbe(options) {
  const g = options?.scope ?? globalThis;
  if (g.__graphics) return;
  const devices = new Set(); // { kind, ref, dead }
  const deviceRecords = new WeakMap(); // GPUDevice -> its record
  const seen = new WeakSet(); // WebGL contexts already counted (getContext returns the same one again)
  const ever = { webgl: 0, webgpu: 0 };
  const pending = []; // { name, blocking }
  // A name cut from a shader's source can keep that whole source alive (V8 slices strings), so keep a copy.
  const name = (s) => JSON.parse(JSON.stringify(String(s)));
  let built = 0;
  const held = new Set(); // { ref, bytes, device }
  const heldRecords = new WeakMap(); // GPUBuffer or GPUTexture -> its record

  const track = (kind, object) => {
    const record = { kind, ref: new WeakRef(object), dead: false };
    devices.add(record);
    ever[kind]++;
    return record;
  };

  // WebGL: contexts from canvases, and programs linked in them.
  for (const Canvas of [g.HTMLCanvasElement, g.OffscreenCanvas]) {
    const proto = Canvas?.prototype;
    if (!proto?.getContext) continue;
    const getContext = proto.getContext;
    proto.getContext = function (id, ...rest) {
      const context = getContext.call(this, id, ...rest);
      if (context && (id === 'webgl2' || id === 'webgl' || id === 'experimental-webgl') && !seen.has(context)) {
        seen.add(context);
        track('webgl', context);
      }
      return context;
    };
  }
  for (const GL of [g.WebGLRenderingContext, g.WebGL2RenderingContext]) {
    const proto = GL?.prototype;
    if (!proto?.linkProgram) continue;
    const linkProgram = proto.linkProgram;
    proto.linkProgram = function (program) {
      const source = (this.getAttachedShaders(program) ?? []).map((s) => this.getShaderSource(s) ?? '').join('\n');
      const define = (key) => new RegExp(`#define ${key} (\\S+)`).exec(source)?.[1];
      built++;
      pending.push({ name: name(define('SHADER_NAME') ?? define('SHADER_TYPE') ?? 'unnamed'), blocking: true });
      return linkProgram.call(this, program);
    };
  }

  // WebGPU: devices from adapters, pipelines, buffers and textures made on them.
  const adapter = g.GPUAdapter?.prototype;
  if (adapter?.requestDevice) {
    const requestDevice = adapter.requestDevice;
    adapter.requestDevice = async function (...args) {
      const device = await requestDevice.apply(this, args);
      if (device && !deviceRecords.has(device)) {
        const record = track('webgpu', device);
        deviceRecords.set(device, record);
        // The callback holds the record, never the device.
        device.lost?.then(() => {
          record.dead = true;
        });
      }
      return device;
    };
  }
  const gpu = g.GPUDevice?.prototype;
  if (gpu) {
    const wrap = (name, after) => {
      const original = gpu[name];
      if (typeof original !== 'function') return;
      gpu[name] = function (...args) {
        const result = original.apply(this, args);
        after(this, args[0], result);
        return result;
      };
    };
    // A pipeline made with the Async calls compiles off the main thread: no frame waits for it.
    const pipeline = (blocking) => (_device, descriptor) => {
      built++;
      pending.push({ name: name(descriptor?.label || 'unnamed'), blocking });
    };
    for (const kind of ['Render', 'Compute']) {
      wrap(`create${kind}Pipeline`, pipeline(true));
      wrap(`create${kind}PipelineAsync`, pipeline(false));
    }
    wrap('destroy', (device) => {
      const record = deviceRecords.get(device);
      if (record) record.dead = true;
    });
    const hold = (device, object, bytes) => {
      if (!object || !(bytes > 0)) return;
      const record = { ref: new WeakRef(object), bytes, device: deviceRecords.get(device) };
      held.add(record);
      heldRecords.set(object, record);
    };
    wrap('createBuffer', (device, descriptor, buffer) => hold(device, buffer, Number(descriptor?.size) || 0));
    wrap('createTexture', (device, descriptor, texture) => hold(device, texture, textureBytes(descriptor)));
    for (const Resource of [g.GPUBuffer, g.GPUTexture]) {
      const proto = Resource?.prototype;
      if (typeof proto?.destroy !== 'function') continue;
      const destroy = proto.destroy;
      proto.destroy = function (...args) {
        const record = heldRecords.get(this);
        if (record) held.delete(record);
        return destroy.apply(this, args);
      };
    }
  }

  /** Bytes for a texture's every mip level and sample, from its format's size per texel. */
  function textureBytes(descriptor) {
    const size = descriptor?.size ?? {};
    const [w, h = 1, d = 1] = Array.isArray(size) ? size : [size.width, size.height, size.depthOrArrayLayers];
    const format = String(descriptor?.format ?? '');
    const perTexel =
      /^(r8|stencil8)/.test(format) || /^(bc|etc2|eac|astc)/.test(format)
        ? 1
        : /^(rg8|r16|depth16)/.test(format)
          ? 2
          : /^(rgba16|rg32)|depth32float-stencil8/.test(format)
            ? 8
            : format.startsWith('rgba32')
              ? 16
              : 4;
    let bytes = 0;
    for (let level = 0; level < (descriptor?.mipLevelCount ?? 1); level++) {
      const layers = descriptor?.dimension === '3d' ? Math.max(1, (d ?? 1) >> level) : (d ?? 1);
      bytes += Math.max(1, (w ?? 0) >> level) * Math.max(1, (h ?? 1) >> level) * layers;
    }
    return bytes * perTexel * (descriptor?.sampleCount ?? 1);
  }

  const alive = (record) => {
    const object = record.ref.deref();
    if (!object || record.dead) return false;
    return record.kind === 'webgl' ? !object.isContextLost() : true;
  };
  const probe = {
    devices() {
      const out = { live: 0, ever: ever.webgl + ever.webgpu, webgl: { live: 0, ever: ever.webgl }, webgpu: { live: 0, ever: ever.webgpu } };
      for (const record of devices) {
        if (!alive(record)) devices.delete(record);
        else {
          out.live++;
          out[record.kind].live++;
        }
      }
      return out;
    },
    shadersBuilt: () => built,
    take: () => pending.splice(0).map((p) => p.name),
    takeEach: () => pending.splice(0),
    gpuBytes() {
      let bytes = 0;
      for (const record of held) {
        if (!record.ref.deref() || (record.device && !alive(record.device))) held.delete(record);
        else bytes += record.bytes;
      }
      return bytes;
    },
    snapshot: () => ({ devices: probe.devices(), shadersBuilt: built, gpuBytes: probe.gpuBytes() }),
  };
  Object.defineProperty(g, '__graphics', { value: probe, configurable: true });
}
