/**
 * Tracer streaks for live tracer bullets: camera-facing quads stretched
 * from the bullet back along its recent path, glowing, with a minimum
 * on-screen width so distant tracers stay visible. Tails also follow the
 * camera's recent motion (see update()).
 */
import {
  DoubleSide,
  CustomBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type Camera,
} from 'three';
import type { BulletView } from '../../core/interfaces';
import {
  Fn,
  If,
  abs,
  attribute,
  cameraPosition,
  cross,
  dot,
  float,
  length,
  max,
  mix,
  modelWorldMatrixInverse,
  normalize,
  positionGeometry,
  positionView,
  select,
  vec3,
  vec4,
} from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';

/** Display values of the tracer's color to what the scene pass stores (see the end of `createTracerMaterial`). */
const STORED = vec3(0.88, 0.78, 0.3);
import { cloudVeil } from '../volumetric/cloudAccumulation';

/**
 * The tracer material: the WebGL game's tracer shader in TSL. Instanced quads with
 * `iStart`, `iEnd` and `iHeat`; the quad's x runs 0..1 along the streak, y -1..1 across it.
 *
 * The WebGL shader wrote display values with no tone map, premultiplied, with an emissive lift (colour × 1.7,
 * clipped by the framebuffer) so a streak glows on dark ground yet stays orange against bright sky and cloud.
 * The scene pass stores nearly display values, so this lays the same color over what the pass holds.
 */
function createTracerMaterial(): MeshBasicNodeMaterial {
  const start = attribute<'vec3'>('iStart', 'vec3');
  const end = attribute<'vec3'>('iEnd', 'vec3');
  const heat = attribute<'float'>('iHeat', 'float');
  const mat = new MeshBasicNodeMaterial({
    name: 'Tracers',
    transparent: true,
    depthWrite: false,
    // Premultiplied "over": the colour below already carries its alpha.
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
    side: DoubleSide,
    fog: false,
  });

  mat.positionNode = Fn(() => {
    const along01 = positionGeometry.x;
    const p = mix(start, end, along01).toVar();
    const axis = end.sub(start);
    const toCam = cameraPosition.sub(p).toVar();
    const d = length(toCam);
    const c = cross(axis, toCam).toVar();
    const cl = length(c);
    const side = select(cl.greaterThan(1e-5), c.div(cl), normalize(cross(vec3(0, 1, 0), toCam))).toVar();
    // Screen-plane direction of travel; caps extend both ends along it so a round flying straight away from the
    // eye is still a glowing point, not a degenerate zero-length quad.
    const along = normalize(cross(toCam, side)).toVar();
    If(dot(along, axis).lessThan(0), () => {
      along.assign(along.negate());
    });
    // ~1.5 px at any range so tracers read at a glance; a small floor so the muzzle end of a streak close to
    // the camera stays a thin glow, not a bar.
    const w = max(0.02, d.mul(0.0028));
    p.addAssign(side.mul(positionGeometry.y).mul(w));
    p.addAssign(along.mul(along01.mul(2).sub(1)).mul(w).mul(1.2));
    return modelWorldMatrixInverse.mul(vec4(p, 1)).xyz;
  })();

  const core = float(1).sub(abs(positionGeometry.y));
  const a = core
    .mul(core)
    .mul(float(0.25).add(positionGeometry.x.mul(0.75)))
    .mul(heat)
    .toVar();
  const col = mix(vec3(1.0, 0.45, 0.12), vec3(1.0, 0.92, 0.6), core.mul(positionGeometry.x));
  // The WebGL shader laid `1.7 · a` of the color over `1 − a` of the picture, in display values, and the screen cut off what
  // passed white. The pass stores nearly display values (post/sceneEncoding.ts), so this does the same on them. STORED was
  // fitted to the old colors over sky and ground, one to six tracers deep: 0.05 off (rms), where linear light was 0.12.
  // Behind or inside a volumetric cloud, the cloud between dims the streak (cloudAccumulation.ts).
  const veil = cloudVeil(positionView.length());
  mat.colorNode = col.mul(1.7).mul(a).mul(STORED).mul(veil);
  mat.opacityNode = a.mul(veil);
  mat.userData.writesStored = true;
  return mat;
}

/** Seconds of flight path drawn behind each tracer round (~ visual persistence). */
export const TRACER_PERSISTENCE_S = 0.09;
const HISTORY = 24; // camera poses kept (≥ persistence at 240 fps)
const CUT_DISTANCE_M = 25;
const CUT_ANGLE_RAD = 0.45;

const tail = new Vector3();
const tmpPos = new Vector3();
const tmpQuat = new Quaternion();
const tmpScale = new Vector3();

export class Tracers {
  readonly mesh: Mesh;
  private readonly geo = new InstancedBufferGeometry();
  private readonly aStart: InstancedBufferAttribute;
  private readonly aEnd: InstancedBufferAttribute;
  private readonly aHeat: InstancedBufferAttribute;

