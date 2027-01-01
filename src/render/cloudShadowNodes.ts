/**
 * Cumulus shadows for three's node materials: CLOUD_SHADOW_GLSL in cloudShadows.ts, ported to TSL.
 *
 * It reads the same CloudShadows texture and uniform values (the Vector4 and Vector2 are shared by reference, the
 * strength is read each frame), so the CPU side is unchanged.
 *
 * Only the sun's direct light is dimmed: `shadeSunlight` replaces the light's colour node with its colour times
 * (1 - cloudShadow(world x, z of the shaded point)). Every lit node material then darkens only that light,
 * including aircraft (H-33); firelight added as other lights later is untouched, and so is ambient light.
 */
import type { DirectionalLight, IUniform, Texture, Vector2, Vector4 } from 'three';
import type { Node } from 'three/webgpu';
import { Fn, If, dot, float, floor, fract, mix, positionWorld, renderGroup, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl';
import { Vector3 } from 'three';

type F = Node<'float'>;
type V2 = Node<'vec2'>;

const csHash = Fn(([p]: [V2]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({ name: 'csHash', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

const csNoise = Fn(([p]: [V2]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3).sub(f.mul(2)));
  return mix(mix(csHash(i), csHash(i.add(vec2(1, 0))), u.x), mix(csHash(i.add(vec2(0, 1))), csHash(i.add(vec2(1, 1))), u.x), u.y);
}).setLayout({ name: 'csNoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** `cloudShadow(worldXZ)`: 0 = sunlit, 1 = fully shaded. */
export function cloudShadowNode(uniforms: Record<string, IUniform>): (worldXZ: V2) => F {
  const map = uniforms.uCloudShadow.value as Texture;
  // In renderGroup, like three's own light uniforms: the same for every object, and uploaded once a drawing. In the
  // default objectGroup an object three doesn't refresh (a plain material that hasn't moved) keeps old values.
  const rect = uniform(uniforms.uCloudShadowRect.value as Vector4).setGroup(renderGroup);
  const drift = uniform(uniforms.uCloudDrift.value as Vector2).setGroup(renderGroup);
  const strength = uniform(0)
    .setGroup(renderGroup)
    .onRenderUpdate(() => uniforms.uCloudShadowK.value as number);
  // Drawn from the volumetric clouds (cloudShadows.ts useGpu): already the clouds' shape, read as it is.
  if (uniforms.uCloudShadowRaw?.value) {
    const raw = Fn(([worldXZ]: [V2]) => {
      const out = float(0).toVar();
      If(strength.greaterThan(0), () => {
        const uv = worldXZ.sub(drift).sub(rect.xy).mul(rect.zw).toVar();
        const edge = smoothstep(0, 0.06, uv.x)
          .mul(smoothstep(0, 0.06, uv.y))
          .mul(float(1).sub(smoothstep(0.94, 1, uv.x)))
          .mul(float(1).sub(smoothstep(0.94, 1, uv.y)));
        out.assign(texture(map, uv).level(float(0)).x.mul(edge).mul(strength));
      });
      return out;
    }).setLayout({ name: 'cloudShadowRaw', type: 'float', inputs: [{ name: 'worldXZ', type: 'vec2' }] });
    return (xz) => raw(xz);
  }
  const fn = Fn(([worldXZ]: [V2]) => {
    const out = float(0).toVar();
    If(strength.greaterThan(0), () => {
      // Warp in the drifting frame so the ragged outline travels with its cloud.
      const f = worldXZ.sub(drift).toVar();
      const warp = vec2(csNoise(f.div(700)), csNoise(f.div(700).add(7.3)))
        .sub(0.5)
        .toVar();
      warp.addAssign(
        vec2(csNoise(f.div(230).add(3.1)), csNoise(f.div(230).add(11.7)))
          .sub(0.5)
          .mul(0.4),
      );
      const uv = f.add(warp.mul(520)).sub(rect.xy).mul(rect.zw).toVar();
      const edge = smoothstep(0, 0.06, uv.x)
        .mul(smoothstep(0, 0.06, uv.y))
        .mul(float(1).sub(smoothstep(0.94, 1, uv.x)))
        .mul(float(1).sub(smoothstep(0.94, 1, uv.y)));
      // Level 0: the texture has no mipmaps, and an explicit level keeps the read legal in a branch on WebGPU.
      const c = texture(map, uv).level(float(0)).x.mul(edge).toVar();
      If(c.greaterThan(0), () => {
        // Ragged rim: threshold the soft splat against fine noise.
        const rag = csNoise(f.div(420))
          .mul(0.6)
          .add(csNoise(f.div(130).add(5.1)).mul(0.4));
        out.assign(
          smoothstep(0.08, 0.6, c.add(rag.sub(0.5).mul(0.45)))
            .mul(c)
            .mul(strength),
        );
      });
    });
    return out;
  }).setLayout({ name: 'cloudShadow', type: 'float', inputs: [{ name: 'worldXZ', type: 'vec2' }] });
  return (xz) => fn(xz);
}

/**
 * Make cloud shadows dim only this light's direct light. The light's colour and intensity are read every frame, so
 * it can be changed as before.
 */
export function shadeSunlight(sun: DirectionalLight, uniforms: Record<string, IUniform>): void {
  const shadow = cloudShadowNode(uniforms);
  const lit = new Vector3();
  const colour = uniform(lit)
    .setGroup(renderGroup)
    .onRenderUpdate(() => lit.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity));
  (sun as DirectionalLight & { colorNode: Node }).colorNode = colour.mul(float(1).sub(shadow(positionWorld.xz)));
}
