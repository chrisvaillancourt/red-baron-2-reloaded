// In headless Chrome, on three's WebGL 2 fallback: the terrain material is settled (nodes/settled.ts), so nothing it
// reads may change while sitting in three's default objectGroup, or a still chunk would keep the old value.
import {
  BufferAttribute,
  DataTexture,
  DirectionalLight,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  Vector4,
  type Material,
} from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, Fn, positionWorld, texture, uniform, vec4 } from 'three/tsl';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpuRenderer, releaseRenderer } from '../gpuRenderer';
import { createGroundUniforms, groundPattern } from './groundPattern';
import { createTerrainNodeMaterial, type TerrainNodeOptions } from './terrainNodeMaterial';

const made: (() => void)[] = [];
afterEach(() => made.splice(0).forEach((f) => f()));

interface UniformNodeLike {
  isUniformNode?: boolean;
  updateType?: string;
  nodeType?: string;
}
interface UniformLike {
  nodeUniform?: { node?: UniformNodeLike };
}
interface RenderObjectLike {
  material: Material;
  getBindings(): { name: string; bindings: { uniforms?: UniformLike[] }[] }[];
}

/** The uniforms that a small mesh of this material reads from objectGroup: three's own, and any of ours left there. */
async function objectUniforms(options: Partial<TerrainNodeOptions> | null): Promise<UniformNodeLike[]> {
  const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  const pixel = () => Object.assign(new DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true });
  const material = options
    ? createTerrainNodeMaterial({ mask: pixel(), maskRect: new Vector4(0, 0, 1, 1), grain: pixel(), ...options }).material
    : new MeshStandardNodeMaterial();
  const geometry = new PlaneGeometry(4, 4);
  const n = geometry.attributes.position.count;
  geometry.setAttribute('aLand', new BufferAttribute(new Float32Array(n * 4), 4));
  geometry.setAttribute('aFront', new BufferAttribute(new Float32Array(n * 2), 2));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const nodes = (renderer as unknown as { _nodes: { needsRefresh(ro: RenderObjectLike): number } })._nodes;
  let drawn: RenderObjectLike | undefined;
  const inner = nodes.needsRefresh;
  nodes.needsRefresh = function (this: unknown, ro: RenderObjectLike) {
    if (ro.material === material) drawn = ro;
    return inner.call(this, ro);
  };
  // Lit, as the game is: without a light three builds no normal, and the ripples (and their clock) go unread.
  renderer.render(new Scene().add(new Mesh(geometry, material), new DirectionalLight()), camera);
  const found: UniformNodeLike[] = [];
  for (const group of drawn!.getBindings())
    for (const b of group.bindings)
      for (const { nodeUniform } of (b as { name?: string }).name === 'object' ? (b.uniforms ?? []) : []) {
        const node = nodeUniform?.node;
        // The rest say themselves when they update, as three's do.
        if (node?.isUniformNode && node.updateType === 'none') found.push(node);
      }
  return found;
}

/**
 * Those a plain material of three's doesn't read, by identity: three's object uniforms are the same nodes in every
 * material, so one of ours is never taken for one of theirs of the same type.
 */
async function ofOurs(options: Partial<TerrainNodeOptions>): Promise<string[]> {
  const theirs = new Set(await objectUniforms(null));
  return (await objectUniforms(options)).filter((n) => !theirs.has(n)).map((n) => n.nodeType ?? '?');
}

/** The shader that draws a small mesh of this material. */
const pixel = () => Object.assign(new DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true });

async function fragmentShader(options: Partial<TerrainNodeOptions>): Promise<string> {
  const { material } = createTerrainNodeMaterial({ mask: pixel(), maskRect: new Vector4(0, 0, 1, 1), grain: pixel(), ...options });
  return fragmentShaderOf(material);
}

/** The ground pattern as the painted ground paints it (paintedGround.ts), Low's (`rich` false) or Medium and up's. */
async function paintShader(rich: boolean): Promise<string> {
  const u = createGroundUniforms(1, rich);
  const mask = texture(pixel());
  const material = new MeshBasicNodeMaterial();
  material.colorNode = Fn(() => {
    const p = positionWorld.xz;
    const g = groundPattern(u, {
      p,
      land: attribute('aLand', 'vec4'),
      front: attribute('aFront', 'vec2'),
      px: uniform(0.25),
      mask: mask.sample(p),
      normal: attribute('normal', 'vec3'),
    });
    return vec4(g.color, g.water);
  })();
  return fragmentShaderOf(material);
}

async function fragmentShaderOf(material: Material): Promise<string> {
  const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
  const renderer = await createGpuRenderer(canvas, { antialias: false, backend: 'webgl' });
  made.push(() => releaseRenderer(renderer));
  const geometry = new PlaneGeometry(4, 4);
  const n = geometry.attributes.position.count;
  geometry.setAttribute('aLand', new BufferAttribute(new Float32Array(n * 4), 4));
  geometry.setAttribute('aFront', new BufferAttribute(new Float32Array(n * 2), 2));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 1;
  const mesh = new Mesh(geometry, material);
  const { fragmentShader } = await renderer.debug.getShaderAsync(new Scene().add(mesh, new DirectionalLight()), camera, mesh);
  return fragmentShader!;
}

describe('the painted ground', () => {
  // A phone pays for all the code of a shader, run or not: with the pattern in it, the ground took an iPhone 28 ms
  // a frame instead of 2.
  it('is drawn without the pattern in its shader, plain or rich', async () => {
    for (const rich of [false, true]) {
      const painted = await fragmentShader({ ground: 'painted', rich, painted: { size: 64, levels: 3 } });
      const computed = await fragmentShader({ ground: 'computed', rich });
      for (const part of ['fturn', 'tvoronoi', 'tfbm']) {
        expect(computed, `rich ${rich}`).toContain(part); // functions of the pattern
        expect(painted, `rich ${rich}`).not.toContain(part);
      }
    }
  });

  // Low keeps the plainer pattern and its cost: the rich code (groundPattern.ts `fieldsRich`, `seasonGround`) is left
  // out when the shader is built. Its constants mark it: the chalk streak's mean and the snow's color.
  it('is painted on Low without the rich code', async () => {
    const low = await paintShader(false);
    const rich = await paintShader(true);
    for (const mark of ['0.29554', '0.62, 0.655']) {
      expect(rich).toContain(mark);
      expect(low).not.toContain(mark);
    }
    expect(low.length).toBeLessThan(rich.length * 0.8);
  });
});

describe('the terrain material, settled', () => {
  it('reads nothing of ours from objectGroup when it computes the ground', async () => {
    expect(await ofOurs({ ground: 'computed' })).toEqual([]);
  });

  it('reads nothing of ours from objectGroup when it reads the painted ground', async () => {
    expect(await ofOurs({ ground: 'painted', painted: { size: 64, levels: 3 } })).toEqual([]);
  });
});

describe('the terrain material with the rich ground (Medium and up), settled', () => {
  it('reads nothing of ours from objectGroup, computed or painted', async () => {
    expect(await ofOurs({ ground: 'computed', rich: true })).toEqual([]);
    expect(await ofOurs({ ground: 'painted', rich: true, painted: { size: 64, levels: 3 } })).toEqual([]);
  });
});
