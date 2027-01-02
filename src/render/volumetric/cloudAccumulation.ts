/**
 * The accumulation and the composite: how a jittered, reduced-resolution march becomes a steady, sharp cloud in
 * the scene (docs/world.md, "Clouds").
 *
 * 1. **Resolve** (reduced resolution): this frame's march blended with last frame's result, read where that
 *    cloud was on screen last frame (reprojected by its mean distance and the wind's drift). Last frame's value is
 *    first clamped to the range of this frame's 3×3 neighbours, so a cloud that moved or appeared can't leave a
 *    ghost; a camera cut or weather change starts afresh.
 * 2. **Slices** (full resolution, in the scene pass): the cloud is drawn as three see-through sheets, each a
 *    third of its opacity, from where the ray first met cloud back over its opacity-weighted mean distance, none
 *    past where the cloud ends (`cloudRange`). Each sheet is depth-tested against the opaque scene, so an aircraft, a wire or a strut in front
 *    of the cloud is left clean at full resolution, one in it is covered by the part in front, and one behind is
 *    covered fully. The resolved distances are kept multiplied by the opacity, so the linear filter between a cloud's
 *    edge and clear sky keeps the cloud's distance instead of pushing the sheets far behind it.
 * 3. **Veil**: see-through effects (smoke, fire, tracers) are drawn after the slices and dim themselves by
 *    `cloudVeil(distance)`, the cloud's transmittance up to their own distance, so smoke in front of a cloud is drawn
 *    over it and smoke behind fades by the cloud between.
 */
import {
  DataTexture,
  DataUtils,
  HalfFloatType,
  RGBAFormat,
  LinearFilter,
  Matrix4,
  Mesh,
  PlaneGeometry,
  RenderTarget,
  Vector2,
  Vector3,
  type Camera,
} from 'three';
import {
  Fn,
  If,
  cameraFar,
  cameraNear,
  float,
  max,
  min,
  mix,
  outputStruct,
  positionGeometry,
  pow,
  screenUV,
  struct,
  texture,
  uniform,
  vec2,
  vec4,
  viewZToLogarithmicDepth,
  viewZToPerspectiveDepth,
  viewZToReversedPerspectiveDepth,
} from 'three/tsl';
import { MeshBasicNodeMaterial, NodeMaterial, QuadMesh, type Node, type WebGPURenderer } from 'three/webgpu';
import { airTransmittanceAlong, clearHazeShafts, hazeShafts } from '../haze';
import { byClouds } from '../volumetricShaders';
import { viewRay } from './cloudMarch';

type F = Node<'float'>;

const SLICES = 3;
/** Nothing of the cloud is drawn nearer than this (m): the camera's own aircraft, cockpit and chase view. */
export const NEAR_CLEAR_M = 24;
/** Share of last frame's result kept each frame. */
const HISTORY = 0.9;

const makeTarget = (w: number, h: number) => {
  const t = new RenderTarget(w, h, { depthBuffer: false, type: HalfFloatType, count: 2, minFilter: LinearFilter, magFilter: LinearFilter });
  t.textures[0].name = 'output';
  t.textures[1].name = 'moments';
  return t;
};

/** A 1×1 placeholder: no cloud, at infinity (the veil reads it where there are no volumetric clouds). */
function emptyTexture(v: [number, number, number, number]): DataTexture {
  const t = new DataTexture(new Uint16Array(v.map((x) => DataUtils.toHalfFloat(Math.min(x, 6e4)))), 1, 1, RGBAFormat, HalfFloatType);
  t.needsUpdate = true;
  return t;
}

/** The placeholders, made once and shared by every world, so that no world leaves its own behind when it goes. */
const NO_CLOUD = emptyTexture([0, 0, 0, 0]);
const NO_MOMENTS = emptyTexture([1e6, 0, 0, 1]);

