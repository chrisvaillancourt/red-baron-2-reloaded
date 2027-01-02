/**
 * Where the volumetric cloud sits in depth, measured through the real shaders: a black and then a white target at
 * a known distance, drawn behind the cloud's slices, and the difference between the two (1 = nothing in front, 0 =
 * hidden) set against the AI's transmittance along the same line (docs/world.md, "Clouds").
 *
 * The lines are drawn from the AI's own clouds: targets in clear air in front of a cloud, behind an opaque one and
 * part-way into one, on each depth mode the game runs (WebGPU and WebGL 2 reversed depth, WebGL 2 logarithmic depth).
 * The render's cloud differs a little in shape from the AI's (cloudShape.test.ts), which is not what this measures:
 * a line counts where the render's own cloud (its CPU twin, `densityCpu`, marched in 5 m steps) gives it the same kind,
 * and a part-way target is held to the twin's transmittance. The AI's is reported beside it.
 */
import {
  DataUtils,
  DoubleSide,
  HalfFloatType,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  Vector3,
} from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Weather } from '../../core/types';
import { CloudField, cloudHash } from '../../world/clouds';
import { atmosphereFor } from '../atmosphere';
import { advanceNodeFrame, createGpuRenderer, depthModeOf } from '../gpuRenderer';
import { applyHazeAlong, hazeAirMie, hazeAirRayleigh, hazeDensity } from '../haze';
import { QUALITY } from '../quality';
import { forgetVolumetricShaders, markVolumetricShaders } from '../volumetricShaders';
import { CloudMap, densityCpu, OPAQUE_PATH_M } from './cloudShape';
import { VolumetricClouds } from './volumetricClouds';

const w: Weather = { cloudCover: 0.55, cloudBaseM: 1710, cloudTopM: 3014, wind: [4, 0, -1], visibilityM: 30000, turbulence: 0.15 };
const q = QUALITY.high;
const atm = atmosphereFor('1918-08-06', 'afternoon', w);
const field = new CloudField(w);

interface Line {
  o: [number, number, number];
  dir: [number, number, number];
  d: number;
  ai: number;
  kind: 'clear' | 'opaque' | 'between';
}

/**
 * The first review's three lines (clear air 2,550 m out, behind an opaque cloud 3,956 m out, inside a cloud 65 m out);
 * the second's, where the march's tail stepped over an opaque cloud (6,030 and 6,010 m) or put one in clear air (3,690
 * and 4,350 m), and where the last sheet stood behind an aircraft past an opaque cloud (4,140 m).
 */
const REVIEW: [number, number, number, number][] = [
  [7002, 2239, -8453, 2550],
  [4419, 1858, -12356, 3956],
  [-1273.72, 2063.2, -338.17, 65],
  [-3803, 2246, -4542, 6030],
  [1921, 2456, -11035, 6010],
  [10650, 2347, 12926, 3690],
  [12544, 1912, -2221, 4350],
  [-11351, 2231, 9913, 4140],
];

/**
 * Sight lines from clear air at the clouds' heights, level, in any direction: for each, the nearest distance where
 * the AI's transmittance drops, and targets in front of it (clear), behind an opaque stretch (opaque) and where it is
 * part-way (between). Up to `per` of each kind, at most 4.5 km out (beyond, the air in front hides the target too).
 */
