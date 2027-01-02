/**
 * A paused picture holds still: the flames' and flashes' flicker runs on each particle's own age, which only
 * `update(dt)` moves, not on the renderer's wall clock (photo mode, a paused replay).
 */
import { LinearSRGBColorSpace, NoToneMapping, OrthographicCamera, Scene, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { FLAME_SHAPE, ParticlePool } from './particles';

const W = 64;

it('a flame and a flash hold still while time stands still, however long the renderer runs', async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: W });
  const r = await createGpuRenderer(canvas, { backend: 'webgl', antialias: false });
  r.toneMapping = NoToneMapping;
  r.outputColorSpace = LinearSRGBColorSpace;
  const gl = (r.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  // The node frame three's `time` reads; r188 keeps it private.
  const frame = (r as unknown as { _nodes: { nodeFrame: { update(): void; time: number } } })._nodes.nodeFrame;
  const flame = new ParticlePool(4, false);
  const flash = new ParticlePool(4, true);
  const rand = vi.spyOn(Math, 'random').mockReturnValue(0.35);
  flame.spawn({
    x: -0.5,
    y: 0,
    z: 0,
    size0: 0.5,
    size1: 0.5,
    color: [1, 1, 1],
    life: 9,
    shape: FLAME_SHAPE,
    heat: 1.2,
    heatTau: 9,
    alpha0: 1,
    alpha1: 1,
  });
  flash.spawn({ x: 0.5, y: 0, z: 0, size0: 0.5, size1: 0.5, color: [2, 1, 0.3], life: 9, alpha0: 1, alpha1: 1, stretch: 1, vx: 1 });
  rand.mockRestore();
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  cam.position.z = 2;
  const scene = new Scene().add(flame.mesh, flash.mesh);
  const px = new Uint8Array(W * W * 4);
  const draw = (wallSeconds: number, dt: number) => {
    for (const p of [flame, flash]) p.update(dt, new Vector3(), cam, true);
    frame.time += wallSeconds;
    r.render(scene, cam);
    gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px.slice();
  };
  const changed = (a: Uint8Array, b: Uint8Array) => {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) >= 4) n++;
    return n;
  };
  try {
    const first = draw(0, 0.5);
    expect(first.some((v, i) => i % 4 === 0 && v > 40)).toBe(true);
    // The renderer's clock runs on, the effects' doesn't.
    expect(changed(first, draw(0.5, 0))).toBe(0);
    expect(changed(first, draw(3.7, 0))).toBe(0);
    // Control: the effects' clock runs, and the flicker moves.
    expect(changed(first, draw(0, 0.5))).toBeGreaterThan(20);
    expect(gl.getError()).toBe(0);
  } finally {
    flame.dispose();
    flash.dispose();
    releaseRenderer(r);
  }
});

it('a flame flickers on smoothly through a long flight: no frame jumps, whatever the flight’s length', async () => {
  // The flicker ran on the pool's clock, which started again from 0 every 1,024 s: in that frame every flame
  // jumped at once (1,308 of 4,096 pixels changed by 32 or more, against 376 and 228 in the frames either side).
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: W });
  const r = await createGpuRenderer(canvas, { backend: 'webgl', antialias: false });
  r.toneMapping = NoToneMapping;
  r.outputColorSpace = LinearSRGBColorSpace;
  const gl = (r.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
  cam.position.z = 5;
  const wind = new Vector3();
  const px = new Uint8Array(W * W * 4);
  const pools: ParticlePool[] = [];
  const jumped = (a: Uint8Array, b: Uint8Array) => {
    let n = 0;
    for (let i = 0; i < a.length; i += 4)
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) >= 32) n++;
    return n;
  };
  try {
    for (const simple of [false, true]) {
      const pool = new ParticlePool(4, false, { simple });
      pools.push(pool);
      const scene = new Scene().add(pool.mesh);
      // Some 17 minutes into a flight, a quarter of a second before the old clock's wrap.
      pool.update(1024 - 0.25, wind, cam, true);
      const rand = vi.spyOn(Math, 'random').mockReturnValue(0.35);
      pool.spawn({
        x: 0,
        y: 0,
        z: 0,
        size0: 1,
        size1: 1,
        color: [1, 1, 1],
        life: 1,
        shape: FLAME_SHAPE,
        heat: 1.2,
        heatTau: 1,
        alpha0: 1,
        alpha1: 1,
      });
      rand.mockRestore();
      const draw = (dt: number) => {
        pool.update(dt, wind, cam, true);
        r.render(scene, cam);
        gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px.slice();
      };
      const frames = [draw(0.25 - 3 / 64)];
      for (let i = 0; i < 6; i++) frames.push(draw(1 / 64));
      const steps = frames.slice(1).map((f, i) => jumped(frames[i], f));
      const typical = [...steps].sort((a, b) => a - b)[3];
      expect(Math.max(...steps), `${simple ? 'simple' : 'full'}: ${steps}`).toBeLessThan(Math.max(60, typical * 2));
    }
    expect(gl.getError()).toBe(0);
  } finally {
    for (const p of pools) p.dispose();
    releaseRenderer(r);
  }
});