/** The resolved cloud, as the veil reads it (module-level, like haze.ts's uniforms: one world draws at a time). */
const veilColor = texture(NO_CLOUD);
const veilMoments = texture(NO_MOMENTS);

/**
 * Whether the volumetric clouds are being drawn (their slices are in the scene): see-through things that clouds
 * should cover from behind (the spotting dot) then draw after the slices, dimmed by `cloudVeil`. `owner` is the
 * accumulation whose result the veil reads: only it puts the veil back to "no cloud", so a world disposed while another
 * draws (a recovery that started late) leaves the other's dots after its slices.
 */
export const cloudVeilState: { active: boolean; owner: object | null } = { active: false, owner: null };

/**
 * Where the cloud on this pixel's ray begins (m), how far past that its opacity lies on average, and where it ends (all
 * but opaque there, or past its last sample: cloudMarch.ts END_T), from the resolved moments (the distances multiplied
 * by the opacity `a`). The opacity-weighted mean and spread alone put a dense sheet in front of where the cloud
 * begins, over a target in clear air, and the last sheet behind an aircraft just past an opaque cloud.
 */
function cloudRange(mom: Node<'vec4'>, a: F): { near: F; depth: F; end: F } {
  const inv = float(1).div(max(a, 1e-4));
  const near = max(mom.z.mul(inv), 0);
  return { near, depth: max(mom.x.mul(inv).sub(near), 1), end: max(mom.y.mul(inv), near) };
}

/**
 * The sheets' distances past the cloud's beginning, in units of `depth`: near the sixth, half and five-sixths points
 * of the opacity, between a thin cloud's (uniform: 1/3, 1, 5/3) and an opaque face's (exponential: 0.18, 0.69, 1.79).
 * Each sheet takes an equal share of the opacity, and none stands past where the cloud ends. Over 2,400 sight lines of 1
 * to 8 km at each of covers 0.35 to 0.9 (CPU twin, targets at every kilometre), |contrast - the render's own
 * transmittance| is 0 in front of the cloud; part-way in, 0.10 to 0.15 on average, 0.43 to 0.56 at the 95th percentile
 * and 0.68 to 0.93 at the 99th (three sheets can't follow a cloud's inside more closely); behind opaque cloud at most
 * 0.011, 0.04 and 0.33 (0.031, 0.33 and 0.67 with the last sheet free to stand past the cloud's end and 24 tail
 * samples). D-155.
 */
const SHEET_AT = [0.25, 0.8, 1.7] as const;

/**
 * How opaque a cloud of opacity `a` is drawn through clear air of transmittance `air`: the measure the owner approved,
 * where each of three sheets of a third of the optical depth was faded by the air, 1 - (1 - (1 - (1 - a)^⅓) air)³.
 * CPU twin `shownOpacityCpu` (cloudLook.test.ts).
 */
function shownOpacity(a: F, air: F): F {
  const third = float(1).sub(pow(max(float(1).sub(a), 1e-4), 1 / 3));
  return float(1).sub(pow(float(1).sub(third.mul(air)), 3));
}
/** CPU twin of `shownOpacity`. */
export function shownOpacityCpu(a: number, air: number): number {
  return 1 - Math.pow(1 - (1 - Math.pow(Math.max(1 - a, 1e-4), 1 / 3)) * air, 3);
}

/**
 * Transmittance of the cloud between the camera and `distance` (m) along this fragment's ray, for see-through
 * effects: 1 in front of the cloud, its full transmittance behind it, in between across it.
 */
export function cloudVeil(distance: F): F {
  // Without the volumetric clouds, nothing to read, and no read in the shader (volumetricShaders.ts).
  return byClouds(
    () => {
      const a = veilColor.sample(screenUV).w.clamp(0, 1);
      const r = cloudRange(veilMoments.sample(screenUV), a);
      // The opacity spread evenly over twice its mean depth past the beginning, as the sheets take it, and all of it by the end.
      const f = distance
        .sub(r.near)
        .div(max(min(r.depth.mul(2), r.end.sub(r.near)), 1))
        .clamp(0, 1);
      return float(1).sub(a.mul(f));
    },
    () => float(1),
  );
}

