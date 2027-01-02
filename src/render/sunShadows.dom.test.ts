// In headless Chrome, on three's WebGL 2 fallback: terrain and trees are settled (nodes/settled.ts), so the sun's shadow
// node, which every lit material reads, may not leave a changing uniform in three's default objectGroup.
import { BoxGeometry, DirectionalLight, Mesh, OrthographicCamera, PlaneGeometry, RenderTarget, Scene, Vector3, type Material } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpuRenderer, releaseRenderer } from './gpuRenderer';
import { StillGroup } from './stillGroup';
import { SunShadows } from './sunShadows';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

interface UniformLike {
  nodeUniform?: { node?: { isUniformNode?: boolean; updateType?: string; nodeType?: string } };
}
interface RenderObjectLike {
  material: Material;
  getBindings(): { name: string; bindings: { uniforms?: UniformLike[] }[] }[];
}

/** The unchanging-looking uniforms a lit, shadowed mesh reads from objectGroup, with or without the sun's maps. */
async function objectUniforms(withShadows: boolean, stillInFarOnly = false): Promise<string[]> {
  const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  renderer.shadowMap.enabled = true;
  const sun = new DirectionalLight();
  sun.castShadow = true;
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -220;
  sc.right = sc.top = 220;
  sun.shadow.mapSize.set(64, 64);
  let shadows: SunShadows | null = null;
  if (withShadows) {
    shadows = new SunShadows(sun, { size: 64, reach: 400 }, { stillInFarOnly });
    shadows.setSun(new Vector3(0.3, 0.8, 0.2).normalize());
    shadows.update(new Vector3(0, 50, 0), 0);
    made.push(() => shadows!.dispose());
  }
  const material = new MeshStandardNodeMaterial();
  const mesh = new Mesh(new PlaneGeometry(4, 4), material);
  mesh.receiveShadow = true;
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const nodes = (renderer as unknown as { _nodes: { needsRefresh(ro: RenderObjectLike): number } })._nodes;
  let drawn: RenderObjectLike | undefined;
  const inner = nodes.needsRefresh;
  nodes.needsRefresh = function (this: unknown, ro: RenderObjectLike) {
    if (ro.material === material) drawn = ro;
    return inner.call(this, ro);
  };
  renderer.render(new Scene().add(mesh, sun, sun.target), camera);
  const found: string[] = [];
  for (const group of drawn!.getBindings())
    for (const b of group.bindings)
      for (const { nodeUniform } of (b as { name?: string }).name === 'object' ? (b.uniforms ?? []) : []) {
        const node = nodeUniform?.node;
        if (node?.isUniformNode && node.updateType === 'none') found.push(node.nodeType ?? '?');
      }
  return found.sort();
}

describe('the sun shadow node', () => {
  it('reads nothing of its own from objectGroup', async () => {
    expect(await objectUniforms(true)).toEqual(await objectUniforms(false));
    expect(await objectUniforms(true, true)).toEqual(await objectUniforms(false));
  });
});

const W = 220;
const H = 40;

/**
 * Three boxes 10 m above flat ground under a sun 45 degrees up from +x, each casting a 20 m shadow toward -x: woods (an
 * `'all'` layer, no `castShadow`), a house (`'flagged'`, `castShadow`) and an aircraft (`castShadow`, not still). Seen
 * from straight above, a metre a pixel; `shadowed()` says which of the three shadows the ground shows.
 */
async function threeCasters(far: boolean, stillInFarOnly: boolean) {
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  renderer.shadowMap.enabled = true;
  const sun = new DirectionalLight(0xffffff, 10);
  sun.castShadow = true;
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -220;
  sc.right = sc.top = 220;
  sc.near = 10;
  sc.far = 4000;
  sun.shadow.mapSize.set(256, 256);
  sun.shadow.bias = -0.5 / (sc.far - sc.near);
  sun.shadow.normalBias = 0.6;
  const shadows = new SunShadows(sun, far ? { size: 512, reach: 400 } : null, { stillInFarOnly });
  made.push(() => shadows.dispose());
  shadows.setSun(new Vector3(1, 1, 0).normalize());
  const scene = new Scene().add(sun, sun.target);
  const ground = new Mesh(new PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new MeshStandardNodeMaterial({ roughness: 1 }));
  ground.receiveShadow = true;
  scene.add(ground);
  const box = (x: number) => {
    const m = new Mesh(new BoxGeometry(10, 10, 10), new MeshStandardNodeMaterial());
    m.position.set(x, 15, 0);
    return m;
  };
  const woods = new StillGroup('woods');
  const wood = box(-70);
  woods.add(wood);
  const town = new StillGroup('town');
  const house = box(10);
  house.castShadow = true;
  town.add(house);
  const aircraft = box(90);
  aircraft.castShadow = true;
  scene.add(woods, town, aircraft);
  shadows.addStill(woods, 'all');
  shadows.addStill(town, 'flagged');
  const camera = new OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, 1, 200);
  camera.position.set(0, 100, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  const target = new RenderTarget(W, H);
  made.push(() => target.dispose());
  /** Draw a frame and read the ground 15 m on the shadow side of each box, and a sunlit patch. */
  const shadowed = async () => {
    shadows.update(new Vector3(0, 50, 0), 0);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const px = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H)) as Uint8Array;
    const dark = (x: number) => px[((H / 2) * W + x + W / 2) * 4] < 64;
    expect(dark(-100), 'sunlit ground').toBe(false);
    return { woods: dark(-85), house: dark(-5), aircraft: dark(75) };
  };
  return { shadows, wood, house, aircraft, shadowed };
}

describe('still scenery in the far map only (a phone)', () => {
  it('leaves the still scenery out of the near map and takes its shadows from the far map there', async () => {
    const s = await threeCasters(true, true);
    s.wood.visible = s.house.visible = false;
    await s.shadowed(); // the far map is drawn without them
    s.wood.visible = s.house.visible = true;
    expect(await s.shadowed()).toEqual({ woods: false, house: false, aircraft: true });
    s.shadows.invalidate();
    expect(await s.shadowed()).toEqual({ woods: true, house: true, aircraft: true });
    // Hidden, they stay in the far map until it is drawn again; the aircraft is in the near one, drawn each frame.
    s.wood.visible = s.house.visible = s.aircraft.visible = false;
    expect(await s.shadowed()).toEqual({ woods: true, house: true, aircraft: false });
  });

  it('without a far map: woods and hedgerows cast nothing, flagged casters and aircraft cast near', async () => {
    const s = await threeCasters(false, true);
    expect(await s.shadowed()).toEqual({ woods: false, house: true, aircraft: true });
  });

  it('on a computer keeps every caster in the near map', async () => {
    const s = await threeCasters(true, false);
    s.wood.visible = s.house.visible = false;
    await s.shadowed();
    s.wood.visible = s.house.visible = true;
    expect(await s.shadowed()).toEqual({ woods: true, house: true, aircraft: true });
    s.wood.visible = s.house.visible = false;
    expect(await s.shadowed()).toEqual({ woods: false, house: false, aircraft: true });
    const n = await threeCasters(false, false);
    expect(await n.shadowed()).toEqual({ woods: true, house: true, aircraft: true });
  });
});
