/**
 * What the cloud keeps from earlier frames: nothing across a jump of the clouds' own time (a replay seek), and no veil
 * or shafts once the weather clears (cloudAccumulation.ts).
 */
import { DataUtils, DoubleSide, HalfFloatType, Mesh, PerspectiveCamera, PlaneGeometry, RenderTarget, Scene, Vector3 } from 'three';
import { float, vec3 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { Weather } from '../../core/types';
import { atmosphereFor } from '../atmosphere';
import { advanceNodeFrame, createGpuRenderer } from '../gpuRenderer';
import { applyHazeAlong, hazeAirMie, hazeAirRayleigh, hazeDensity, hazeShafts } from '../haze';
import { QUALITY } from '../quality';
import { forgetVolumetricShaders, markVolumetricShaders } from '../volumetricShaders';
import { cloudVeil, cloudVeilState } from './cloudAccumulation';
import { VolumetricClouds } from './volumetricClouds';

const w: Weather = { cloudCover: 0.55, cloudBaseM: 1710, cloudTopM: 3014, wind: [4, 0, -1], visibilityM: 30000, turbulence: 0.15 };
const q = QUALITY.high;
const atm = atmosphereFor('1918-08-06', 'afternoon', w);
const sun = new Vector3(...atm.sunColor).multiplyScalar(atm.sunIntensity);

async function world(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const r = await createGpuRenderer(canvas, { backend: 'webgl', antialias: false });
  r.setSize(size, size, false);
  markVolumetricShaders(r, true);
  const v = new VolumetricClouds(q, q.volumetricClouds!, w, applyHazeAlong, null, null);
  v.setWeather(w, atm.sunDirection, sun, atm.sky, new Vector3(0.2, 0.2, 0.2));
  hazeAirRayleigh.value = atm.airRayleigh;
  hazeAirMie.value = atm.airMie;
  hazeDensity.value = 2 / 30000;
  await v.ready;
  const acc = (v as unknown as { acc: { history: RenderTarget[]; width: number; invalidate(): void } }).acc;
  const opacity = async () => {
    const t = acc.history[1];
    const px = await r.readRenderTargetPixelsAsync(t, 0, 0, t.width, t.height, 0);
    return Array.from(px as Uint16Array, (x, i) => (i % 4 === 3 ? DataUtils.fromHalfFloat(x) : 0)).filter((_, i) => i % 4 === 3);
  };
  const done = async () => {
    v.dispose();
    await r.dispose();
    forgetVolumetricShaders(r);
  };
  return { r, v, acc, opacity, done };
}

describe('the cloud history', () => {
  it('starts afresh when the clouds jump in time (a replay seek), the camera still', async () => {
    const { r, v, acc, opacity, done } = await world(95);
    try {
      const cam = new PerspectiveCamera(62, 1, 0.2, q.farPlane);
      cam.position.set(7002, 2239, -8453);
      cam.lookAt(7003, 2239, -8453);
      cam.updateMatrixWorld();
      const frame = async (t: number) => {
        advanceNodeFrame(r);
        v.render(r, cam, t);
        return opacity();
      };
      for (let i = 0; i < 8; i++) await frame(0);
      const jumped = [await frame(300), await frame(300)];
      // The same frames from a history known to be fresh.
      acc.invalidate();
      (v as unknown as { frame: number }).frame -= 2;
      const fresh = [await frame(300), await frame(300)];
      let stale = 0;
      for (let i = 0; i < fresh[0].length; i++) if (jumped[0][i] > 0.5 && fresh[0][i] < 0.05 && fresh[1][i] < 0.05) stale++;
      expect(stale, `${stale} of ${fresh[0].length} pixels kept the cloud of 300 s before`).toBe(0);
    } finally {
      await done();
    }
  });

  it('leaves no veil or shafts behind when the weather clears', async () => {
    const { r, v, done } = await world(13);
    const dst = new RenderTarget(13, 13, { type: HalfFloatType });
    const screen = new MeshBasicNodeMaterial({ fog: false, side: DoubleSide });
    screen.colorNode = vec3(cloudVeil(float(6500)));
    const plane = new Mesh(new PlaneGeometry(30, 30), screen);
    plane.rotation.y = -Math.PI / 2;
    plane.frustumCulled = false;
    const scene = new Scene();
    scene.add(plane, v.group);
    const cam = new PerspectiveCamera(1, 1, 0.2, q.farPlane);
    cam.position.set(7002, 2239, -8453);
    cam.lookAt(7003, 2239, -8453);
    cam.updateMatrixWorld();
    plane.position.set(7042, 2239, -8453);
    plane.updateMatrixWorld();
    const shot = async () => {
      advanceNodeFrame(r);
      v.render(r, cam, 0);
      r.setRenderTarget(dst);
      r.render(scene, cam);
      r.setRenderTarget(null);
      const a = await r.readRenderTargetPixelsAsync(dst, 6, 6, 1, 1);
      return DataUtils.fromHalfFloat((a as Uint16Array)[0]);
    };
    try {
      for (let i = 0; i < 6; i++) await shot();
      expect(await shot()).toBeLessThan(0.5);
      v.setWeather({ ...w, cloudCover: 0 }, atm.sunDirection, sun, atm.sky, new Vector3(0.2, 0.2, 0.2));
      expect(await shot()).toBeCloseTo(1, 3);
      expect(cloudVeilState.active).toBe(false);
      expect((hazeShafts.value.image as { width: number }).width).toBe(1);
    } finally {
      screen.dispose();
      plane.geometry.dispose();
      dst.dispose();
      await done();
    }
  });
});
