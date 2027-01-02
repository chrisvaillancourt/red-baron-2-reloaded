/**
 * Volumetric cumulus and stratocumulus on High and Ultra on a computer (docs/world.md, "Clouds"): owns the noise
 * volumes, the body map, the march and the accumulation, and sets their inputs from the weather, the sun and the
 * camera. CloudLayer (../clouds.ts) uses it in place of its sprites.
 *
 * Each frame, before the scene pass: rebuild the map if the camera has travelled (drifting frame), march at
 * reduced resolution, resolve into the history. The scene pass then draws the three slices (`group`).
 */
import {
  Data3DTexture,
  Group,
  LinearFilter,
  Matrix4,
  RedFormat,
  RepeatWrapping,
  UnsignedByteType,
  Vector3,
  type Camera,
  type Vector4,
} from 'three';
import { QuadMesh, type Node, type NodeMaterial, type WebGPURenderer } from 'three/webgpu';
import type { Weather } from '../../core/types';
import { CloudField } from '../../world/clouds';
import type { QualityPreset } from '../quality';
import type { SkyParams } from '../sky';
import { CloudAccumulation } from './cloudAccumulation';
import { cloudLightInputs, deckLightCpu, insideWeightCpu } from './cloudLight';
import { createMarchMaterial, createMarchUniforms, type MarchOptions, type MarchUniforms } from './cloudMarch';
import { buildCloudNoise, DETAIL_N, SHAPE_N, type CloudNoise } from './cloudNoise';
import { CloudMap, mapSpan, overcastSlab, slabExtentHi, slabExtentLo } from './cloudShape';
import { CloudShadowPass } from './cloudShadowPass';
import type { CloudShadows } from '../cloudShadows';

/** Reduced resolution, samples per ray and detail range per preset. */
export interface VolumetricOptions extends MarchOptions {
  scale: number;
}

export function volumetricOptions(q: QualityPreset): VolumetricOptions | null {
  if (!q.volumetricClouds) return null;
  return q.volumetricClouds;
}

/**
 * In the dev build only, the URL can change the march to measure variants in one job: `?cloudScale=0.4&cloudSteps=72&
 * cloudDetail=5000&deckLight=1.3`.
 */
function devTuned(o: VolumetricOptions, u: MarchUniforms): VolumetricOptions {
  if (!import.meta.env?.DEV) return o;
  const s = new URLSearchParams(globalThis.location?.search ?? '');
  const num = (k: string, v: number) => {
    const x = Number(s.get(k) || NaN);
    return Number.isFinite(x) && x > 0 ? x : v;
  };
  u.deckLight.value = num('deckLight', u.deckLight.value);
  const opt = (k: string) => (s.has(k) ? Number(s.get(k)) : undefined);
  return {
    scale: num('cloudScale', o.scale),
    steps: num('cloudSteps', o.steps),
    detailM: num('cloudDetail', o.detailM),
    emptyBound: opt('cloudEmpty'),
    tailSteps: opt('cloudTail'),
    tailMin: opt('cloudTailMin'),
    tailLight: (['once', 'each', 'none'] as const).find((m) => m === s.get('cloudTailLight')),
  };
}

