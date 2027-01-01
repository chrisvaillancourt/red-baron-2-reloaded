/**
 * WebGPU trial (dev/gpu-trial.html, visuals plan step 2): a real place drawn from the game's own builders on
 * three's WebGPURenderer, natively or on its WebGL 2 fallback, with high dynamic range and tone mapping at the end.
 *
 * URL options:
 *   renderer=webgpu | fallback (forceWebGL)
 *   ground=computed (the ground pattern for every pixel) | painted (painted once, paintedGround.ts)
 *          | textures (the five-read stand-in)
 *   pg=<size>,<levels>    the painted levels (default 2048,8); debug=levels shows which level each pixel reads;
 *   missing=coarser       after a jump, read the next coarser level until a finer one is painted (default: computed)
 *   town=<name> | x=&z=   the place; back=<m> puts the camera that far south of it (default 3000)
 *   alt, yaw, pitch, fov  the camera (alt above the ground, degrees); town also takes an aerodrome's name
 *   date, tod, cover      as on dev/world.html
 *   hide=terrain,trees,town,clouds,aircraft,near,shadows   single layers off
 *   dpr=<n>               pixel ratio (default min(devicePixelRatio, 1.5), as High)
 *   msaa=<n>              samples of the scene pass (default 4)
 *   depth=reversed (default; logarithmic where the browser lacks it) | log | standard
 * Exposes window.__trial for Playwright (ready, burst, firstFrame, info).
 */
