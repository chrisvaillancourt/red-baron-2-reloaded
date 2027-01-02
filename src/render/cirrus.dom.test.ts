/**
 * The altocumulus is a layer at ALTOCUMULUS_M that the view ray meets on its way up: from above it, a ray going up
 * never meets it, and at its height the pattern collapses onto the camera. Missions can start at 5,500 m.
 */
import { Mesh, PerspectiveCamera, PlaneGeometry, RenderTarget, Scene } from 'three';
import { cameraPosition, positionWorld, vec3 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { expect, it } from 'vitest';
import { ALTOCUMULUS_M, createCirrusUniforms, highCloudFn } from './cirrus';
import { advanceNodeFrame, createGpuRenderer } from './gpuRenderer';

it('draws the altocumulus overhead only from below it', async () => {
  const inputs = createCirrusUniforms();
  inputs.altoCover.value = 0.6;
  inputs.sky.value.setRGB(1, 1, 1);
  inputs.sun.value.setRGB(0, 0, 0);
  const r = await createGpuRenderer(document.createElement('canvas'), { backend: 'webgl', antialias: false });
  r.setSize(65, 65, false);
  const material = new MeshBasicNodeMaterial({ fog: false });
  material.colorNode = highCloudFn(inputs)(positionWorld.sub(cameraPosition).normalize(), vec3(0));
  const plane = new Mesh(new PlaneGeometry(100, 100), material);
  const camera = new PerspectiveCamera(100, 1, 0.3, 100);
  camera.up.set(0, 0, 1);
  const scene = new Scene().add(plane);
  const target = new RenderTarget(65, 65);
  /** Pixels lit by the layer (red channel over 1), looking straight up from `altitude`. */
  const lit = async (altitude: number) => {
    camera.position.set(1234, altitude, -5678);
    camera.lookAt(1234, altitude + 1, -5678);
    camera.updateMatrixWorld();
    plane.position.copy(camera.position);
    plane.position.y += 10;
    plane.quaternion.copy(camera.quaternion);
    advanceNodeFrame(r);
    r.setRenderTarget(target);
    r.render(scene, camera);
    r.setRenderTarget(null);
    const px = await r.readRenderTargetPixelsAsync(target, 0, 0, 65, 65);
    return Array.from(px).filter((v, i) => i % 4 === 0 && v > 1).length;
  };
  try {
    expect(await lit(3000)).toBeGreaterThan(100);
    expect(await lit(ALTOCUMULUS_M)).toBe(0);
    expect(await lit(5500)).toBe(0);
  } finally {
    plane.geometry.dispose();
    target.dispose();
    material.dispose();
    await r.dispose();
  }
});