export class CloudAccumulation {
  readonly uniforms = {
    invProj: uniform(new Matrix4()),
    camWorld: uniform(new Matrix4()),
    cam: uniform(new Vector3()),
    prevViewProj: uniform(new Matrix4()),
    /** Wind drift since last frame (m). */
    driftDelta: uniform(new Vector3()),
    texel: uniform(new Vector2(1, 1)),
    keep: uniform(0),
  };
  private march: RenderTarget;
  /**
   * [0] last frame's result, read by the resolve; [1] this frame's, which everything else reads. Fixed roles with a
   * copy back, not a ping-pong: a texture node given another texture makes three refresh every object that samples
   * it in full (nodes/settled.ts), and the haze's shafts are sampled by the settled ground.
   */
  private history: [RenderTarget, RenderTarget];
  private readonly quad: QuadMesh;
  private readonly resolveMat: NodeMaterial;
  private readonly copyMat: NodeMaterial;
  private readonly cur = { col: texture(NO_CLOUD), mom: texture(NO_MOMENTS) };
  private readonly hist = { col: texture(NO_CLOUD), mom: texture(NO_MOMENTS) };
  /** What the slices read: the latest resolved result. */
  private readonly out = { col: texture(NO_CLOUD), mom: texture(NO_MOMENTS) };
  readonly slices: Mesh[] = [];
  private readonly prevViewProj = new Matrix4();
  private reset = true;
  width = 0;
  height = 0;

  constructor(
    private readonly scale: number,
    hazeFor: (rgb: Node<'vec3'>, distance: F, dir: Node<'vec3'>) => Node<'vec3'>,
  ) {
    this.march = makeTarget(1, 1);
    this.history = [makeTarget(1, 1), makeTarget(1, 1)];
    this.resolveMat = this.createResolve();
    this.copyMat = this.createCopy();
    this.quad = new QuadMesh(this.resolveMat);
    for (let k = 0; k < SLICES; k++) this.slices.push(this.createSlice(k, hazeFor));
  }

  private readonly size = new Vector2();