import {
  ACESFilmicToneMapping,
  Color,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  FloatType,
  FogExp2,
  LinearFilter,
  MathUtils,
  PCFShadowMap,
  PerspectiveCamera,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Vector3,
  type Object3D,
} from 'three';
import { GPUTimer, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { pass } from 'three/tsl';
import { AERODROMES } from '../../data/aerodromes';
import { TOWNS_WORLD } from '../../world/landuse';
import { terrainHeightAt } from '../../world/terrain';
import { CloudShadows } from '../cloudShadows';
import { shadeSunlight } from '../cloudShadowNodes';
import { hourForTimeOfDay, seasonOf, sunPosition, turbidityFor } from '../environment';
import { displayToLinear } from '../haze';
import { QUALITY } from '../quality';
import { linearToDisplay, skyRadiance, type SkyParams } from '../sky';
import { buildFeatureMask } from '../terrain/featureMask';
import { createDetailTexture } from '../terrain/detailTexture';
import { PALETTES } from '../terrain/terrainMaterial';
import { TerrainSystem } from '../terrain/terrainSystem';
import { createTerrainNodeMaterial } from '../terrain/terrainNodeMaterial';
import { buildScenery } from './gpuTrialScene';
import type { TimeOfDay, Weather } from '../../core/types';

const params = new URLSearchParams(location.search);
const statsEl = document.getElementById('stats')!;
const errorsEl = document.getElementById('errors')!;
const errors: string[] = [];
function showError(msg: string): void {
  errors.push(msg);
  errorsEl.textContent = errors.slice(-6).join('\n');
}
addEventListener('error', (e) => showError(`error: ${e.message}`));
addEventListener('unhandledrejection', (e) => showError(`rejection: ${String(e.reason)}`));
{
  // three reports shader and pipeline failures through console.error; show them on the page (phones have no console).
  const orig = console.error.bind(console);
  console.error = (...a: unknown[]) => {
    showError(a.map(String).join(' ').slice(0, 400));
    orig(...a);
  };
}

const hidden = new Set((params.get('hide') ?? '').split(',').filter(Boolean));
const mode = params.get('renderer') === 'fallback' ? 'fallback' : 'webgpu';
/** reversed (asked for; logarithmic if the browser can't), log, or standard: to see each mode's precision. */
const depthAsked = params.get('depth') ?? 'reversed';
const ground = (['textures', 'painted'] as const).find((g) => g === params.get('ground')) ?? 'computed';
const [pgSize, pgLevels] = (params.get('pg') ?? '2048,8').split(',').map(Number);
const debugLevels = params.get('debug') === 'levels';
const q = QUALITY.high;
const date = params.get('date') ?? '1917-06-01';
const tod = (params.get('tod') ?? 'morning') as TimeOfDay;
const canvas = document.getElementById('c') as HTMLCanvasElement;

const renderer = new WebGPURenderer({
  canvas,
  forceWebGL: mode === 'fallback',
  antialias: false, // the scene pass below is multisampled; the canvas only receives the tone-mapped result
  reversedDepthBuffer: depthAsked === 'reversed',
  powerPreference: 'high-performance',
});

const scene = new Scene();
const camera = new PerspectiveCamera(Number(params.get('fov') ?? 70), innerWidth / innerHeight, 0.2, q.farPlane);

// --- environment (as WorldRendererImpl.setEnvironment, without the sky dome) ------------------------------
const weather: Weather = {
  cloudCover: Number(params.get('cover') ?? 0.4),
  cloudBaseM: Number(params.get('base') ?? 1500),
  cloudTopM: 0,
  wind: [5, 0, 1.5],
  visibilityM: Number(params.get('vis') ?? 30000),
  turbulence: 0.2,
};
weather.cloudTopM = weather.cloudBaseM + 500 + weather.cloudCover * 1200;
const sunInfo = sunPosition(date, hourForTimeOfDay(date, tod));
const sunDirection = new Vector3(...sunInfo.direction);
const overcast = Math.max(0, (weather.cloudCover - 0.55) / 0.45);
const sky: SkyParams = {
  sunDirection,
  turbidity: turbidityFor(weather),
  rayleigh: 1.2 + 0.8 * Math.max(0, 1 - sunInfo.elevationDeg / 25),
  mieCoefficient: 0.004 + 0.003 * (1 - Math.min(1, weather.visibilityM / 40_000)),
  mieDirectionalG: 0.8,
  overcast: overcast * 0.9,
};
const sun = new DirectionalLight(0xffffff, 3);
{
  const el = Math.max(0, sunInfo.elevationDeg);
  const warm = Math.max(0, 1 - el / 35);
  sun.color.setRGB(1, 1 - 0.28 * warm, 1 - 0.55 * warm);
  sun.intensity = (0.3 + 2.3 * Math.min(1, el / 6)) * (1 - 0.75 * overcast);
}
// Haze colour: today's is a display-space value mixed in after tone mapping (D-123). Here fog mixes before the
// tone map at the end, so the same colour on screen needs its linear pre-image.
const fogDisplay = hazeDisplayColor();
const fogLinear = displayToLinear(fogDisplay);
scene.fog = new FogExp2(new Color(...fogLinear), 2.0 / Math.max(2000, weather.visibilityM));
// Black behind the ground when showing which level each pixel reads, so only the ground is counted.
scene.background = debugLevels ? new Color(0, 0, 0) : new Color(...fogLinear);
scene.environment = skyEnvironment();
scene.environmentIntensity = 0.65 * (1 - 0.3 * overcast) + 0.15;

function hazeDisplayColor(): [number, number, number] {
  const acc: [number, number, number] = [0, 0, 0];
  const dir = new Vector3();
  const tmp: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    dir.set(Math.cos(a), 0.035, Math.sin(a)).normalize();
    skyRadiance(dir, sky, tmp);
    for (let c = 0; c < 3; c++) acc[c] += tmp[c] / 16;
  }
  const disp = linearToDisplay(acc, 1);
  const grey = (disp[0] + disp[1] + disp[2]) / 3;
  const hz = 0.12 + 0.24 * Math.min(1, 25_000 / weather.visibilityM);
  return [disp[0] + (grey - disp[0]) * hz, disp[1] + (grey - disp[1]) * hz, disp[2] + (grey - disp[2]) * hz];
}