function sightLines(per: number): Line[] {
  const out: Line[] = [];
  for (const [x, y, z, d] of REVIEW) {
    const ai = field.transmittance(x, y, z, x + d, y, z, 0);
    out.push({ o: [x, y, z], dir: [1, 0, 0], d, ai, kind: ai > 0.999 ? 'clear' : ai < 0.001 ? 'opaque' : 'between' });
  }
  const count = { clear: 0, opaque: 0, between: 0 };
  for (let k = 0; k < 4000 && (count.clear < per || count.opaque < per || count.between < per); k++) {
    const h = (i: number) => cloudHash(k, 91, i);
    const o: [number, number, number] = [(h(1) - 0.5) * 24000, w.cloudBaseM + 80 + h(2) * 900, (h(3) - 0.5) * 24000];
    if (field.densityAt(o[0], o[1], o[2], 0) > 0) continue;
    const az = h(4) * Math.PI * 2;
    const dir: [number, number, number] = [Math.cos(az), 0, Math.sin(az)];
    const at = (d: number) => field.transmittance(o[0], o[1], o[2], o[0] + dir[0] * d, o[1], o[2] + dir[2] * d, 0);
    // The first 40 m step where the AI's line of sight starts to dim, and where it is gone.
    let start = -1;
    let gone = -1;
    for (let d = 40; d < 4500; d += 40) {
      const t = at(d);
      if (start < 0 && t < 0.999) start = d;
      if (start >= 0 && t < 0.001) {
        gone = d;
        break;
      }
    }
    if (start < 400) continue;
    const add = (kind: Line['kind'], d: number) => {
      if (count[kind] >= per) return;
      const ai = at(d);
      if (kind === 'clear' && ai < 0.999) return;
      if (kind === 'opaque' && ai > 0.001) return;
      if (kind === 'between' && (ai < 0.1 || ai > 0.9)) return;
      count[kind]++;
      out.push({ o, dir, d, ai, kind });
    };
    // Close in front of the cloud: where the sheets must not yet be.
    add('clear', start - 60 - h(5) * 200);
    if (gone > 0) {
      add('opaque', gone + 100 + h(6) * 300);
      // Part-way: somewhere between the first dimming and the last light.
      add('between', start + (gone - start) * (0.15 + 0.7 * h(7)));
    }
  }
  return out;
}

const LINES = sightLines(10);

async function measure(backend: 'webgl' | 'webgpu') {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 13;
  const r = await createGpuRenderer(canvas, { backend, antialias: false });
  r.setSize(13, 13, false);
  const dst = new RenderTarget(13, 13, { type: HalfFloatType });
  const scene = new Scene();
  const cam = new PerspectiveCamera(1, 1, 0.2, q.farPlane);
  const white = new MeshBasicMaterial({ color: 0xffffff, fog: false, side: DoubleSide });
  const black = new MeshBasicMaterial({ color: 0, fog: false, side: DoubleSide });
  const plane = new Mesh(new PlaneGeometry(40, 40), white);
  plane.frustumCulled = false;
  scene.add(plane);
  markVolumetricShaders(r, true);
  const v = new VolumetricClouds(q, q.volumetricClouds!, w, applyHazeAlong, null, null);
  scene.add(v.group);
  v.setWeather(w, atm.sunDirection, new Vector3(...atm.sunColor).multiplyScalar(atm.sunIntensity), atm.sky, new Vector3(0.2, 0.2, 0.2));
  hazeAirRayleigh.value = atm.airRayleigh;
  hazeAirMie.value = atm.airMie;
  hazeDensity.value = 2 / 30000;
  const center = async () => {
    const a = await r.readRenderTargetPixelsAsync(dst, 6, 6, 1, 1);
    return a instanceof Uint16Array ? DataUtils.fromHalfFloat(a[0]) : a[0];
  };
  const shot = async (m: MeshBasicMaterial) => {
    advanceNodeFrame(r);
    plane.material = m;
    r.setRenderTarget(dst);
    r.render(scene, cam);
    r.setRenderTarget(null);
    return center();
  };
  const rows: (Line & { seen: number; twin: number })[] = [];
  try {
    await v.ready;
    const inner = v as unknown as { map: CloudMap; shape: { image: { data: Uint8Array } }; detail: { image: { data: Uint8Array } } };
    const shape = { map: inner.map, noise: { shape: inner.shape.image.data, detail: inner.detail.image.data }, weather: w };
    /** The render's own transmittance to d, marched on the CPU in 5 m steps (at time 0 the drift is nil). */
    const twin = (l: Line) => {
      let od = 0;
      for (let t = 2.5; t < l.d; t += 5) {
        const near = 1 - Math.min(1, Math.max(0, (t - 1800) / 1200));
        od +=
          densityCpu(
            shape,
            l.o[0] + l.dir[0] * t,
            l.o[1],
            l.o[2] + l.dir[2] * t,
            t < q.volumetricClouds!.detailM,
            near * near * (3 - 2 * near),
          ) * 5;
      }
      return Math.exp(-od / OPAQUE_PATH_M);
    };
    let time = 0;
    for (const l of LINES) {
      cam.position.set(...l.o);
      cam.lookAt(l.o[0] + l.dir[0], l.o[1], l.o[2] + l.dir[2]);
      cam.updateMatrixWorld();
      plane.position.set(l.o[0] + l.dir[0] * l.d, l.o[1], l.o[2] + l.dir[2] * l.d);
      plane.lookAt(cam.position);
      plane.updateMatrixWorld();
      for (let j = 0; j < 10; j++) {
        advanceNodeFrame(r);
        v.render(r, cam, time);
      }
      const seen = (await shot(white)) - (await shot(black));
      rows.push({ ...l, seen, twin: twin(l) });
      // The next line starts a new history (a camera cut), at the same mission time.
      time += 0;
    }
    return { mode: depthModeOf(r), rows };
  } finally {
    v.dispose();
    dst.dispose();
    plane.geometry.dispose();
    white.dispose();
    black.dispose();
    await r.dispose();
    forgetVolumetricShaders(r);
  }
}

