// In headless Chrome, on three's WebGL 2 fallback: terrain and trees are settled (nodes/settled.ts), so the sun's shadow
// node, which every lit material reads, may not leave a changing uniform in three's default objectGroup.
import { DirectionalLight, Mesh, OrthographicCamera, PlaneGeometry, Scene, Vector3, type Material } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpuRenderer, releaseRenderer } from './gpuRenderer';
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
async function objectUniforms(withShadows: boolean): Promise<string[]> {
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
    shadows = new SunShadows(sun, { size: 64, reach: 400 });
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
  });
});