/** The sky as an equirectangular radiance map, from the CPU port of the sky shader; three prefilters it itself. */
function skyEnvironment(): DataTexture {
  const W = 128;
  const H = 64;
  const data = new Float32Array(W * H * 4);
  const dir = new Vector3();
  const rgb: [number, number, number] = [0, 0, 0];
  const groundK = Math.max(0.15, sun.intensity / 3);
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const phi = (i / W) * Math.PI * 2;
      const theta = ((j + 0.5) / H) * Math.PI;
      dir.set(-Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi));
      if (dir.y > 0) skyRadiance(dir, sky, rgb);
      else rgb.splice(0, 3, 0.12 * groundK, 0.13 * groundK, 0.1 * groundK);
      data.set([rgb[0], rgb[1], rgb[2], 1], (j * W + i) * 4);
    }
  const t = new DataTexture(data, W, H, RGBAFormat, FloatType);
  t.mapping = EquirectangularReflectionMapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.flipY = true;
  t.needsUpdate = true;
  return t;
}

// --- sun and its shadow box, following the camera as in the game ------------------------------------
sun.castShadow = !hidden.has('shadows');
sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
{
  const sc = sun.shadow.camera;
  sc.left = -220;
  sc.right = 220;
  sc.top = 220;
  sc.bottom = -220;
  sc.near = 10;
  sc.far = 4000;
  sun.shadow.bias = -0.1 / (sc.far - sc.near);
  sun.shadow.normalBias = 0.6;
}
scene.add(sun, sun.target);

// --- cloud shadows (the game's CPU texture; the shader side is cloudShadowNodes.ts) ------------------------
const cloudShadows = new CloudShadows();
cloudShadows.setWeather(weather, sunDirection, overcast);
shadeSunlight(sun, cloudShadows.uniforms);

// --- terrain: the game's own quadtree and chunk workers, with the node material ---------------------------
const mask = buildFeatureMask(date, q.maskResolution);
const terrainMaterial = createTerrainNodeMaterial({
  mask: mask.texture,
  maskRect: mask.rect,
  grain: createDetailTexture(8),
  ground,
  painted: { size: pgSize, levels: pgLevels, whileMissing: params.get('missing') === 'coarser' ? 'coarser' : 'computed' },
  debugLevels,
});
const painted = terrainMaterial.painted;
terrainMaterial.setPalette(PALETTES[seasonOf(date).name]);
const terrain = new TerrainSystem(terrainMaterial.material, date, {
  maxLevel: q.terrainMaxLevel,
  splitFactor: q.terrainSplit,
  maxCached: q.terrainCache,
  workers: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2)),
  farDistance: q.farPlane * 1.1,
});
if (!hidden.has('terrain')) scene.add(terrain.group);

// --- camera ---------------------------------------------------------------------------------------------
const placeName = params.get('town') ?? 'Arras';
const place = TOWNS_WORLD.find((t) => t.name === placeName) ?? AERODROMES.find((a) => a.name === placeName);
const px = params.has('x') ? Number(params.get('x')) : (place?.x ?? 0);
const pz = params.has('z') ? Number(params.get('z')) : (place?.z ?? 0) + Number(params.get('back') ?? 3000);
{
  const g = terrainHeightAt(px, pz);
  camera.position.set(px, Math.max(g + 2, g + Number(params.get('alt') ?? 800)), pz);
  camera.rotation.set(
    MathUtils.degToRad(Number(params.get('pitch') ?? -12)),
    MathUtils.degToRad(-Number(params.get('yaw') ?? 0)),
    0,
    'YXZ',
  );
  camera.updateMatrixWorld();
}

const sunColor = new Vector3(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity);
const scenery = buildScenery(scene, camera, date, seasonOf(date).name, hidden, sunColor);