function check(res: Awaited<ReturnType<typeof measure>>): void {
  // The render's own kind of line: where it differs from the AI's, the shapes differ (cloudShape.test.ts), not the depth.
  const same = res.rows.filter((l) =>
    l.kind === 'clear' ? l.twin > 0.995 : l.kind === 'opaque' ? l.twin < 0.01 : l.twin > 0.05 && l.twin < 0.95,
  );
  const bad = same.filter((l) =>
    l.kind === 'clear' ? l.seen < 0.9 : l.kind === 'opaque' ? l.seen > 0.1 : Math.abs(l.seen - l.twin) > 0.15,
  );
  const show = (l: (typeof res.rows)[number]) => ({
    kind: l.kind,
    o: l.o.map(Math.round),
    dir: l.dir.map((x) => +x.toFixed(3)),
    d: Math.round(l.d),
    ai: +l.ai.toFixed(3),
    twin: +l.twin.toFixed(3),
    seen: +l.seen.toFixed(3),
  });
  const between = same.filter((l) => l.kind === 'between');
  const meanErr = between.reduce((s, l) => s + Math.abs(l.seen - l.twin), 0) / Math.max(1, between.length);
  const all = res.rows.filter((l) => l.kind === 'between');
  const aiErr = all.reduce((s, l) => s + Math.abs(l.seen - l.ai), 0) / Math.max(1, all.length);
  const evidence = JSON.stringify({
    mode: res.mode,
    lines: res.rows.length,
    counted: same.length,
    meanBetweenError: +meanErr.toFixed(3),
    meanBetweenErrorAgainstAi: +aiErr.toFixed(3),
    bad: bad.map(show),
  });
  console.log(`cloud depth ${evidence} rows ${JSON.stringify(res.rows.map(show))}`);
  expect(same.length).toBeGreaterThanOrEqual(20);
  // Clear air in front of a cloud and the far side of an opaque one: every line.
  expect(bad.filter((l) => l.kind !== 'between').length, evidence).toBe(0);
  // Part-way into a cloud: on the whole within 0.15 of the render's own cloud, and few lines beyond.
  expect(meanErr, evidence).toBeLessThan(0.15);
  expect(bad.length, evidence).toBeLessThanOrEqual(Math.ceil(between.length * 0.3));
}

/** Whether the browser has a graphics card for WebGPU: CI's Chrome has the interface but no adapter. */
const adapter = async () => !!(await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter());

describe('the volumetric cloud in depth, against the AI', async () => {
  afterEach(() => vi.restoreAllMocks());

  it('WebGL 2, reversed depth', async () => {
    const res = await measure('webgl');
    expect(res.mode).toBe('reversed');
    check(res);
  });

  it('WebGL 2, logarithmic depth (no EXT_clip_control)', async () => {
    const excluded = new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'OES_texture_float_linear']);
    const get = WebGL2RenderingContext.prototype.getExtension as (this: WebGL2RenderingContext, name: string) => unknown;
    const without = function (this: WebGL2RenderingContext, name: string) {
      return excluded.has(name) ? null : get.call(this, name);
    };
    vi.spyOn(WebGL2RenderingContext.prototype, 'getExtension').mockImplementation(without as WebGL2RenderingContext['getExtension']);
    const list = WebGL2RenderingContext.prototype.getSupportedExtensions;
    vi.spyOn(WebGL2RenderingContext.prototype, 'getSupportedExtensions').mockImplementation(function (this: WebGL2RenderingContext) {
      return (list.call(this) ?? []).filter((s) => !excluded.has(s));
    });
    const res = await measure('webgl');
    expect(res.mode).toBe('logarithmic');
    check(res);
  });

  it.skipIf(!(await adapter()))('WebGPU, reversed depth', async () => {
    const res = await measure('webgpu');
    check(res);
  });
});
