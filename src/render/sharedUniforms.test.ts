/**
 * Uniforms that are the same for every object sit in renderGroup, as three's own camera, light and fog uniforms
 * do. In the default objectGroup, three uploads them only with an object's full refresh, which a plain material
 * (or a settled one, nodes/settled.ts) gets only when the object changes: a still house or the sea would keep the
 * haze and cloud shadows it was first drawn with.
 */
import { DirectionalLight } from 'three';
import { renderGroup } from 'three/tsl';
import type { Node, UniformNode } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CloudShadows } from './cloudShadows';
import { shadeSunlight } from './cloudShadowNodes';
import { hazeColor, hazeDensity, hazeGround, hazeLocalDensity, hazeScaleHeight, hazeShaftDepth, hazeSunDir, hazeSunGlow } from './haze';
import { cameraRight, cameraUp } from './nodes/shared';

const groupOf = (n: unknown) => (n as UniformNode<'float', unknown>).groupNode;

describe('uniforms shared by every object', () => {
  it('haze and the camera axes are in renderGroup', () => {
    for (const u of [hazeColor, hazeDensity, cameraRight, cameraUp]) expect(groupOf(u)).toBe(renderGroup);
  });

  it("the haze's height, sun glow, shafts and in-cloud white-out are in renderGroup", () => {
    for (const u of [hazeScaleHeight, hazeGround, hazeSunDir, hazeSunGlow, hazeShaftDepth, hazeLocalDensity])
      expect(groupOf(u)).toBe(renderGroup);
  });

  for (const gpu of [false, true])
    it(`the sun's cloud-shadowed colour is in renderGroup${gpu ? ', shadows drawn from the volumetric clouds' : ''}`, () => {
      const sun = new DirectionalLight(0xffffff, 2);
      const shadows = new CloudShadows();
      if (gpu) shadows.useGpu(8);
      shadeSunlight(sun, shadows.uniforms);
      const found: unknown[] = [];
      (sun as unknown as { colorNode: Node }).colorNode.traverse((n) => {
        if ((n as { isUniformNode?: boolean }).isUniformNode) found.push(n);
      });
      expect(found.length).toBeGreaterThan(0);
      for (const u of found) expect(groupOf(u)).toBe(renderGroup);
    });
});
