import { DirectionalLight } from 'three';
import { describe, expect, it } from 'vitest';
import { CloudShadows } from './cloudShadows';
import { shadeSunlight } from './cloudShadowNodes';

describe('shadeSunlight', () => {
  it("replaces only the sun's colour node, so other lights keep theirs", () => {
    const sun = new DirectionalLight(0xffffff, 2);
    const other = new DirectionalLight(0xffffff, 1);
    shadeSunlight(sun, new CloudShadows().uniforms);
    expect((sun as unknown as { colorNode?: unknown }).colorNode).toBeTruthy();
    expect((other as unknown as { colorNode?: unknown }).colorNode).toBeUndefined();
  });
});
