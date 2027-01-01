import { float, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { afterEach, describe, expect, it } from 'vitest';
import { hazeColorToward } from './haze';
import { cloudVeil } from './volumetric/cloudAccumulation';
import { volumetricShaders } from './volumetricShaders';

/** Textures a node graph samples. */
function textures(n: Node): number {
  let k = 0;
  n.traverse((c: Node & { isTextureNode?: boolean }) => {
    if (c.isTextureNode) k++;
  });
  return k;
}

describe('shaders built without the volumetric clouds', () => {
  afterEach(() => {
    volumetricShaders.on = false;
  });

  it('read nothing of them: no veil over effects, no shafts in the haze', () => {
    volumetricShaders.on = false;
    expect(textures(cloudVeil(float(500)))).toBe(0);
    expect(textures(hazeColorToward(vec3(0, 0, -1)))).toBe(0);
  });

  it('with them, read the veil and the shafts', () => {
    volumetricShaders.on = true;
    expect(textures(cloudVeil(float(500)))).toBeGreaterThan(0);
    expect(textures(hazeColorToward(vec3(0, 0, -1)))).toBeGreaterThan(0);
  });
});
