/**
 * Draw calls of the last frame, on either renderer. WebGLRenderer counts them in `info.render.calls`;
 * WebGPURenderer counts them in `info.render.drawCalls`, and its `calls` there counts `render()` calls
 * since the start instead.
 */
export function drawCalls(renderer: { info: { render: { calls: number; drawCalls?: number } } }): number {
  const render = renderer.info.render;
  return render.drawCalls ?? render.calls;
}
