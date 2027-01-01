import { Mesh } from 'three';
import Info from 'three/src/renderers/common/Info.js';
import { WebGLInfo } from 'three/src/renderers/webgl/WebGLInfo.js';
import { describe, expect, it } from 'vitest';
import { drawCalls } from './drawCalls';

// Both renderers' own counters, fed three draws of one triangle in a frame that is not the first.
describe('drawCalls', () => {
  it('reads WebGLRenderer draws from `calls`', () => {
    const gl = { TRIANGLES: 4 } as unknown as WebGLRenderingContext;
    const info = new WebGLInfo(gl);
    for (let i = 0; i < 3; i++) info.update(3, gl.TRIANGLES, 1);
    expect(drawCalls({ info })).toBe(3);
  });

  it('reads WebGPURenderer draws from `drawCalls`, not its running count of render() calls', () => {
    const info = new Info();
    info.render.calls = 40; // what WebGPURenderer.render() has counted since the start
    for (let i = 0; i < 3; i++) info.update(new Mesh(), 3, 1);
    expect(drawCalls({ info })).toBe(3);
  });
});