function volume(data: Uint8Array, n: number): Data3DTexture {
  const t = new Data3DTexture(data, n, n, n);
  t.format = RedFormat;
  t.type = UnsignedByteType;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
  t.unpackAlignment = 1;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/**
 * How long the noise worker may take (ms) before the main thread builds the noise itself (about 0.7 s). Shorter than
 * every loading wait that waits for the clouds (a recovered flight's 6 s, flightSession.ts RECOVER_TERRAIN_MS; a new
 * flight's or replay's 12 s), so the build happens behind the loading card, never in flight.
 */
export const NOISE_DEADLINE_MS = 4000;

/**
 * Start building the noise in a worker; the main thread builds it where workers aren't available, when the worker
 * fails, and when it hasn't answered within NOISE_DEADLINE_MS (a mission waits for the clouds: Airfield Defense's
 * loading). Resolves null, building nothing, once `cancel` is called (the world has gone); cancel stops the worker.
 */
function loadNoise(): { noise: Promise<CloudNoise | null>; cancel: () => void } {
  if (typeof Worker === 'undefined') return { noise: Promise.resolve(buildCloudNoise()), cancel: () => {} };
  let cancel = () => {};
  const noise = new Promise<CloudNoise | null>((resolve) => {
    let worker: Worker | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (n: (() => CloudNoise) | null) => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      worker?.terminate();
      worker = null;
      resolve(n ? n() : null);
    };
    cancel = () => settle(null);
    try {
      worker = new Worker(new URL('./cloudNoise.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      settle(buildCloudNoise);
      return;
    }
    worker.onmessage = (e: MessageEvent<CloudNoise>) => {
      if (worker) settle(() => e.data);
    };
    worker.onerror = worker.onmessageerror = (e: Event) => {
      // Dealt with here: keep it from the window, which would show the fatal-error card (as workerPool.ts).
      e.preventDefault();
      if (!worker) return;
      console.error('cloud noise worker error', e);
      settle(buildCloudNoise);
    };
    timer = setTimeout(() => {
      if (!worker) return;
      console.error('cloud noise worker did not answer');
      settle(buildCloudNoise);
    }, NOISE_DEADLINE_MS);
    worker.postMessage(0);
  });
  return { noise, cancel };
}

/** How far the camera goes from the map's centre (m) before a new map is built over the next frames. */
const RECENTER_M = 3000;
/** Farther than this (m) from the centre, a new map is built at once: the old one no longer covers the view. */
const JUMP_M = 6000;
/** Main-thread time a frame (ms) for a map being built over frames. */
const MAP_STEP_MS = 1.5;

export class VolumetricClouds {
  readonly group = new Group();
  readonly ready: Promise<void>;
  private readonly u: MarchUniforms = createMarchUniforms();
  private readonly map: CloudMap;
  private readonly shape: Data3DTexture;
  private readonly detail: Data3DTexture;
  private readonly marchMat: NodeMaterial;
  private readonly quad: QuadMesh;
  private readonly acc: CloudAccumulation;
  private field: CloudField;
  private weather: Weather;
  private frame = 0;
  /** Last frame's mission time, to see the clouds' own time jump (a replay seek). */
  private prevTime = NaN;
  private readonly drift = new Vector3();
  private readonly prevDrift = new Vector3();
  private readonly prevCam = new Vector3(1e9, 0, 0);
  private readonly prevQuat = new Matrix4();
  private readonly tmp = new Vector3();
  private disposed = false;
  /** DECK_LIGHT, or what the dev build was asked for. */
  private readonly deckLight: number;
  private readonly cancelNoise: () => void;
  private readonly shadowPass: CloudShadowPass | null;
  /** ms of the last map rebuild (diagnostics). */
  get mapMs(): number {
    return this.map.lastBuildMs;
  }

  constructor(
    q: QualityPreset,
    o: VolumetricOptions,
    weather: Weather,
    hazeFor: (rgb: Node<'vec3'>, distance: Node<'float'>, dir: Node<'vec3'>) => Node<'vec3'>,
    shadow: ((xz: Node<'vec2'>) => Node<'float'>) | null,
    private readonly shadows: CloudShadows | null,
  ) {
    this.group.name = 'volumetric-clouds';
    o = devTuned(o, this.u);
    this.deckLight = this.u.deckLight.value;
    this.weather = weather;
    this.field = new CloudField(weather);
    this.map = new CloudMap(mapSpan(q.cloudRadius));
    this.u.far.value = q.cloudRadius;
    // Placeholders until the worker answers: uncarved bodies.
    this.shape = volume(new Uint8Array(SHAPE_N * SHAPE_N * SHAPE_N).fill(128), SHAPE_N);
    this.detail = volume(new Uint8Array(DETAIL_N * DETAIL_N * DETAIL_N).fill(0), DETAIL_N);
    this.marchMat = createMarchMaterial(
      this.u,
      { map: this.map.texture, aux: this.map.aux, shape: this.shape, detail: this.detail },
      o,
      shadow,
    );
    this.quad = new QuadMesh(this.marchMat);
    this.acc = new CloudAccumulation(o.scale, hazeFor);
    this.shadowPass =
      shadows?.gpuTarget != null
        ? new CloudShadowPass(
            shadows.gpuTarget,
            { map: this.map.texture, aux: this.map.aux, shape: this.shape, detail: this.detail },
            this.u.rect,
            this.u.slab,
            shadows.uniforms.uCloudShadowRect.value as Vector4,
          )
        : null;
    for (const s of this.acc.slices) this.group.add(s);
    const load = loadNoise();
    this.cancelNoise = load.cancel;
    this.ready = load.noise.then((n) => {
      if (this.disposed || !n) return;
      (this.shape.image as { data: Uint8Array }).data = n.shape;
      (this.detail.image as { data: Uint8Array }).data = n.detail;
      this.shape.needsUpdate = true;
      this.detail.needsUpdate = true;
      this.acc.invalidate();
      if (this.shadows) this.shadows.gpuDirty = true;
    });
  }

  /** Weather, sun and sky: the light the clouds are lit by. */
  setWeather(w: Weather, sunDir: Vector3, sunColor: Vector3, sky: SkyParams, groundAlbedo: Vector3): void {
    const changed =
      w.cloudCover !== this.weather.cloudCover ||
      w.cloudBaseM !== this.weather.cloudBaseM ||
      w.cloudTopM !== this.weather.cloudTopM ||
      w.wind.some((v, i) => v !== this.weather.wind[i]);
    this.weather = w;
    if (changed) {
      this.field = new CloudField(w);
      this.map.centerX = 1e12;
    }
    const u = this.u;
    u.sunDir.value.copy(sunDir);
    u.sun.value.copy(sunColor);
    const li = cloudLightInputs(sunDir, [sunColor.x, sunColor.y, sunColor.z], sky, [groundAlbedo.x, groundAlbedo.y, groundAlbedo.z]);
    u.skyTop.value.set(...li.skyTop);
    u.skyLow.value.set(...li.skyLow);
    u.skyAnti.value.set(...li.skyAnti);
    u.ground.value.set(...li.ground);
    const slab = overcastSlab(w);
    u.slab.value.set(slab?.lo ?? 0, slab?.hi ?? 0, slab?.density ?? 0);
    u.deckLight.value = deckLightCpu(slab?.density ?? 0, this.deckLight);
    this.acc.invalidate();
  }

  /**
   * Draw what is kept from frame to frame again in the next one: the shadows on the ground and the cloud's history. A
   * loading screen's drawing leaves out what has no pipeline yet, and these would keep that.
   */
  drawAfresh(): void {
    this.acc.invalidate();
    if (this.shadows) this.shadows.gpuDirty = true;
  }

  /** March and resolve for this frame's camera (before the scene pass). `time` is mission time. */
  render(renderer: WebGPURenderer, camera: Camera, time: number): void {
    const w = this.weather;
    const clear = this.field.clear;
    this.group.visible = !clear;
    if (clear) {
      // Nothing to veil or shade: not the last cloud's result.
      this.acc.deactivate();
      return;
    }
    const u = this.u;
    // The clouds' own time jumped (a replay seek, either way): last frame's cloud is not this time's. A pause or photo
    // mode holds the time; a frame is well under a second even in a fast replay.
    if (!(Math.abs(time - this.prevTime) < 1)) this.acc.invalidate();
    this.prevTime = time;
    const d = this.drift.set(w.wind[0] * time, 0, w.wind[2] * time);
    const cam = camera.getWorldPosition(this.tmp);
    // A camera cut: start the history afresh.
    const moved = cam.distanceTo(this.prevCam);
    const e1 = camera.matrixWorld.elements;
    const e0 = this.prevQuat.elements;
    const fwdDot = e1[8] * e0[8] + e1[9] * e0[9] + e1[10] * e0[10];
    if (moved > 300 || fwdDot < 0.8) this.acc.invalidate();
    this.prevCam.copy(cam);
    this.prevQuat.copy(camera.matrixWorld);
    const fx = cam.x - d.x;
    const fz = cam.z - d.z;
    // The map follows the camera: once it is RECENTER_M off centre a new one is built over the next frames, at most
    // MAP_STEP_MS a frame, the old one in use until it is complete (the texels fall on the same grid, so nothing
    // moves at the change). A jump (the first map, a weather change, a cut or a seek far away) builds it at once.
    const off = Math.hypot(fx - this.map.centerX, fz - this.map.centerZ);
    let rebuilt = false;
    if (off > JUMP_M) {
      this.map.build(this.field, fx, fz);
      rebuilt = true;
    } else {
      if (off > RECENTER_M && !this.map.building) this.map.begin(this.field, fx, fz);
      if (this.map.building) rebuilt = this.map.step(MAP_STEP_MS);
    }
    if (rebuilt && this.shadows) this.shadows.gpuDirty = true;
    u.rect.value.copy(this.map.rect);
    u.drift.value.set(d.x, d.z);
    u.cam.value.copy(cam);
    u.inCloud.value = insideWeightCpu(this.field.densityAt(cam.x, cam.y, cam.z, time));
    u.invProj.value.copy(camera.projectionMatrixInverse);
    u.camWorld.value.copy(camera.matrixWorld);
    const slab = u.slab.value;
    // The band holds the whole deck, its lowest bellies and highest rolls included: a band that cut them drew flat sheets.
    const lo = Math.min(w.cloudBaseM - 160, slab.z > 0 ? slabExtentLo(slab.x) - 20 : 1e9);
    const hi = Math.max(this.map.top + 60, slab.z > 0 ? slabExtentHi(slab.y) + 20 : -1e9);
    u.band.value.set(lo, hi);
    u.frame.value = this.frame = (this.frame + 1) % 4096;
    if (this.shadowPass && this.shadows?.gpuDirty) {
      this.shadows.gpuDirty = false;
      this.shadowPass.render(renderer, u.sunDir.value, u.band.value);
    }
    const target = this.acc.marchTarget(renderer);
    this.quad.material = this.marchMat;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
    renderer.setRenderTarget(null);
    this.acc.resolve(renderer, camera, this.tmp.copy(this.drift).sub(this.prevDrift));
    this.prevDrift.copy(this.drift);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelNoise();
    this.map.dispose();
    this.shape.dispose();
    this.detail.dispose();
    this.marchMat.dispose();
    this.shadowPass?.dispose();
    this.acc.dispose();
  }
}
