import { BoxGeometry, Color, Mesh, PerspectiveCamera, Scene } from 'three';
import { MeshStandardNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { expect, it } from 'vitest';
import { PostFx } from './postFx';

it('looks through another camera without building a shader again (a replay changing views, photo mode)', async () => {
  const renderer = new WebGPURenderer({
    canvas: Object.assign(document.createElement('canvas'), { width: 64, height: 64 }),
    forceWebGL: true,
  });
  await renderer.init();
  const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  let linked = 0;
  const link = gl.linkProgram.bind(gl);
  gl.linkProgram = (p) => (linked++, link(p));
  const scene = new Scene();
  scene.background = new Color(0, 0, 0);
  scene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardNodeMaterial({ emissive: 0xffffff })));
  const toBox = new PerspectiveCamera(50, 1, 0.1, 100);
  toBox.position.set(0, 0, 3);
  const away = new PerspectiveCamera(50, 1, 0.1, 100);
  away.position.set(0, 0, 3);
  away.rotation.y = Math.PI;
  const fx = new PostFx({ effects: false, bloom: false, bloomStrength: 0, bloomThreshold: 1, vignette: 0, grain: 0 } as never);
  const middle = () => {
    const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 }).getContext('2d')!;
    c.drawImage(renderer.domElement, 0, 0);
    return c.getImageData(32, 32, 1, 1).data[0];
  };
  const draw = (camera: PerspectiveCamera) => {
    camera.updateMatrixWorld();
    fx.render(renderer, scene, camera, 0);
    return middle();
  };
  expect(draw(toBox)).toBeGreaterThan(200);
  const before = linked;
  expect(before).toBeGreaterThan(0);
  expect(draw(away)).toBeLessThan(30);
  expect(draw(toBox)).toBeGreaterThan(200);
  expect(linked).toBe(before);
  fx.dispose();
  await renderer.dispose();
});
