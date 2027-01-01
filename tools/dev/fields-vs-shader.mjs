// Draws the terrain shader's field layout (the furlong block of FRAG_COLOR, taken from the source as it is)
// into a float target in headless Chrome, and compares it with src/world/fields.ts point by point.
// One GPU job: run it where GPU work is scheduled. Usage: pnpm exec node tools/dev/fields-vs-shader.mjs [--json <out>]
// Prints, per region, how many of 65,536 points differ in field, furlong or flags, and how far the distance to
// the edge is off near edges. Exit 0 = Flanders' irregular fields match exactly, 1 = they don't.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fieldAt, newFieldSample } from '../../src/world/fields.ts';

const src = readFileSync('src/render/terrain/terrainMaterial.ts', 'utf8');
const funcs = src.slice(src.indexOf('vec2 th22(vec2 p)'), src.indexOf('float tfbm('));
const voro = src.slice(src.indexOf('// Voronoi: x = F1'), src.indexOf('// Crater field'));
const color = src.slice(src.indexOf('const FRAG_COLOR'));
const furlong = color.slice(color.indexOf('// --- furlongs'), color.indexOf('float pastureChance'));
const lines = (re) => {
  const m = color.match(re);
  if (!m) throw new Error(`not found: ${re}`);
  return m[0];
};
const pasture = lines(/float pastureChance = [^;]+;\n\s*bool isPasture = [^;]+;/);
const hedge = lines(/float hasHedge = [^;]+;/);
const SIZE = 256;
const fs = `#version 300 es
precision highp float;
uniform vec2 uOrigin;
uniform float uStep;
out vec4 o;
${funcs}
${voro}
void main() {
  vec2 p = uOrigin + floor(gl_FragCoord.xy) * uStep;
  float lat = 50.3 - p.y / 111200.0;
  float flanders = smoothstep(50.52, 50.64, lat);
  ${furlong}
  ${pasture}
  ${hedge}
  o = vec4(fid, did, edge, (isPasture ? 1.0 : 0.0) + hasHedge * 2.0 + (irregular ? 4.0 : 0.0));
}`;
const vs = `#version 300 es
in vec2 pos; void main() { gl_Position = vec4(pos, 0.0, 1.0); }`;
const REGIONS = [
  { name: 'poperinghe', x: -4600, z: -61400, step: 2.5 },
  { name: 'ypres-west', x: -1500, z: -58800, step: 2.5 },
  { name: 'arras-west', x: -9000, z: 3000, step: 3 },
  { name: 'somme', x: -19500, z: 42500, step: 3 },
  { name: 'far-east', x: 60000, z: -20000, step: 3 },
];
const browser = await chromium.launch({
  headless: true,
  channel: 'chrome',
  args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'],
});
const page = await browser.newPage();
await page.setContent('<canvas id="c" width="256" height="256"></canvas>');
const result = await page.evaluate(
  ({ fs, vs, SIZE, REGIONS }) => {
    const gl = document.getElementById('c').getContext('webgl2');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('no float targets');
    const sh = (t, s) => {
      const x = gl.createShader(t);
      gl.shaderSource(x, s);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x));
      return x;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SIZE, SIZE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, SIZE, SIZE);
    const out = {};
    for (const r of REGIONS) {
      gl.uniform2f(gl.getUniformLocation(prog, 'uOrigin'), r.x, r.z);
      gl.uniform1f(gl.getUniformLocation(prog, 'uStep'), r.step);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const px = new Float32Array(SIZE * SIZE * 4);
      gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.FLOAT, px);
      out[r.name] = { ...r, size: SIZE, px: Array.from(px) };
    }
    return { renderer: gl.getParameter(gl.RENDERER), out };
  },
  { fs, vs, SIZE, REGIONS },
);
await browser.close();
const at = process.argv.indexOf('--json');
if (at > 0) writeFileSync(process.argv[at + 1], JSON.stringify(result));
console.log(`renderer ${result.renderer}`);
const s = newFieldSample();
let flandersBad = 0;
for (const r of Object.values(result.out)) {
  const c = { field: 0, district: 0, flags: 0, nearEdge: 0, edgeOff: 0, worst: 0 };
  for (let j = 0; j < r.size; j++)
    for (let i = 0; i < r.size; i++) {
      const o = (j * r.size + i) * 4;
      fieldAt(Math.fround(r.x + Math.fround(i * r.step)), Math.fround(r.z + Math.fround(j * r.step)), s);
      if (Math.abs(s.field - r.px[o]) > 1e-4) c.field++;
      if (Math.abs(s.district - r.px[o + 1]) > 1e-4) c.district++;
      if ((s.pasture ? 1 : 0) + (s.hedge ? 2 : 0) + (s.irregular ? 4 : 0) !== r.px[o + 3]) c.flags++;
      if (r.px[o + 2] < 4) {
        c.nearEdge++;
        const de = Math.abs(s.edge - r.px[o + 2]);
        if (de > 0.05) c.edgeOff++;
        c.worst = Math.max(c.worst, de);
      }
    }
  if (r.name === 'poperinghe' || r.name === 'ypres-west') flandersBad += c.field + c.district + c.flags + c.edgeOff;
  console.log(
    `${r.name}: field differs at ${c.field}, furlong ${c.district}, flags ${c.flags}; ` +
      `within 4 m of an edge ${c.nearEdge} points, ${c.edgeOff} off by over 5 cm, worst ${c.worst.toFixed(3)} m`,
  );
}
process.exit(flandersBad ? 1 : 0);
