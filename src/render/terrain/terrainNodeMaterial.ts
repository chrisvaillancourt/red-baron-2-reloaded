/**
 * Terrain material for three's WebGPURenderer (visuals plan step 2): a MeshStandardNodeMaterial that lights the
 * ground pattern (groundPattern.ts) as createTerrainMaterial does in terrainMaterial.ts: its colour, roughness 0.96
 * turning glossy where wet, a derivative bump normal from the pattern's relief, and wind ripples on water.
 *
 * Cloud shadows are not here: they dim the sun's own light for every material (cloudShadowNodes.ts).
 *
 * `ground: 'painted'` reads the pattern from textures painted once around the camera (paintedGround.ts, visuals plan
 * step 3); the caller then runs `painted.update` before each frame. `ground: 'textures'` swaps the pattern for the
 * five-read stand-in of the performance study.
 */
import { MathUtils, Vector4, type Camera, type Vector3, type PerspectiveCamera, type Texture } from 'three';
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  distance,
  dot,
  float,
  fwidth,
  log2,
  length,
  max,
  mix,
  normalView,
  normalize,
  positionView,
  positionWorld,
  property,
  renderGroup,
  sign,
  sin,
  texture,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { createGroundUniforms, groundGrain, groundPattern, type GroundUniforms } from './groundPattern';
import { settle } from '../nodes/settled';
import { createPaintedGround, type PaintedGround, type PaintedGroundOptions } from './paintedGround';
import type { TerrainPalette } from './terrainMaterial';
import type { GroundState } from '../groundState';

export interface TerrainNodeOptions {
  mask: Texture;
  /** x0, z0, 1/width, 1/depth of the mask. */
  maskRect: Vector4;
  /** detailTexture.ts */
  grain: Texture;
  ground?: 'computed' | 'painted' | 'textures';
  /** The painted levels (ground: 'painted'): texels a side and how many. */
  painted?: Omit<PaintedGroundOptions, 'uniforms' | 'mask' | 'maskRect'>;
  /** Draw which level each pixel reads instead of the ground (ground: 'painted'): see paintedGround.ts. */
  debugLevels?: boolean;
  /** 0 = low quality (no micro-detail). */
  detail?: number;
  /** Crops drawn each its own way, snow, frost and wet ground (Medium and up; visuals plan step 6). */
  rich?: boolean;
}

export interface TerrainNodeMaterial {
  material: MeshStandardNodeMaterial;
  uniforms: GroundUniforms;
  /** The painted ground, with ground: 'painted'. */
  painted: PaintedGround | null;
  setPalette(p: TerrainPalette): void;
  /** The day's ground (groundState.ts) and the direction toward the sun; repaints the painted levels on a change. */
  setGround(state: GroundState, sun: Vector3): void;
  /** A new feature mask (a new date): the texture and its rect. */
  setMask(mask: Texture, rect: Vector4): void;
  /** Per frame: mission time (ripples) and the camera, for the pixel-angle floor of the footprint. */
  update(time: number, camera: Camera, heightPx: number): void;
}

type V3 = Node<'vec3'>;

