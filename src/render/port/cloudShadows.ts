// PORT: cloud shadows on lit materials. Missing from cloudShadows.ts's addCloudShadows (onBeforeCompile,
// which WebGPURenderer ignores): sunlight dimmed by cloudShadow(world xz) (CLOUD_SHADOW_GLSL there),
// for trees, towns and aerodromes. The terrain takes its share in port/terrain.ts. Until then nothing
// but the terrain placeholder is shaded by cloud, and that one isn't either.
import type { IUniform, Material } from 'three';

export function cloudShadowMaterial<M extends Material>(base: M, _uniforms: Record<string, IUniform>): M {
  return base;
}
