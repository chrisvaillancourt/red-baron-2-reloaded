import { BoxGeometry, Color, Mesh, type Material, PerspectiveCamera, PlaneGeometry, RenderTarget, Scene } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AerodromeLayer } from './aerodromes';
import { BombEffects } from './effects/bombEffects';
import { ON_GROUND } from './groundLayers';
import { lieOnGround } from './nodes/shared';
import { QUALITY } from './quality';
import { RoadRibbons } from './roadRibbons';
import { TownLayer } from './towns';

const SIZE = 512;
/** Strips lying on each other in a town, widest and lowest first, each with a color of its own. */
const STACK = [
  { name: 'grass', color: 0xff0000, width: 200 },
  { name: 'road', color: 0x00ff00, width: 150 },
  { name: 'verge', color: 0xffff00, width: 110 },
  { name: 'townRoad', color: 0xff00ff, width: 70 },
  { name: 'crater', color: 0x00ffff, width: 30 },
] as const;
const HEDGE = 0xffffff;

const VIEWS = [
  { view: 'low and far', up: 60, back: 600 },
  { view: 'at a middling height', up: 300, back: 300 },
  { view: 'from high above', up: 1000, back: 360 },
  { view: 'kilometers off', up: 400, back: 3000 },
];

describe.each(['reversed', 'logarithmic'] as const)('flat layers on the ground, %s depth', (mode) => {
  let renderer: WebGPURenderer;
  const target = new RenderTarget(SIZE, SIZE);

  beforeAll(async () => {
    renderer = new WebGPURenderer({
      canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
      forceWebGL: true,
      reversedDepthBuffer: mode === 'reversed',
      logarithmicDepthBuffer: mode === 'logarithmic',
    });
    await renderer.init();
    if (!(mode === 'reversed' ? renderer.reversedDepthBuffer : renderer.logarithmicDepthBuffer)) throw new Error(`no ${mode} depth here`);
  });
  afterAll(async () => {
    target.dispose();
    await renderer.dispose();
  });

  /** Pixels of each color with the meshes drawn over ground that stands `bump` metres above the true height. */
  async function pixels(
    meshes: Mesh[],
    v: { up: number; back: number },
    { bump = 0, fov = 55 * Math.min(1, 500 / Math.hypot(v.up, v.back)) } = {},
  ): Promise<Map<number, number>> {
    const scene = new Scene();
    scene.background = new Color(0, 0, 0);
    const ground = new Mesh(new PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), new MeshBasicNodeMaterial({ color: 0x0000ff }));
    ground.position.y = bump;
    scene.add(ground, ...meshes);
    const camera = new PerspectiveCamera(fov, 1, 0.2, 60_000);
    camera.position.set(0, v.up, v.back);
    camera.lookAt(0, 0, 0);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint8Array;
    const count = new Map<number, number>();
    for (let i = 0; i < px.length; i += 4) {
      const c = ((px[i] > 127 ? 255 : 0) << 16) | ((px[i + 1] > 127 ? 255 : 0) << 8) | (px[i + 2] > 127 ? 255 : 0);
      count.set(c, (count.get(c) ?? 0) + 1);
    }
    return count;
  }

  const flat = (color: number, width: number, y: number, onGround = true) => {
    const mat = new MeshBasicNodeMaterial({ color });
    const m = new Mesh(new PlaneGeometry(900, width, 24, 8).rotateX(-Math.PI / 2), onGround ? lieOnGround(mat) : mat);
    m.position.y = y;
    return m;
  };
  const hedge = () => new Mesh(new BoxGeometry(900, 1.5, 1.2).translate(0, 0.75, 0), new MeshBasicNodeMaterial({ color: HEDGE }));

  it.each(VIEWS)('cover each other by height, $view', async (v) => {
    const shown = await pixels(
      STACK.map((s) => flat(s.color, s.width, ON_GROUND[s.name])),
      v,
    );
    // The share of each strip that the next one leaves free, as the widths have it (perspective shifts it a little).
    const all = STACK.reduce((n, s) => n + (shown.get(s.color) ?? 0), 0);
    expect(all).toBeGreaterThan(500);
    STACK.forEach((s, i) => {
      const free = (s.width - (STACK[i + 1]?.width ?? 0)) / STACK[0].width;
      const share = (shown.get(s.color) ?? 0) / all;
      expect(share, s.name).toBeGreaterThan(free * 0.6);
      expect(share, s.name).toBeLessThan(free * 1.5);
    });
  });

  it.each(VIEWS)('hide under two thirds of a pixel of a garden hedge, $view', async (v) => {
    // Four rows here are one on a screen of 1080 lines and 55 degrees; the hedge runs across the whole picture.
    const fov = (2 * 180 * Math.atan((Math.tan((55 * Math.PI) / 360) * SIZE) / (1080 * 4))) / Math.PI;
    const rows = async (meshes: Mesh[]) => ((await pixels(meshes, v, { fov })).get(HEDGE) ?? 0) / SIZE;
    const alone = await rows([hedge()]);
    expect(alone).toBeGreaterThan(1.5);
    const onPlot = await rows([hedge(), flat(0xff0000, 200, ON_GROUND.lane)]);
    expect(onPlot).toBeGreaterThan(0);
    expect((alone - onPlot) / 4).toBeLessThan(0.67);
  });

  it('clear the coarse triangles of far terrain', async () => {
    const far = { up: 400, back: 3000 };
    const road = async (onGround: boolean) =>
      (await pixels([flat(0x00ff00, 150, ON_GROUND.road, onGround)], far, { bump: 0.4 })).get(0x00ff00) ?? 0;
    expect(await road(false)).toBe(0);
    expect(await road(true)).toBeGreaterThan(500);
  });
});

it('town lanes, roads, craters, mown grass and the landing T all lie on the ground by this rule', () => {
  const towns = new TownLayer('1917-06-01', { ...QUALITY.low });
  const bombs = new BombEffects();
  const layers = {
    lanes: [towns, 'laneMat'],
    roads: [new RoadRibbons(), 'material'],
    craters: [bombs, 'craterMat'],
    grass: [new AerodromeLayer('1917-06-01'), 'grassMat'],
    landingT: [new AerodromeLayer('1917-06-01'), 'markMat'],
  } as const;
  for (const [name, [layer, key]] of Object.entries(layers)) {
    const mat = (layer as unknown as Record<string, Material>)[key];
    expect(mat.userData.liesOnGround, name).toBe(true);
    expect(mat.polygonOffset, name).toBe(false);
  }
  towns.dispose();
  bombs.dispose();
});