  /** The target the march draws into, sized for the canvas. */
  marchTarget(renderer: WebGPURenderer): RenderTarget {
    const size = renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, Math.ceil(size.x * this.scale));
    const h = Math.max(1, Math.ceil(size.y * this.scale));
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.march.setSize(w, h);
      this.history[0].setSize(w, h);
      this.history[1].setSize(w, h);
      this.uniforms.texel.value.set(1 / w, 1 / h);
      this.reset = true;
    }
    return this.march;
  }

  /** Start afresh next frame (a camera cut, a weather change). */
  invalidate(): void {
    this.reset = true;
  }

  /**
   * No cloud this frame (clear weather): the veil and the shafts go back to "no cloud", and the history starts afresh
   * when cloud returns. Left pointing at the last result, an invisible cloud hid smoke, tracers and dots.
   */
  deactivate(): void {
    this.reset = true;
    this.release();
  }

  /** The veil and the shafts back to "no cloud", if they are this accumulation's. */
  private release(): void {
    if (cloudVeilState.owner !== this) return;
    cloudVeilState.active = false;
    cloudVeilState.owner = null;
    veilColor.value = NO_CLOUD;
    veilMoments.value = NO_MOMENTS;
    clearHazeShafts();
  }

  /** After the march: blend into the history and point the slices and the veil at the result. */
  resolve(renderer: WebGPURenderer, camera: Camera, driftDelta: Vector3): void {
    const src = this.history[0];
    const dst = this.history[1];
    const u = this.uniforms;
    u.invProj.value.copy(camera.projectionMatrixInverse);
    u.camWorld.value.copy(camera.matrixWorld);
    camera.getWorldPosition(u.cam.value);
    u.prevViewProj.value.copy(this.prevViewProj);
    u.driftDelta.value.copy(driftDelta);
    u.keep.value = this.reset ? 0 : HISTORY;
    this.reset = false;
    this.cur.col.value = this.march.textures[0];
    this.cur.mom.value = this.march.textures[1];
    this.hist.col.value = src.textures[0];
    this.hist.mom.value = src.textures[1];
    this.quad.material = this.resolveMat;
    renderer.setRenderTarget(dst);
    this.quad.render(renderer);
    // Keep this frame's result as next frame's history.
    this.quad.material = this.copyMat;
    renderer.setRenderTarget(src);
    this.quad.render(renderer);
    renderer.setRenderTarget(null);
    this.out.col.value = dst.textures[0];
    this.out.mom.value = dst.textures[1];
    cloudVeilState.active = true;
    cloudVeilState.owner = this;
    veilColor.value = dst.textures[0];
    veilMoments.value = dst.textures[1];
    hazeShafts.value = dst.textures[1];
    this.prevViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }

  private createCopy(): NodeMaterial {
    const Out = struct({ col: 'vec4', mom: 'vec4' });
    const a = texture(this.history[1].textures[0]);
    const b = texture(this.history[1].textures[1]);
    const r = Fn(() => Out(a.sample(screenUV), b.sample(screenUV)))();
    const mat = new NodeMaterial();
    mat.name = 'CloudHistoryCopy';
    mat.fragmentNode = outputStruct(r.get('col'), r.get('mom'));
    mat.depthTest = false;
    mat.depthWrite = false;
    return mat;
  }

  private createResolve(): NodeMaterial {
    const u = this.uniforms;
    const Out = struct({ col: 'vec4', mom: 'vec4' });
    const fn = Fn(() => {
      const uv = screenUV;
      const c = this.cur.col.sample(uv).toVar();
      const m = this.cur.mom.sample(uv).toVar();
      const lo = c.toVar();
      const hi = c.toVar();
      for (let x = -1; x <= 1; x++)
        for (let y = -1; y <= 1; y++) {
          if (x === 0 && y === 0) continue;
          const s = this.cur.col.sample(uv.add(vec2(x, y).mul(u.texel)));
          lo.assign(min(lo, s));
          hi.assign(max(hi, s));
        }
      // Where this pixel's cloud was last frame: its mean distance, less the wind's drift since.
      const dir = viewRay(u, uv);
      const dist = min(m.x, 60_000);
      const world = u.cam.add(dir.mul(dist)).sub(u.driftDelta);
      const clip = u.prevViewProj.mul(vec4(world, 1));
      const ndc = clip.xy.div(clip.w);
      const puv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
      const k = float(u.keep).toVar();
      If(clip.w.lessThanEqual(0).or(puv.x.lessThan(0)).or(puv.y.lessThan(0)).or(puv.x.greaterThan(1)).or(puv.y.greaterThan(1)), () => {
        k.assign(0);
      });
      const margin = hi.sub(lo).mul(0.25).add(0.01);
      const hc = this.hist.col.sample(puv).toVar();
      const h = hc.clamp(lo.sub(margin), hi.add(margin));
      const hm = this.hist.mom.sample(puv);
      const col = mix(c, h, k).toVar();
      // Depths blend by how much cloud each frame saw there. The history's distances are multiplied by its opacity.
      const wc = c.w.mul(float(1).sub(k));
      const wh = hc.w.mul(k);
      const sum = wc.add(wh).toVar();
      const inv = float(1).div(max(hc.w, 1e-4));
      const blend = (a: F, b: F): F => mix(a, a.mul(wc).add(b.mul(wh)).div(max(sum, 1e-5)), sum.greaterThan(1e-4).toFloat());
      const mom = vec4(
        blend(m.x, hm.x.mul(inv)).mul(col.w),
        blend(m.y, hm.y.mul(inv)).mul(col.w),
        blend(m.z, hm.z.mul(inv)).mul(col.w),
        mix(m.w, hm.w, k),
      );
      return Out(col, mom);
    });
    const r = fn();
    const mat = new NodeMaterial();
    mat.name = 'CloudResolve';
    mat.fragmentNode = outputStruct(r.get('col'), r.get('mom'));
    mat.depthTest = false;
    mat.depthWrite = false;
    return mat;
  }

  /**
   * Slice k of SLICES (0 nearest): a full-screen sheet at distance near + depth · SHEET_AT[k] along each pixel's ray, or where the cloud ends,
   * with 1/SLICES of the cloud's opacity, depth-tested against the opaque scene.
   */
  private createSlice(k: number, hazeFor: (rgb: Node<'vec3'>, distance: F, dir: Node<'vec3'>) => Node<'vec3'>): Mesh {
    const u = this.uniforms;
    const mat = new MeshBasicNodeMaterial({ name: `CloudSlice${k}`, transparent: true, depthWrite: false, depthTest: true, fog: false });
    mat.vertexNode = vec4(positionGeometry.xy, 0, 1);
    const col = this.out.col.sample(screenUV);
    const mom = this.out.mom.sample(screenUV);
    const a = col.w.clamp(0, 1);
    const r = cloudRange(mom, a);
    const dist = max(min(r.near.add(r.depth.mul(SHEET_AT[k])), r.end), NEAR_CLEAR_M);
    const dir = viewRay(u, screenUV);
    // An equal share of the opacity: the light through the sheets in front of this one is 1 - k a / SLICES.
    const rgb = col.rgb.div(max(a, 1e-4));
    mat.colorNode = hazeFor(rgb, dist, dir);
    // The clear air in front of the cloud: a distant cloud fades into the sky behind it, as the sky's own air would
    // hide it (haze.ts airTransmittanceAlong), so at 25 km it is a pale shape in the horizon's light. Once for the sight
    // line, at the cloud's mean distance, in the approved look's measure (`shownOpacity`).
    const shown = shownOpacity(a, airTransmittanceAlong(r.near.add(r.depth), dir));
    // An equal share of what is shown: the light through the sheets in front of this one is 1 - k shown / SLICES.
    const alpha = float(1).sub(
      float(1)
        .sub(shown.mul((k + 1) / SLICES))
        .div(float(1).sub(shown.mul(k / SLICES))),
    );
    mat.opacityNode = alpha.mul(a.greaterThan(0.002).toFloat());
    // The sheet's depth: its distance along the ray as view z, in whichever depth mode the renderer uses.
    const fwd = u.camWorld.mul(vec4(0, 0, -1, 0)).xyz;
    const viewZ = max(dist.mul(dir.dot(fwd)).negate(), cameraFar.mul(-0.999));
    const depthFn = Fn(({ renderer }: { renderer: WebGPURenderer }) => {
      if (renderer.reversedDepthBuffer) return viewZToReversedPerspectiveDepth(viewZ, cameraNear, cameraFar);
      if (renderer.logarithmicDepthBuffer) return viewZToLogarithmicDepth(viewZ, cameraNear, cameraFar);
      return viewZToPerspectiveDepth(viewZ, cameraNear, cameraFar);
    }) as unknown as () => F;
    mat.depthNode = depthFn();
    const mesh = new Mesh(new PlaneGeometry(2, 2), mat);
    mesh.frustumCulled = false;
    // Farthest first; after the sky, before the spotting dots (19 while these draw, cloudVeilState) and smoke and tracers (20+).
    mesh.renderOrder = 10 + (SLICES - 1 - k);
    mesh.name = mat.name;
    return mesh;
  }

  dispose(): void {
    this.march.dispose();
    this.history[0].dispose();
    this.history[1].dispose();
    this.resolveMat.dispose();
    this.copyMat.dispose();
    for (const s of this.slices) {
      s.geometry.dispose();
      (s.material as NodeMaterial).dispose();
    }
    this.release();
  }
}
