/**
 * A burning aircraft must stay about as easy to see through its own fire as before step 7 of the visuals plan: fires
 * can be blown out, so a pursuer must keep seeing the target, and the AI doesn't see flames at all. This renders a
 * Camel (the procedural stand-in, painted dark and then light) flying away at 50 m/s with its fire and smoke, from a
 * chase camera 150 m behind and some meters above or below, on the WebGL 2 fallback at Low, and measures how much of the
 * contrast between the two paints survives, against the same aircraft with no effects: over the whole picture, and
 * in the eight columns through the fuselage. BEFORE holds the same measure of the trail before step 7 (the additive
 * flames of 09c9880), taken with this test's flight and seeds; the flames may cost at most 10 points more of the
 * whole and half of the fuselage's columns.
 */
import { ACESFilmicToneMapping, Color, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, SRGBColorSpace, Scene, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import type { WorldQuery } from '../../core/interfaces';
import { getAircraft } from '../../data/aircraft';
import { sunDirectionFor } from '../../world/sun';
import { buildFallbackModel } from '../aircraft/fallbackModel';
import { createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { PostFx } from '../post/postFx';
import { releaseGpuResources } from '../releaseGpu';
import { EffectsSystem } from './effectsSystem';

/**
 * Contrast kept [whole picture, fuselage columns] at 09c9880, by the camera's height above the aircraft. From below,
 * a pursuer's usual place, the flame trailing back between him and the airframe hides most of it: the flames as they
 * were rose as they trailed and kept 16 and 5% 15 and 12 m below.
 */
const BEFORE: Record<number, [number, number]> = { [-15]: [0.41, 0], [-12]: [0.26, 0], 30: [0.69, 0.31], 60: [0.85, 0.58] };
const HEIGHTS = [-15, -12, 30, 60];

const W = 64;
const SEEDS = 3;

it('a burning aircraft stays about as visible through its fire as before step 7', async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: W });
  const r = await createGpuRenderer(canvas, { backend: 'webgl', antialias: false });
  r.toneMapping = ACESFilmicToneMapping;
  r.outputColorSpace = SRGBColorSpace;
  const gl = (r.backend as unknown as { gl: WebGL2RenderingContext }).gl;
  // The shaders' clock and Math.random are both fixed, so the picture depends only on the seed.
  const now = vi.spyOn(performance, 'now').mockReturnValue(12000);
  const scene = new Scene();
  scene.background = new Color(0.25, 0.25, 0.25);
  const post = new PostFx({ effects: false, bloom: false, bloomStrength: 0, bloomThreshold: 0.86, grain: 0, vignette: 0 });
  const cam = new PerspectiveCamera(4.13, 1, 0.1, 90000);
  const template = buildFallbackModel(getAircraft('sopwith_camel'));
  const paints = [0.03, 0.65].map((grey) => {
    const obj = new Group();
    const plane = template.clone(true);
    const paint = new MeshBasicMaterial({ color: new Color(grey, grey, grey) });
    plane.traverse((o) => {
      if (o instanceof Mesh) o.material = paint;
    });
    obj.add(plane);
    obj.position.y = 1000;
    scene.add(obj);
    return obj;
  });
  const px = new Uint8Array(W * W * 4);
  const contrast = (): [number, number] => {
    const frames = paints.map((_, shown) => {
      paints.forEach((o, i) => (o.visible = i === shown));
      cam.updateMatrixWorld();
      post.render(r, scene, cam, 0);
      gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px.slice();
    });
    let sum = 0;
    let middle = 0;
    for (let i = 0; i < W * W * 4; i += 4) {
      const d =
        Math.abs(frames[1][i] - frames[0][i]) +
        Math.abs(frames[1][i + 1] - frames[0][i + 1]) +
        Math.abs(frames[1][i + 2] - frames[0][i + 2]);
      sum += d;
      const x = (i / 4) % W;
      if (x >= 28 && x < 36) middle += d;
    }
    return [sum, middle];
  };
  const random = Math.random;
  const seen: Record<number, [number, number]> = {};
  try {
    for (const height of HEIGHTS) {
      cam.position.set(0, 1000 + height, 150);
      cam.lookAt(0, 1000, 0);
      const clear = contrast();
      expect(clear[1]).toBeGreaterThan(0);
      let whole = 0;
      let middle = 0;
      for (let seed = 1; seed <= SEEDS; seed++) {
        let s = seed;
        Math.random = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
        const fx = new EffectsSystem(2500, () => 'allied', { simple: true, fireLights: 0 });
        fx.setLighting(
          sunDirectionFor('1917-06-01', 'midday'),
          new Color(0.884, 0.884, 0.884),
          new Color(0.4, 0.45, 0.55),
          new Color(0.15, 0.14, 0.12),
        );
        scene.add(fx.group);
        const ac = {
          id: 7,
          state: { position: new Vector3(0, 1000, 400), velocity: new Vector3(0, 0, -50), onGround: false },
          damage: { onFire: true, engineDead: false },
          outcome: null,
        };
        const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
        for (let f = 0; f < 480; f++) {
          ac.state.position.z = 400 - ((f + 1) * 50) / 60;
          cam.position.z = ac.state.position.z + 150;
          fx.update(1 / 60, cam, world, []);
        }
        const [t, m] = contrast();
        whole += t / clear[0] / SEEDS;
        middle += m / clear[1] / SEEDS;
        scene.remove(fx.group);
        fx.dispose();
      }
      seen[height] = [whole, middle];
    }
    const shown = JSON.stringify(seen);
    for (const h of HEIGHTS) {
      expect(seen[h][0], `whole picture at ${h} m: ${shown}`).toBeGreaterThan(BEFORE[h][0] - 0.1);
      expect(seen[h][1], `fuselage columns at ${h} m: ${shown}`).toBeGreaterThan(BEFORE[h][1] / 2);
    }
    expect(gl.getError()).toBe(0);
  } finally {
    Math.random = random;
    now.mockRestore();
    releaseGpuResources(scene);
    post.dispose();
    releaseRenderer(r);
  }
}, 20000);
