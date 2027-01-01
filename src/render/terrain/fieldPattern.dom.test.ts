/**
 * The shader's field layout (FIELD_GLSL, drawn in headless Chrome) and its copy in src/world/fields.ts, which places the
 * hedgerows, must agree: a change to either alone fails here. On a real graphics card, `pnpm exec node
 * tools/dev/fields-vs-shader.mjs` makes the same comparison over larger areas.
 */
import { describe, expect, it } from 'vitest';
import { fieldAt, newFieldSample } from '../../world/fields';
import { FIELD_GLSL } from './fieldPattern';

const SIZE = 48;
const REGIONS = [
  { name: 'poperinghe', x: -4600, z: -61400, step: 2.5 },
  { name: 'ypres-west', x: -1500, z: -58800, step: 2.5 },
  { name: 'arras-west', x: -9000, z: 3000, step: 7 },
  { name: 'somme', x: -19500, z: 42500, step: 7 },
  { name: 'far-east', x: 60000, z: -20000, step: 11 },
];

const FS = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uOrigin;
uniform float uStep;
out vec4 o;
${FIELD_GLSL}
void main() {
  vec2 p = uOrigin + floor(gl_FragCoord.xy) * uStep;
  float lat = 50.3 - p.y / 111200.0;
  float flanders = smoothstep(50.52, 50.64, lat);
  FieldInfo f = fieldLayout(p, flanders);
  o = vec4(f.fid, f.did, f.edge, (f.pasture ? 1.0 : 0.0) + (f.hedge ? 2.0 : 0.0) + (f.irregular ? 4.0 : 0.0));
}`;
const VS = `#version 300 es
in vec2 pos; void main() { gl_Position = vec4(pos, 0.0, 1.0); }`;

function drawShader(): Float32Array[] {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('no WebGL2');
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('no float render targets');
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'compile');
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'pos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SIZE, SIZE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.viewport(0, 0, SIZE, SIZE);
  return REGIONS.map((r) => {
    gl.uniform2f(gl.getUniformLocation(prog, 'uOrigin'), r.x, r.z);
    gl.uniform1f(gl.getUniformLocation(prog, 'uStep'), r.step);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Float32Array(SIZE * SIZE * 4);
    gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.FLOAT, px);
    return px;
  });
}

describe('field layout: shader against fields.ts', () => {
  it('gives every point the same furlong, field, flags and edge', () => {
    const drawn = drawShader();
    const s = newFieldSample();
    const report: string[] = [];
    let bad = 0;
    REGIONS.forEach((r, k) => {
      const px = drawn[k];
      let field = 0,
        district = 0,
        flags = 0,
        edge = 0,
        hedged = 0;
      for (let j = 0; j < SIZE; j++)
        for (let i = 0; i < SIZE; i++) {
          const o = (j * SIZE + i) * 4;
          fieldAt(Math.fround(r.x + Math.fround(i * r.step)), Math.fround(r.z + Math.fround(j * r.step)), s);
          if (s.field !== px[o]) field++;
          if (s.district !== px[o + 1]) district++;
          if ((s.pasture ? 1 : 0) + (s.hedge ? 2 : 0) + (s.irregular ? 4 : 0) !== px[o + 3]) flags++;
          if (Math.abs(s.edge - px[o + 2]) > 0.05) edge++;
          if (s.hedge) hedged++;
        }
      // A point that falls within a rounding error of a line may land on its other side: allow a few in 2,304.
      if (field + district + flags + edge > 6) bad++;
      report.push(`${r.name}: field ${field}, furlong ${district}, flags ${flags}, edge off by over 5 cm ${edge}; hedged ${hedged}`);
    });
    expect(bad, `the shader's fields and fields.ts disagree; see fieldPattern.ts\n${report.join('\n')}`).toBe(0);
  });
});