// --- output: HDR scene pass, tone mapped at the end --------------------------------------------------------
const dpr = Number(params.get('dpr') ?? Math.min(devicePixelRatio || 1, q.pixelRatioCap));
renderer.setPixelRatio(dpr);
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.outputColorSpace = SRGBColorSpace;
renderer.shadowMap.enabled = !hidden.has('shadows');
renderer.shadowMap.type = PCFShadowMap;
const samples = Number(params.get('msaa') ?? 4);
const scenePass = pass(scene, camera, { samples });
const pipeline = new RenderPipeline(renderer, scenePass);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight, false);
});

// --- per frame ------------------------------------------------------------------------------------------
const clock = { time: 0, last: performance.now() };
const frameMs: number[] = [];
const renderMs: number[] = [];
let started = false;
/** Texels painted, all levels, and GPU-inclusive ms of the painting in the last update (when timed). */
let paintLast = { texels: 0, tiles: 0, ms: 0, cpuMs: 0 };
function update(budget?: number, paint = true): void {
  const cam = camera.position;
  terrain.update(camera);
  if (painted && started && paint) {
    camera.updateMatrixWorld();
    const t0 = performance.now();
    painted.update(renderer, camera, terrain.group, budget);
    const cpuMs = performance.now() - t0;
    const st = painted.stats();
    paintLast = { texels: st.texels, tiles: st.tiles, ms: cpuMs, cpuMs };
  }
  terrainMaterial.update(clock.time, camera, renderer.domElement.height);
  sun.position.copy(cam).addScaledVector(sunDirection, 2000);
  sun.target.position.copy(cam);
  sun.target.updateMatrixWorld();
  const agl = Math.max(0, cam.y - Math.max(0, terrainHeightAt(cam.x, cam.z)));
  const far = Math.min(40_000, Math.max(4000, 2000 + (agl + 400) / Math.max(0.12, sunDirection.y) + 400));
  const sc = sun.shadow.camera;
  if (Math.abs(sc.far - far) > far * 0.08) {
    sc.far = far;
    sc.updateProjectionMatrix();
    sun.shadow.bias = -0.1 / (sc.far - sc.near);
  }
  cloudShadows.update(cam, clock.time);
  scenery.update(cam);
}

// The scene pass renders once per node frame (PassNode.updateBeforeType is FRAME), and three advances the frame only in
// its own animation loop. Timing loops that draw several times before the next requestAnimationFrame must advance it
// themselves, or every draw after the first repeats only the tone-map quad.
const internals = renderer as unknown as { _nodes: { nodeFrame: { update(): void } } };
function draw(newFrame = false): number {
  const t0 = performance.now();
  if (newFrame) internals._nodes.nodeFrame.update();
  pipeline.render();
  return performance.now() - t0;
}

let paused = false;
function frame(): void {
  requestAnimationFrame(frame);
  if (paused) return;
  const now = performance.now();
  frameMs.push(now - clock.last);
  if (frameMs.length > 120) frameMs.shift();
  clock.last = now;
  clock.time += 1 / 60;
  update();
  renderMs.push(draw());
  if (renderMs.length > 120) renderMs.shift();
  showInfo();
}

