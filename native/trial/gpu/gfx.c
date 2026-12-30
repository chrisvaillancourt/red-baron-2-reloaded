// Thin C shim over webgpu.h: one offscreen target, one indexed mesh, one draw, one readback.
// Fine for one picture; don't build the renderer on it. gfx_draw creates every GPU object anew and
// releases none, the device lives in unguarded globals, and a map callback that came after the wait
// gave up would write to a dead stack variable.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>
static WGPUInstance inst; static WGPUAdapter adapter; static WGPUDevice dev; static WGPUQueue queue;
static WGPUStringView sv(const char *s) { return (WGPUStringView){s, WGPU_STRLEN}; }
static void on_adapter(WGPURequestAdapterStatus s, WGPUAdapter a, WGPUStringView m, void *u, void *v) { (void)u; (void)v; if (s == WGPURequestAdapterStatus_Success) adapter = a; else fprintf(stderr, "adapter: %.*s\n", (int)m.length, m.data); }
static void on_device(WGPURequestDeviceStatus s, WGPUDevice d, WGPUStringView m, void *u, void *v) { (void)u; (void)v; if (s == WGPURequestDeviceStatus_Success) dev = d; else fprintf(stderr, "device: %.*s\n", (int)m.length, m.data); }
static void on_error(WGPUDevice const *d, WGPUErrorType t, WGPUStringView m, void *u, void *v) { (void)d; (void)u; (void)v; fprintf(stderr, "wgpu error %d: %.*s\n", (int)t, (int)m.length, m.data); }
static void on_map(WGPUMapAsyncStatus s, WGPUStringView m, void *u, void *v) { (void)m; (void)v; *(int *)u = s == WGPUMapAsyncStatus_Success ? 1 : 2; }
static WGPUBuffer buffer(WGPUBufferUsage usage, const void *data, size_t size) {
    WGPUBuffer b = wgpuDeviceCreateBuffer(dev, &(WGPUBufferDescriptor){.usage = usage | WGPUBufferUsage_CopyDst, .size = (size + 3) & ~(size_t)3});
    if (data) wgpuQueueWriteBuffer(queue, b, 0, data, size);
    return b;
}
static WGPUTexture texture(uint32_t w, uint32_t h, uint32_t samples, WGPUTextureFormat f, WGPUTextureUsage u) {
    return wgpuDeviceCreateTexture(dev, &(WGPUTextureDescriptor){.usage = u, .dimension = WGPUTextureDimension_2D, .size = {w, h, 1}, .format = f, .mipLevelCount = 1, .sampleCount = samples});
}
int32_t gfx_open(void) {
    inst = wgpuCreateInstance(NULL);
    wgpuInstanceRequestAdapter(inst, NULL, (WGPURequestAdapterCallbackInfo){.mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_adapter});
    for (int i = 0; i < 1000 && !adapter; i++) wgpuInstanceProcessEvents(inst);
    if (!adapter) return 1;
    wgpuAdapterRequestDevice(adapter, &(WGPUDeviceDescriptor){.uncapturedErrorCallbackInfo = {.callback = on_error}}, (WGPURequestDeviceCallbackInfo){.mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_device});
    for (int i = 0; i < 1000 && !dev; i++) wgpuInstanceProcessEvents(inst);
    if (!dev) return 2;
    queue = wgpuDeviceGetQueue(dev);
    WGPUAdapterInfo info = {0}; wgpuAdapterGetInfo(adapter, &info); fprintf(stderr, "adapter: %.*s\n", (int)info.device.length, info.device.data);
    return 0;
}
int32_t gfx_draw(const char *wgsl, size_t wgsl_n, const float *verts, size_t nverts, const uint32_t *idx, size_t nidx, const float *uni, size_t nuni, uint32_t w, uint32_t h, uint8_t *rgba, size_t nrgba) {
    if (nrgba != (size_t)w * h * 4 || w % 64) return 3;
    WGPUShaderSourceWGSL src = {.chain = {.sType = WGPUSType_ShaderSourceWGSL}, .code = {wgsl, wgsl_n}};
    WGPUShaderModule sm = wgpuDeviceCreateShaderModule(dev, &(WGPUShaderModuleDescriptor){.nextInChain = &src.chain});
    WGPUVertexAttribute attrs[3] = {{.format = WGPUVertexFormat_Float32x3, .offset = 0, .shaderLocation = 0}, {.format = WGPUVertexFormat_Float32x3, .offset = 12, .shaderLocation = 1}, {.format = WGPUVertexFormat_Float32x3, .offset = 24, .shaderLocation = 2}};
    WGPUVertexBufferLayout vbl = {.stepMode = WGPUVertexStepMode_Vertex, .arrayStride = 36, .attributeCount = 3, .attributes = attrs};
    WGPUColorTargetState ct = {.format = WGPUTextureFormat_RGBA8UnormSrgb, .writeMask = WGPUColorWriteMask_All};
    WGPUFragmentState fs = {.module = sm, .entryPoint = sv("fs"), .targetCount = 1, .targets = &ct};
    WGPUDepthStencilState ds = {.format = WGPUTextureFormat_Depth32Float, .depthWriteEnabled = WGPUOptionalBool_True, .depthCompare = WGPUCompareFunction_Less, .stencilFront = {.compare = WGPUCompareFunction_Always}, .stencilBack = {.compare = WGPUCompareFunction_Always}};
    WGPURenderPipeline pipe = wgpuDeviceCreateRenderPipeline(dev, &(WGPURenderPipelineDescriptor){.vertex = {.module = sm, .entryPoint = sv("vs"), .bufferCount = 1, .buffers = &vbl}, .primitive = {.topology = WGPUPrimitiveTopology_TriangleList, .frontFace = WGPUFrontFace_CCW, .cullMode = WGPUCullMode_None}, .depthStencil = &ds, .multisample = {.count = 4, .mask = 0xffffffffu}, .fragment = &fs});
    if (!pipe) return 4;
    WGPUBuffer vb = buffer(WGPUBufferUsage_Vertex, verts, nverts * 4), ib = buffer(WGPUBufferUsage_Index, idx, nidx * 4), ub = buffer(WGPUBufferUsage_Uniform, uni, nuni * 4);
    WGPUBuffer rb = wgpuDeviceCreateBuffer(dev, &(WGPUBufferDescriptor){.usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst, .size = nrgba});
    WGPUBindGroupEntry be = {.binding = 0, .buffer = ub, .size = nuni * 4};
    WGPUBindGroup bg = wgpuDeviceCreateBindGroup(dev, &(WGPUBindGroupDescriptor){.layout = wgpuRenderPipelineGetBindGroupLayout(pipe, 0), .entryCount = 1, .entries = &be});
    WGPUTexture ms = texture(w, h, 4, ct.format, WGPUTextureUsage_RenderAttachment), out = texture(w, h, 1, ct.format, WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc), depth = texture(w, h, 4, ds.format, WGPUTextureUsage_RenderAttachment);
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(dev, NULL);
    WGPURenderPassColorAttachment ca = {.view = wgpuTextureCreateView(ms, NULL), .resolveTarget = wgpuTextureCreateView(out, NULL), .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED, .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store, .clearValue = {0.30, 0.47, 0.66, 1}};
    WGPURenderPassDepthStencilAttachment da = {.view = wgpuTextureCreateView(depth, NULL), .depthLoadOp = WGPULoadOp_Clear, .depthStoreOp = WGPUStoreOp_Store, .depthClearValue = 1};
    WGPURenderPassEncoder p = wgpuCommandEncoderBeginRenderPass(enc, &(WGPURenderPassDescriptor){.colorAttachmentCount = 1, .colorAttachments = &ca, .depthStencilAttachment = &da});
    wgpuRenderPassEncoderSetPipeline(p, pipe); wgpuRenderPassEncoderSetBindGroup(p, 0, bg, 0, NULL);
    wgpuRenderPassEncoderSetVertexBuffer(p, 0, vb, 0, nverts * 4); wgpuRenderPassEncoderSetIndexBuffer(p, ib, WGPUIndexFormat_Uint32, 0, nidx * 4);
    wgpuRenderPassEncoderDrawIndexed(p, (uint32_t)nidx, 1, 0, 0, 0); wgpuRenderPassEncoderEnd(p);
    wgpuCommandEncoderCopyTextureToBuffer(enc, &(WGPUTexelCopyTextureInfo){.texture = out, .aspect = WGPUTextureAspect_All}, &(WGPUTexelCopyBufferInfo){.buffer = rb, .layout = {.bytesPerRow = w * 4, .rowsPerImage = h}}, &(WGPUExtent3D){w, h, 1});
    WGPUCommandBuffer cb = wgpuCommandEncoderFinish(enc, NULL); wgpuQueueSubmit(queue, 1, &cb);
    int done = 0; wgpuBufferMapAsync(rb, WGPUMapMode_Read, 0, nrgba, (WGPUBufferMapCallbackInfo){.mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_map, .userdata1 = &done});
    for (int i = 0; i < 100 && !done; i++) { wgpuDevicePoll(dev, 1, NULL); wgpuInstanceProcessEvents(inst); }
    if (done != 1) return 5;
    memcpy(rgba, wgpuBufferGetConstMappedRange(rb, 0, nrgba), nrgba); wgpuBufferUnmap(rb);
    return 0;
}