  constructor(private readonly cap = 2000) {
    // Quad: x in {0,1} along, y in {-1,1} side.
    this.geo.setAttribute('position', new Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    // Not DynamicDrawUsage: three r188 uploads such a buffer for every render() call, changed or not. update() sets needsUpdate.
    const mk = (n: number) => new InstancedBufferAttribute(new Float32Array(cap * n), n);
    this.aStart = mk(3);
    this.aEnd = mk(3);
    this.aHeat = mk(1);
    this.geo.setAttribute('iStart', this.aStart);
    this.geo.setAttribute('iEnd', this.aEnd);
    this.geo.setAttribute('iHeat', this.aHeat);
    this.geo.instanceCount = 0;
    const mat = createTracerMaterial();
    this.mesh = new Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 22;
  }

  /**
   * @param camera When given, streak tails are re-projected through the camera
   *   as it was when the tail point was seen (the eye's persistence), so rounds
   *   smear across the view as you turn: the "hosepipe" that makes your own
   *   tracers readable from the cockpit, where they otherwise converge to a dot.
   * @param dt Real frame time; 0 (paused) keeps the camera history frozen, so an ordinary pause
   *   shows the streaks exactly as the last frame flown drew them.
   * @param cameraMoved The camera moves while time stands still (photo mode, a paused replay): it
   *   is not the eye that saw the history, which would stretch into beams, so no persistence.
   */
  update(bullets: readonly BulletView[], camera?: Camera, dt = 0, cameraMoved = false): void {
    const S = this.aStart.array as Float32Array;
    const E = this.aEnd.array as Float32Array;
    const H = this.aHeat.array as Float32Array;
    // What the eye saw before the camera was moved by hand must not smear when time runs again.
    if (cameraMoved) this.hist.length = 0;
    if (camera) this.recordCamera(camera, dt);
    let n = 0;
    for (const b of bullets) {
      if (!b.tracer || n >= this.cap) continue;
      // Streak = the path flown over the eye's persistence time, clamped to
      // the distance actually flown so young rounds trail back to the muzzle.
      const len = Math.min(TRACER_PERSISTENCE_S, b.age);
      E[n * 3] = b.position.x;
      E[n * 3 + 1] = b.position.y;
      E[n * 3 + 2] = b.position.z;
      tail.set(b.position.x - b.velocity.x * len, b.position.y - b.velocity.y * len, b.position.z - b.velocity.z * len);
      const m = camera && !cameraMoved ? this.persistenceMatrix(len) : null;
      if (m) tail.applyMatrix4(m);
      S[n * 3] = tail.x;
      S[n * 3 + 1] = tail.y;
      S[n * 3 + 2] = tail.z;
      // Tracer compound burns out after ~2.5 s.
      H[n] = Math.max(0, 1 - Math.max(0, b.age - 1.8) / 0.7);
      n++;
    }
    this.geo.instanceCount = n;
    for (const a of [this.aStart, this.aEnd, this.aHeat]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * a.itemSize);
      a.needsUpdate = true;
    }
  }

  // --- camera persistence ------------------------------------------------------

  private clock = 0;
  /** Ring of recent camera poses (world->view), newest last. */
  private readonly hist: { t: number; inv: Matrix4; pos: Vector3; quat: Quaternion; m: Matrix4 | null }[] = [];
  private readonly camNow = new Matrix4();

  private recordCamera(camera: Camera, dt: number): void {
    camera.updateMatrixWorld();
    this.camNow.copy(camera.matrixWorld);
    for (const h of this.hist) h.m = null; // cached products are per frame
    if (dt <= 0) return;
    this.clock += dt;
    const last = this.hist[this.hist.length - 1];
    camera.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
    // A camera cut (view change, snap view, fly-by reposition) is not a head
    // movement the eye could follow: drop the history rather than smear.
    if (last && (last.pos.distanceTo(tmpPos) > CUT_DISTANCE_M || last.quat.angleTo(tmpQuat) > CUT_ANGLE_RAD)) this.hist.length = 0;
    const slot =
      this.hist.length >= HISTORY ? this.hist.shift()! : { t: 0, inv: new Matrix4(), pos: new Vector3(), quat: new Quaternion(), m: null };
    slot.t = this.clock;
    slot.inv.copy(camera.matrixWorldInverse);
    slot.pos.copy(tmpPos);
    slot.quat.copy(tmpQuat);
    slot.m = null;
    this.hist.push(slot);
  }

  /** camNow · camThen⁻¹ for the pose `ago` seconds back (null when there is no history). */
  private persistenceMatrix(ago: number): Matrix4 | null {
    if (this.hist.length < 2) return null;
    const want = this.clock - ago;
    let h = this.hist[0];
    for (const e of this.hist) {
      if (e.t > want) break;
      h = e;
    }
    if (!h.m) h.m = new Matrix4().multiplyMatrices(this.camNow, h.inv);
    return h.m;
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as { dispose(): void }).dispose();
  }
}