export function createTerrainNodeMaterial(o: TerrainNodeOptions): TerrainNodeMaterial {
  const u = createGroundUniforms(o.detail ?? 1, o.rich ?? false);
  // renderGroup: the material is settled (nodes/settled.ts), so a uniform that changes must be shared.
  const time = uniform(0).setGroup(renderGroup);
  const pxAngle = uniform(0.0019).setGroup(renderGroup);
  const maskRect = uniform(o.maskRect).setGroup(renderGroup);
  const mask = texture(o.mask);
  const grain = texture(o.grain);
  const tBump = property('float', 'tBump');
  const tWater = property('float', 'tWater');
  // The painted relief's world slope near the camera and its weight (rich only, H-32); the rest of the relief is lit
  // from screen derivatives of tBump as before.
  const tGrad = property('vec2', 'tGrad');
  const tGradK = property('float', 'tGradK');
  // The painted relief alone, whose screen derivative gives way to its world slope by tGradK.
  const tRelief = property('float', 'tRelief');
  const worldGrad = (o.rich ?? false) && o.ground === 'painted';

  const p = positionWorld.xz;
  const painted =
    o.ground === 'painted'
      ? createPaintedGround({ uniforms: u, mask: o.mask, maskRect: o.maskRect, ...(o.painted ?? { size: 2048, levels: 8 }) })
      : null;
  const debugOut = property('vec3', 'tDebug');
  const land = attribute('aLand', 'vec4');
  const front = attribute('aFront', 'vec2');

  const computed = Fn(() => {
    // Pixel footprint in metres (for detail fade / anti-aliasing). Floored by distance x pixel angle: on vertical
    // chunk skirts, p barely changes across a pixel, which would otherwise draw full-detail trenches in LOD seams.
    const px = max(length(fwidth(p)), distance(positionWorld, cameraPosition).mul(pxAngle)).add(1e-3);
    const m = mask.sample(p.sub(maskRect.xy).mul(maskRect.zw));
    const d1 = grain.sample(p.div(2.6));
    const d2 = grain.sample(p.div(21).add(0.31));
    // With painted levels, the pattern computed here is read past the coarsest (a footprint of tens of metres) or before
    // any is painted: without the crop textures, which are their mean there, the shader every ground pixel runs is smaller.
    const coarse = painted !== null && (o.rich ?? false);
    const pattern = () => groundPattern(u, { p, land, front, px, mask: m, normal: attribute('normal', 'vec3'), coarse });
    let base = painted ? null : pattern();
    if (painted) {
      const r = painted.read(p, px, pattern, worldGrad ? 0.4 : undefined);
      base = r;
      if (worldGrad) {
        tGrad.assign(r.grad);
        tGradK.assign(r.gradK);
        tRelief.assign(r.bump);
      }
      // Red: held coarser than the footprint by the levels' reach; green: coarser than wanted because the finer
      // level isn't painted yet; blue: the computed pattern.
      debugOut.assign(
        vec3(
          r.wanted
            .sub(max(log2(px.div(painted.texel)).sub(painted.sharpen), 0))
            .greaterThan(0.01)
            .select(float(1), float(0)),
          r.level.sub(r.wanted).greaterThan(0.01).select(float(1), float(0)),
          r.level.greaterThan(painted.levels - 1).select(float(1), float(0)),
        ),
      );
    }
    const g = groundGrain(u, base!, d1, d2);
    tBump.assign(g.bump);
    tWater.assign(g.water);
    return g.color;
  });

  // The stand-in: two mask reads and three of the grain texture, same lighting.
  const stand = Fn(() => {
    const muv = p.sub(maskRect.xy).mul(maskRect.zw);
    const a = mask.sample(muv);
    const a2 = mask.sample(muv.mul(3.7));
    const d1 = grain.sample(p.div(2.6));
    const d2 = grain.sample(p.div(21));
    const d3 = grain.sample(p.div(170));
    tBump.assign(d1.x.sub(0.5).mul(0.035).add(d2.y.sub(0.5).mul(0.14)));
    tWater.assign(a.x);
    return mix(u.colors.pasture.node, u.fieldsNode.element(2), d3.y)
      .mul(d1.x.mul(0.3).add(0.7).add(d2.y.mul(0.3)))
      .add(a.xyz.mul(0.05))
      .add(a2.xyz.mul(0.02));
  });

  const material = new MeshStandardNodeMaterial({ roughness: 0.96, metalness: 0 });
  material.name = 'terrain-nodes';
  settle(material); // chunks don't move; three still refreshes one fully when its geometry or a texture changes
  material.colorNode = vec4((o.ground === 'textures' ? stand : computed)(), 1);
  if (painted && o.debugLevels) {
    material.colorNode = vec4(0, 0, 0, 1);
    material.emissiveNode = Fn(() => {
      computed();
      // Dim enough that the tone map keeps the hues apart.
      return debugOut.mul(0.8);
    })();
    material.fog = false;
  }
  material.roughnessNode = mix(float(0.96), float(0.07), tWater);
  material.normalNode = Fn(() => {
    const normal = normalView.toVar();
    // Bump from crater/trench pseudo-height (derivative-based), as the GLSL: not normalised per axis.
    const dpx = positionView.dFdx();
    const dpy = positionView.dFdy();
    // With the world slope, the relief's own derivative gives way by its weight: weighting the derivative, not the
    // height, so that a change of weight across a pixel lights nothing.
    const hx = worldGrad ? tBump.dFdx().sub(tRelief.dFdx().mul(tGradK)) : tBump.dFdx();
    const hy = worldGrad ? tBump.dFdy().sub(tRelief.dFdy().mul(tGradK)) : tBump.dFdy();
    const r1 = cross(dpy, normal);
    const r2 = cross(normal, dpx);
    const det = dot(dpx, r1);
    const grad = sign(det).mul(r1.mul(hx).add(r2.mul(hy)));
    let bumped = normal.mul(abs(det)).sub(grad);
    if (worldGrad) {
      // A height field's normal leans against its slope: (-dh/dx, 1, -dh/dz) in world space, here as a view offset.
      const wv = cameraViewMatrix.mul(vec4(tGrad.x.negate(), 0, tGrad.y.negate(), 0)).xyz;
      bumped = bumped.add(wv.mul(tGradK).mul(abs(det)));
    }
    const bn = normalize(bumped);
    const near = clamp(float(1).sub(length(fwidth(p)).div(3)), 0, 1).toVar();
    normal.assign(normalize(mix(normal, bn, near)));
    // Gentle wind ripples on water (outside a branch: WGSL allows derivatives only in uniform control flow, and
    // a weight of zero leaves the normal as it was).
    const t = time;
    const wn = vec3(
      sin(p.x.mul(0.21).add(t.mul(1.3)))
        .mul(0.5)
        .add(sin(p.x.mul(0.53).sub(p.y.mul(0.31)).add(t.mul(2.1))).mul(0.3)),
      0,
      cos(p.y.mul(0.19).sub(t.mul(1.1)))
        .mul(0.5)
        .add(sin(p.y.mul(0.47).add(p.x.mul(0.27)).add(t.mul(1.7))).mul(0.3)),
    );
    const wv = normalize(cameraViewMatrix.mul(vec4(wn.mul(0.06), 0)).xyz.add(normal));
    const k = tWater.mul(near).mul(tWater.greaterThan(0.01).select(float(1), float(0)));
    normal.assign(normalize(mix(normal, wv, k)));
    return normal;
  })() as unknown as V3;

  let palette: TerrainPalette | null = null;
  return {
    material,
    uniforms: u,
    painted,
    setPalette: (pal) => {
      if (pal === palette) return;
      palette = pal;
      u.setPalette(pal);
      // Repainted while the old picture is read (setEnvironment sets the palette again for every mission).
      painted?.invalidateAll();
    },
    setGround: (g, sun) => {
      const s = u.state;
      const next = [g.snow, g.thaw, g.frost, g.wet, g.sodden];
      const sunMoved = s.sun.value.distanceToSquared(sun) > 1e-6;
      const changed = next.some((v, i) => Math.abs(v - [s.snow, s.thaw, s.frost, s.wet, s.sodden][i].value) > 1e-4);
      if (!changed && !(sunMoved && g.snow > 0)) return;
      [s.snow.value, s.thaw.value, s.frost.value, s.wet.value, s.sodden.value] = next;
      s.sun.value.copy(sun);
      if (u.rich) painted?.invalidateAll();
    },
    setMask: (m, rect) => {
      mask.value = m;
      maskRect.value.copy(rect);
      painted?.setMask(m, rect);
    },
    update: (t, camera, heightPx) => {
      time.value = t;
      const cam = camera as PerspectiveCamera;
      if (cam.isPerspectiveCamera) pxAngle.value = (2 * Math.tan(MathUtils.degToRad(cam.fov) / 2)) / Math.max(1, heightPx);
    },
  };
}