const median = (a: readonly number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

function depthMode(): string {
  if (renderer.reversedDepthBuffer) return 'reversed';
  if (renderer.logarithmicDepthBuffer) return 'logarithmic';
  return 'standard';
}

function backendName(): string {
  const b = renderer.backend as { isWebGPUBackend?: boolean; isWebGLBackend?: boolean };
  return b.isWebGPUBackend ? 'WebGPU' : b.isWebGLBackend ? 'WebGL 2 (fallback)' : 'unknown';
}

let lastInfo = 0;
function showInfo(): void {
  const now = performance.now();
  if (now - lastInfo < 250) return;
  lastInfo = now;
  const info = renderer.info.render as unknown as { drawCalls: number; triangles: number };
  statsEl.textContent = [
    `backend ${backendName()}   depth ${depthMode()}   ground ${ground}${painted ? ` (finest ready ${painted.stats().finestReady})` : ''}`,
    `pixels ${renderer.domElement.width}×${renderer.domElement.height} (dpr ${dpr}, msaa ${samples})`,
    `frame ${median(frameMs).toFixed(2)} ms   render() ${median(renderMs).toFixed(2)} ms`,
    `draw calls ${info.drawCalls}   triangles ${(info.triangles / 1e6).toFixed(2)} M   chunks ${terrain.drawnCount} (+${terrain.pendingCount})`,
  ].join('\n');
}

// --- Playwright hooks ----------------------------------------------------------------------------------
/** Resolves when the GPU has finished everything submitted so far, the right way for each backend. */
async function gpuDone(): Promise<void> {
  const b = renderer.backend as unknown as { device?: GPUDevice; gl?: WebGL2RenderingContext };
  if (b.device) await b.device.queue.onSubmittedWorkDone();
  else if (b.gl) b.gl.readPixels(0, 0, 1, 1, b.gl.RGBA, b.gl.UNSIGNED_BYTE, new Uint8Array(4));
}

let firstFrame: { renderMs: number; totalMs: number } | null = null;

const trial = {
  info: () => ({
    backend: backendName(),
    depth: depthMode(),
    depthAsked,
    pixels: [renderer.domElement.width, renderer.domElement.height],
    dpr,
    samples,
    ground,
    errors,
    firstFrame,
    drawCalls: (renderer.info.render as unknown as { drawCalls: number }).drawCalls,
    triangles: renderer.info.render.triangles,
    chunks: terrain.drawnCount,
    scenery: scenery.counts(),
  }),
  ready: async () => {
    for (let i = 0; i < 4000 && (terrain.pendingCount > 0 || i < 10); i++) {
      update();
      await new Promise((r) => setTimeout(r, 20));
    }
    await scenery.ready();
    // Behind a loading screen: finish the painting.
    if (painted) for (let i = 0; i < 20 && !painted.idle; i++) update(Infinity);
    await gpuDone();
  },
  /** The painted ground's state. */
  painted: () => (painted ? { ...painted.stats(), last: paintLast } : null),
  /** Put the camera somewhere (metres, degrees); alt is above the ground. */
  place: (x: number, z: number, alt: number, yaw: number, pitch: number, roll = 0) => {
    const g = terrainHeightAt(x, z);
    camera.position.set(x, Math.max(g + 2, g + alt), z);
    camera.rotation.set(MathUtils.degToRad(pitch), MathUtils.degToRad(-yaw), MathUtils.degToRad(roll), 'YXZ');
    camera.updateMatrixWorld();
  },
  /**
   * One frame by hand, rendering paused: the camera moves by (dx, dz) metres at altitude alt with the given angles,
   * the scene updates (painting within its budget), draws, and the GPU finishes. Returns the painting's cost.
   */
  step: async (dx: number, dz: number, alt: number, yaw: number, pitch: number, roll = 0, budget?: number) => {
    paused = true;
    trial.place(camera.position.x + dx, camera.position.z + dz, alt, yaw, pitch, roll);
    await gpuDone();
    // The rest of the frame's update first (terrain streaming, scenery), then the painting alone, waited for.
    const t0 = performance.now();
    update(budget, false);
    const updateMs = performance.now() - t0;
    await gpuDone();
    const t1 = performance.now();
    // The GPU's own time, from the first painting pass to the end of the last (null without timestamp queries).
    const timer = new GPUTimer(renderer);
    timer.begin();
    if (painted) {
      painted.update(renderer, camera, terrain.group, budget);
      paintLast.cpuMs = performance.now() - t1;
    }
    const gpu = await timer.end();
    await gpuDone();
    const paintMs = performance.now() - t1;
    clock.time += 1 / 60;
    draw(true);
    await gpuDone();
    return {
      paintMs: +paintMs.toFixed(2),
      cpuMs: +paintLast.cpuMs.toFixed(3),
      updateMs: +updateMs.toFixed(2),
      gpuMs: gpu ? +gpu.delta.toFixed(3) : null,
      ...(painted ? painted.stats() : {}),
    };
  },
  /**
   * A still for comparing pictures: rendering paused, the camera placed, everything loaded and painted, and the
   * clock set to the same time (ripples, drifting cloud shadows) on every page.
   */
  shot: async (x: number, z: number, alt: number, yaw: number, pitch: number, roll = 0) => {
    paused = true;
    trial.place(x, z, alt, yaw, pitch, roll);
    for (let i = 0; i < 3000 && (terrain.pendingCount > 0 || i < 5 || (painted && !painted.idle)); i++) {
      update(Infinity);
      await new Promise((r) => setTimeout(r, 20));
    }
    clock.time = 100;
    update(Infinity);
    draw(true);
    await gpuDone();
    return painted ? painted.stats() : null;
  },
  resume: () => {
    paused = false;
  },
  /** K renders back to back, then wait for the GPU. ms per frame, and main-thread ms inside render(). */
  burst: async (rounds = 6, K = 24) => {
    paused = true;
    await new Promise((r) => setTimeout(r, 50));
    const per: number[] = [];
    const cpu: number[] = [];
    for (let i = 0; i < rounds + 1; i++) {
      for (let j = 0; j < 4; j++) draw(true);
      await gpuDone();
      let s = 0;
      const t0 = performance.now();
      for (let j = 0; j < K; j++) s += draw(true);
      await gpuDone();
      const t1 = performance.now();
      if (i) {
        per.push((t1 - t0) / K);
        cpu.push(s / K);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    paused = false;
    const r2 = (v: number) => +v.toFixed(2);
    return {
      med: r2(median(per)),
      rounds: per.map(r2),
      min: r2(Math.min(...per)),
      max: r2(Math.max(...per)),
      renderCpu: r2(median(cpu)),
      ...trial.info(),
    };
  },
  /** The terrain shader as built for this backend: its length, and how many times the pattern's functions are called. */
  shader: async () => {
    const chunk = terrain.group.children.find((o) => (o as { isMesh?: boolean }).isMesh);
    if (!chunk) return null;
    const s = await renderer.debug.getShaderAsync(scene, camera, chunk);
    const f = s.fragmentShader ?? '';
    const calls = (name: string) => f.split(`${name}(`).length - 1;
    return {
      fragmentChars: f.length,
      vertexChars: (s.vertexShader ?? '').length,
      tvoronoi: calls('tvoronoi'),
      craters: calls('craters'),
      tnoise: calls('tnoise'),
      cloudShadow: calls('cloudShadow'),
    };
  },
  hide: (names: string[]) => {
    for (const n of names) for (const o of layers[n] ?? []) o.visible = false;
  },
  show: (names: string[]) => {
    for (const n of names) for (const o of layers[n] ?? []) o.visible = true;
  },
};
const layers: Record<string, Object3D[]> = { terrain: [terrain.group], ...scenery.layers };
(window as unknown as { __trial: typeof trial }).__trial = trial;

// --- start ----------------------------------------------------------------------------------------------
async function start(): Promise<void> {
  await renderer.init();
  // The fallback silently drops reversed depth without EXT_clip_control, and does not switch to logarithmic
  // depth by itself (visuals.md, "The port"). Choose after init(), before any material is built.
  if (!renderer.reversedDepthBuffer && depthAsked !== 'standard')
    (renderer as unknown as { logarithmicDepthBuffer: boolean }).logarithmicDepthBuffer = true;
  started = true;
  update();
  for (let i = 0; i < 400 && terrain.drawnCount === 0; i++) {
    await new Promise((r) => setTimeout(r, 20));
    update();
  }
  // First frame, shaders compiled inside it, finished on the GPU.
  const t0 = performance.now();
  const rm = draw();
  await gpuDone();
  firstFrame = { renderMs: +rm.toFixed(1), totalMs: +(performance.now() - t0).toFixed(1) };
  requestAnimationFrame(frame);
}
start().catch((e: unknown) => showError(`start failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
