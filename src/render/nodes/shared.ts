/**
 * TSL pieces shared by the clouds, particles and other camera-facing effects.
 *
 * - `h12`, `n2` and `fbm5` are the hash, value noise and fbm the WebGL shaders used (`h12`, `n2`, `fbm` in
 *   clouds.ts and effects/particles.ts), with the same arithmetic, so puff rims and decks keep their shapes.
 * - `billboardLocal` places a camera-facing quad corner. It returns a *local* position for `positionNode`, not a
 *   clip position for `vertexNode`: three derives the view position, the fog distance and, on a WebGL 2 fallback
 *   without EXT_clip_control, the logarithmic depth from `positionNode`, and a custom `vertexNode` would leave
 *   those at the quad's unmoved corners.
 */
import { Matrix3, Vector3, type IUniform } from 'three';
import {
  Fn,
  abs,
  cameraFar,
  cameraNear,
  clamp,
  depth,
  dot,
  float,
  floor,
  fract,
  max,
  mix,
  modelWorldMatrixInverse,
  positionView,
  pow,
  renderGroup,
  select,
  sqrt,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
  viewZToLogarithmicDepth,
} from 'three/tsl';
import type { Node, NodeBuilder, NodeMaterial } from 'three/webgpu';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;

/** Dave Hoskins' hash12, as the GLSL `h12`. */
export const h12 = Fn(([p]: [V2]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({ name: 'fxH12', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** Value noise with a smoothstep fade, as the GLSL `n2`. */
export const n2 = Fn(([p]: [V2]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3).sub(f.mul(2)));
  return mix(mix(h12(i), h12(i.add(vec2(1, 0))), u.x), mix(h12(i.add(vec2(0, 1))), h12(i.add(vec2(1, 1))), u.x), u.y);
}).setLayout({ name: 'fxN2', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** Five octaves of `n2` (the overcast deck's `fbm`): ×2.07 and +5.3 per octave, amplitudes halving from 0.5. */
export const fbm5 = Fn(([p0]: [V2]) => {
  // Unrolled: five octaves are short, and the GLSL loop had a constant count anyway.
  let p: V2 = p0;
  let s: F = float(0);
  let a = 0.5;
  for (let i = 0; i < 5; i++) {
    s = s.add(n2(p).mul(a));
    p = p.mul(2.07).add(5.3);
    a *= 0.5;
  }
  return s;
}).setLayout({ name: 'fxFbm5', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** The camera's right and up axes in world space (view-space x and y), once a drawing for every object. */
const axis = (column: number): V3 =>
  uniform(new Vector3())
    .setGroup(renderGroup)
    .onRenderUpdate(({ camera }, self) => {
      if (camera) self.value.setFromMatrixColumn(camera.matrixWorld, column);
    });
export const cameraRight = axis(0);
export const cameraUp = axis(1);

/**
 * Local position of a quad corner `offset` (view-space x, y, in metres) from `center` (world): the WebGL
 * shaders' `mv.xy += offset` written in world space, for `material.positionNode`.
 */
export function billboardLocal(center: V3, offset: V2): V3 {
  const world = center.add(cameraRight.mul(offset.x)).add(cameraUp.mul(offset.y));
  return modelWorldMatrixInverse.mul(vec4(world, 1)).xyz;
}

/** A node material that also carries a uniform record, so callers that set `material.uniforms.x.value` work unchanged. */
export type WithUniforms<M extends NodeMaterial> = M & { uniforms: Record<string, IUniform> };

export function withUniforms<M extends NodeMaterial>(mat: M, uniforms: object): WithUniforms<M> {
  return Object.assign(mat, { uniforms: uniforms as Record<string, IUniform> });
}

// ---------------------------------------------------------------------------------------------------------
// Display value → linear radiance, the inverse of three's ACES filmic tone map (exposure 1) and the sRGB
// encoding (sky.ts `linearToDisplay`). For things the WebGL game drew in display values without a tone map
// (tracers): the renderer now tone-maps everything, so they output the linear value that maps back to them.

/** ACES input and output matrices as three applies them (rows of the products), and their inverses. */
const ACES_IN = new Matrix3().set(0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777);
const ACES_OUT = new Matrix3().set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602);
const ACES_IN_INV = ACES_IN.clone().invert();
const ACES_OUT_INV = ACES_OUT.clone().invert();

/** Inverse of three's RRTAndODTFit, per channel: the positive root of the fit's quadratic. `y` < 1/0.983729. */
function fitInverse(y: number): number {
  const a = 1 - 0.983729 * y;
  const b = 0.0245786 - 0.432951 * y;
  const c = -(0.000090537 + 0.238081 * y);
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
}

/** Highest display value inverted: ACES never quite reaches 1, and its pre-image grows without bound. */
export const DISPLAY_MAX = 0.985;

const srgbDecode = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/** CPU twin of `displayToLinear` (tests). */
export function displayToLinearCpu(d: readonly [number, number, number]): [number, number, number] {
  const e = ACES_OUT_INV.elements; // column-major
  const lin = d.map((v) => srgbDecode(Math.min(DISPLAY_MAX, Math.max(0, v))));
  const post = [0, 1, 2].map((i) => Math.max(0, e[i] * lin[0] + e[i + 3] * lin[1] + e[i + 6] * lin[2]));
  const pre = post.map(fitInverse);
  const f = ACES_IN_INV.elements;
  return [0, 1, 2].map((i) => Math.max(0, (f[i] * pre[0] + f[i + 3] * pre[1] + f[i + 6] * pre[2]) * 0.6)) as [number, number, number];
}

/** `m · v`, written as three dot products so no matrix constructor's element order is involved. */
function mulMat3(m: Matrix3, v: V3): V3 {
  const e = m.elements;
  const row = (i: number) => vec3(e[i], e[i + 3], e[i + 6]);
  return vec3(dot(row(0), v), dot(row(1), v), dot(row(2), v));
}

/** Linear radiance that the renderer's tone map and sRGB encoding turn into the display colour `d` (0..1). */
export const displayToLinear = Fn(([d]: [V3]) => {
  const v = clamp(d, vec3(0), vec3(DISPLAY_MAX)).toVar();
  // sRGB decode.
  const lin = mix(v.div(12.92), pow(v.add(0.055).div(1.055), vec3(2.4)), step(vec3(0.04045), v));
  const y = max(mulMat3(ACES_OUT_INV, lin), vec3(0)).toVar();
  const a = vec3(1).sub(y.mul(0.983729));
  const b = vec3(0.0245786).sub(y.mul(0.432951)).toVar();
  const c = vec3(0.000090537).add(y.mul(0.238081)).negate();
  const pre = b
    .negate()
    .add(sqrt(b.mul(b).sub(a.mul(c).mul(4))))
    .div(a.mul(2));
  return max(mulMat3(ACES_IN_INV, pre).mul(0.6), vec3(0));
}).setLayout({ name: 'fxDisplayToLinear', type: 'vec3', inputs: [{ name: 'd', type: 'vec3' }] });
/** The renderer's tone map (ACES filmic, exposure 1) and sRGB encoding, as a node: `displayToLinear`'s inverse. */
export const linearToDisplayNode = Fn(([c]: [V3]) => {
  const x = mulMat3(ACES_IN, max(c, vec3(0)).div(0.6)).toVar();
  const fit = x
    .mul(x.add(0.0245786))
    .sub(0.000090537)
    .div(x.mul(x.mul(0.983729).add(0.432951)).add(0.238081));
  const v = clamp(mulMat3(ACES_OUT, fit), vec3(0), vec3(1)).toVar();
  return mix(
    v.mul(12.92),
    pow(v, vec3(1 / 2.4))
      .mul(1.055)
      .sub(0.055),
    step(vec3(0.0031308), v),
  );
}).setLayout({ name: 'fxLinearToDisplay', type: 'vec3', inputs: [{ name: 'c', type: 'vec3' }] });

/** Exponent that stands in for the tone map and sRGB encoding when matching a blend (see `seeThrough`). */
export const BLEND_GAMMA = 1 / 2.2;
const LUMA = [0.2126, 0.7152, 0.0722] as const;

/** CPU twin of `seeThrough` on luminances (tests). */
export function seeThroughCpu(alpha: number, fg: number, bg: number, g = BLEND_GAMMA): number {
  const d = fg - bg;
  if (Math.abs(d) < 1e-3 * Math.max(fg, bg, 1e-3)) return alpha;
  const target = Math.pow(alpha * Math.pow(fg, g) + (1 - alpha) * Math.pow(bg, g), 1 / g);
  return Math.min(1, Math.max(0, (target - bg) / d));
}

/**
 * Opacity of a soft see-through edge, corrected for blending in linear light.
 *
 * The WebGL shaders blended display values: `a·T(fg) + (1-a)·T(bg)`. The renderer now blends linear radiance and
 * tone-maps after, `T(a·fg + (1-a)·bg)`, which makes a bright edge over a darker background look thicker and a
 * dark edge (smoke, the spotting dot) over a brighter one look thinner. This returns the alpha that gives the old
 * result over `bg`, with a power law for T (exponent `g`) and luminance for colour. The real background is unknown
 * to the shader; callers pass the haze colour, which is what distant effects mostly sit against.
 */
export function seeThrough(alpha: F, fg: V3, bg: V3, g = BLEND_GAMMA): F {
  const luma = vec3(...LUMA);
  const lf = max(dot(fg, luma), 0).toVar();
  const lb = max(dot(bg, luma), 0).toVar();
  const target = pow(mix(pow(lb, g), pow(lf, g), alpha), 1 / g);
  const d = lf.sub(lb).toVar();
  const corrected = clamp(target.sub(lb).div(d), 0, 1);
  return select(abs(d).greaterThan(max(max(lf, lb), 1e-3).mul(1e-3)), corrected, alpha);
}

/**
 * Keep a decal (crater, bullet hole, road, river, mown grass) in front of the surface it lies on where the renderer
 * draws with logarithmic depth: the WebGL 2 fallback without EXT_clip_control (gpuRenderer.ts). The shader writes
 * the depth there, and polygon offset, which moves only the rasterized depth, does nothing, so the decal flickers
 * against the ground. This writes the logarithmic depth of a point `pull` of the way nearer the eye instead
 * (`pull` is relative: 0.002 is 2 m at 1 km, 2 cm at 10 m). Everywhere else three's own depth and the polygon offset
 * stay as they are: the material changes only when built for a logarithmic depth buffer.
 */
export function logDepthOffset<M extends NodeMaterial>(mat: M, pull: number): M {
  const own = mat.setupDepth;
  mat.setupDepth = function (this: M, builder: NodeBuilder) {
    const { renderer, camera } = builder;
    const perspective = (camera as { isOrthographicCamera?: boolean } | null)?.isOrthographicCamera !== true;
    if (renderer.logarithmicDepthBuffer && perspective && this.depthNode === null && !renderer.getMRT()?.has('depth')) {
      depth.assign(viewZToLogarithmicDepth(positionView.z.mul(1 - pull), cameraNear, cameraFar)).toStack();
      return;
    }
    own.call(this, builder);
  };
  return mat;
}
