/**
 * Volumetric cumulus and stratocumulus on Medium, High and Ultra (docs/world.md, "Clouds"): owns the noise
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
import { CloudField, cloudDrift } from '../../world/clouds';
import type { QualityPreset } from '../quality';
import { skyRadiance, type SkyParams } from '../sky';
import { CloudAccumulation } from './cloudAccumulation';
import { createMarchMaterial, createMarchUniforms, type MarchUniforms } from './cloudMarch';
import { buildCloudNoise, DETAIL_N, SHAPE_N, type CloudNoise } from './cloudNoise';
import { CloudMap, mapSpan, overcastSlab } from './cloudShape';
import { CloudShadowPass } from './cloudShadowPass';
import type { CloudShadows } from '../cloudShadows';

/** Reduced resolution, samples per ray and detail range per preset. */
export interface VolumetricOptions {
  scale: number;
  steps: number;
  detailM: number;
}

export function volumetricOptions(q: QualityPreset): VolumetricOptions | null {
  if (!q.volumetricClouds) return null;
  return q.volumetricClouds;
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

/** Start building the noise in a worker; resolves on the main thread's build where workers aren't available. */
function loadNoise(): Promise<CloudNoise> {
  if (typeof Worker === 'undefined') return Promise.resolve(buildCloudNoise());
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./cloudNoise.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(buildCloudNoise());
      return;
    }
    worker.onmessage = (e: MessageEvent<CloudNoise>) => {
      resolve(e.data);
      worker.terminate();
    };
    worker.onerror = () => {
      worker.terminate();
      resolve(buildCloudNoise());
    };
    worker.postMessage(0);
  });
}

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
  private readonly drift = new Vector3();
  private readonly prevDrift = new Vector3();
  private readonly prevCam = new Vector3(1e9, 0, 0);
  private readonly prevQuat = new Matrix4();
  private readonly tmp = new Vector3();
  private disposed = false;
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
    this.weather = weather;
    this.field = new CloudField(weather);
    this.map = new CloudMap(mapSpan(q.cloudRadius));
    this.u.far.value = q.cloudRadius;
    // Placeholders until the worker answers: uncarved bodies.
    this.shape = volume(new Uint8Array(SHAPE_N * SHAPE_N * SHAPE_N).fill(128), SHAPE_N);
    this.detail = volume(new Uint8Array(DETAIL_N * DETAIL_N * DETAIL_N).fill(0), DETAIL_N);
    this.marchMat = createMarchMaterial(
      this.u,
      { map: this.map.texture, relief: this.map.relief, shape: this.shape, detail: this.detail },
      o,
      shadow,
    );
    this.quad = new QuadMesh(this.marchMat);
    this.acc = new CloudAccumulation(o.scale, hazeFor);
    this.shadowPass =
      shadows?.gpuTarget != null
        ? new CloudShadowPass(
            shadows.gpuTarget,
            { map: this.map.texture, relief: this.map.relief, shape: this.shape, detail: this.detail },
            this.u.rect,
            this.u.slab,
            shadows.uniforms.uCloudShadowRect.value as Vector4,
          )
        : null;
    for (const s of this.acc.slices) this.group.add(s);
    this.ready = loadNoise().then((n) => {
      if (this.disposed) return;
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
    const rgb: [number, number, number] = [0, 0, 0];
    // Sky light: from straight up (away from the sun a little), and from low around the horizon.
    skyRadiance(this.tmp.set(-sunDir.x * 0.3, 1, -sunDir.z * 0.3).normalize(), sky, rgb);
    u.skyTop.value.set(...rgb).multiplyScalar(0.8);
    const acc = [0, 0, 0];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      skyRadiance(this.tmp.set(Math.cos(a), 0.15, Math.sin(a)).normalize(), sky, rgb);
      for (let c = 0; c < 3; c++) acc[c] += rgb[c] / 8;
    }
    u.skyLow.value.set(acc[0], acc[1], acc[2]).multiplyScalar(0.6);
    // Ground light: sunlight and skylight off the fields.
    const sunUp = Math.max(0, sunDir.y);
    // Mostly grey: the fields' green is a tint in the light they throw up, not its colour.
    const g = (groundAlbedo.x + groundAlbedo.y + groundAlbedo.z) / 3;
    const albedo = this.tmp.set(g, g, g).lerp(groundAlbedo, 0.08);
    u.ground.value
      .copy(albedo)
      .multiplyScalar(sunUp * 0.45)
      .multiply(sunColor)
      .addScaledVector(albedo, (acc[0] + acc[1] + acc[2]) * 0.3);
    const slab = overcastSlab(w);
    u.slab.value.set(slab?.lo ?? 0, slab?.hi ?? 0, slab?.density ?? 0);
    this.acc.invalidate();
  }

  /** March and resolve for this frame's camera (before the scene pass). `time` is mission time. */
  render(renderer: WebGPURenderer, camera: Camera, time: number): void {
    const w = this.weather;
    const clear = this.field.clear;
    this.group.visible = !clear;
    if (clear) return;
    const u = this.u;
    const d = cloudDrift(w, time);
    this.drift.set(d.x, 0, d.z);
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
    if (Math.hypot(fx - this.map.centerX, fz - this.map.centerZ) > 3000) {
      this.map.build(this.field, fx, fz);
      if (this.shadows) this.shadows.gpuDirty = true;
    }
    u.rect.value.copy(this.map.rect);
    u.drift.value.set(d.x, d.z);
    u.cam.value.copy(cam);
    u.invProj.value.copy(camera.projectionMatrixInverse);
    u.camWorld.value.copy(camera.matrixWorld);
    const slab = u.slab.value;
    const lo = Math.min(w.cloudBaseM - 160, slab.z > 0 ? slab.x - 120 : 1e9);
    const hi = Math.max(this.map.top + 60, slab.z > 0 ? slab.y + 160 : -1e9);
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
    this.map.dispose();
    this.shape.dispose();
    this.detail.dispose();
    this.marchMat.dispose();
    this.shadowPass?.dispose();
    this.acc.dispose();
  }
}
