/**
 * The ground painted once (visuals plan step 3). The ground pattern (groundPattern.ts) is painted into nested
 * square levels around the camera, each covering twice the ground of the one inside it at half the detail, and
 * the terrain material then only reads and lights it. Lighting, shadows, cloud shadows, ripples on water and the
 * tiling grain stay live in the material.
 *
 * Painting: the terrain chunks being drawn (their `aLand` and `aFront` are the land-use inputs) are drawn again from
 * straight above, with an orthographic camera and a scissor, into the texels that need it, with the pattern's
 * footprint set to the level's texel. Which texels need it is paintedGroundPlan.ts: the new strips as the camera
 * moves (at once), whole levels after a jump (coarse first, within a budget), and the rectangle of a chunk that
 * has been swapped for a finer or coarser one (within the budget).
 *
 * Reading (`read`): the level follows from the pixel's footprint, as sharp as the computed pattern and never finer
 * than a level covers, blended between two levels. Beyond the coarsest level, and before anything is painted, the
 * pattern is computed as before.
 *
 * Storage per texel: colour (square root, 8 bits a channel) with the wetness in alpha, and the relief as a 16-bit
 * float: 6 bytes.
 */
import {
  DoubleSide,
  HalfFloatType,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  RedFormat,
  RenderTarget,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  UnsignedByteType,
  Vector2,
  Vector4,
  MathUtils,
  type Camera,
  type PerspectiveCamera,
  type Object3D,
  type Texture,
} from 'three';
import { MeshBasicNodeMaterial, type Node, type Renderer } from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  attribute,
  ceil,
  clamp,
  exp2,
  float,
  floor,
  int,
  log2,
  max,
  min,
  mix,
  mrt,
  positionWorld,
  property,
  renderGroup,
  smoothstep,
  sqrt,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { CHUNK_SEGMENTS } from './chunkBuilder';
import { groundPattern, type GroundOutput, type GroundUniforms } from './groundPattern';
import { PaintPlan, coverageHalfWidth, type Tile } from './paintedGroundPlan';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V4 = Node<'vec4'>;

/**
 * How much of the painted relief's light comes from its world slope (the rest from screen derivatives), at footprint
 * `px` (metres) reading level `lp` (fractional: between floor(lp) and the next): all of it up to half `below`, none
 * from `below` on, and only level 0's share of what is read, so it fades out as level 1 comes in. Weighting by the
 * finer of any two levels read instead jumped from 0 to 1 where level 1 gave way to 2, or level 0 to 1 at its reach,
 * and the relief's screen derivative jumped with it: rows of dark dots across a crater field.
 */
export function reliefSlopeWeight(px: F, lp: F, below: number): F {
  return float(1)
    .sub(smoothstep(below * 0.5, below, px))
    .mul(clamp(float(1).sub(lp), 0, 1));
}

export interface PaintedGroundOptions {
  uniforms: GroundUniforms;
  mask: Texture;
  /** x0, z0, 1/width, 1/depth of the mask. */
  maskRect: Vector4;
  /** Texels along a side of each level. */
  size: number;
  levels: number;
  /** Metres per texel of the finest level (default 0.25). */
  texel?: number;
  /**
   * Texels of painting a frame, beyond the new strips: stale land use, nearest and finest first (default 96 k: about
   * 0.3 ms on an M3 Max).
   */
  budget?: number;
  /** Texels a frame while a level is being repainted after a jump or a reset (default 360 k: about 1 ms). */
  recoveryBudget?: number;
  /**
   * Levels finer than the footprint asks for, read (default 0.5). A level's texels are bilinear-filtered on top of
   * the footprint the pattern was painted at; reading half a level finer keeps thin lines (trenches at a shallow
   * angle) as crisp as the computed pattern, at the cost of coverage.
   */
  sharpen?: number;
  /**
   * What a pixel reads while the level it wants is still being repainted after a jump (default 'computed': the
   * pattern itself, as sharp as ever and as costly as before, for the few frames it takes; 'coarser': the next
   * painted level, cheaper but visibly blurred for about half a second).
   */
  whileMissing?: 'computed' | 'coarser';
}

export interface PaintedGroundStats {
  /** Texels painted in the last update, all levels. */
  texels: number;
  tiles: number;
  /** The finest level readable; `levels` = none (computed). */
  finestReady: number;
  pendingTexels: number;
  /** GPU memory of the levels, bytes. */
  bytes: number;
}

export interface PaintedGround {
  /** Metres per texel of the finest level. */
  readonly texel: number;
  /** See PaintedGroundOptions. */
  readonly sharpen: number;
  readonly levels: number;
  /**
   * Emit the read of the painted ground at world p with footprint px (metres) into the calling shader function.
   * `computed` emits the pattern itself, for beyond the coarsest level and before the levels are painted.
   */
  read(p: V2, px: F, computed: () => GroundOutput, gradBelow?: number): GroundOutput & { level: F; wanted: F; grad: V2; gradK: F };
  /**
   * Per frame, before the scene is drawn: follow the camera and paint what is due. `chunks` is the terrain's group;
   * its visible meshes are what gets painted, and a mesh that appears or goes repaints its square.
   */
  update(renderer: Renderer, camera: Camera, chunks: Object3D, budget?: number): void;
  /** Repaint everything, reading the old picture meanwhile (a new palette). */
  invalidateAll(): void;
  /** A new feature mask (a new date): its texture and rect; everything is forgotten, as by `reset`. */
  setMask(mask: Texture, rect: Vector4): void;
  /** Forget everything (a new date or season, a cut): read the computed pattern until coarse levels are repainted. */
  reset(): void;
  /** True once nothing is left to paint. Behind a loading screen, call `update` with no budget until it is. */
  readonly idle: boolean;
  stats(): PaintedGroundStats;
  dispose(): void;
}

export function createPaintedGround(o: PaintedGroundOptions): PaintedGround {
  const N = o.size;
  const L = o.levels;
  const T0 = o.texel ?? 0.25;
  const step = Math.max(2, Math.round(N / 128));
  const defaultBudget = o.budget ?? 96_000;
  const recoveryBudget = o.recoveryBudget ?? 360_000;
  // A camera cut paints at most half the recovery budget of new strips at once, the rest as after a jump: with the
  // repaint and stale land, such a frame paints about 1.75 times the recovery budget at most, not three.
  const plan = new PaintPlan({ size: N, levels: L, texel: T0, step, maxTile: N, stripCap: recoveryBudget / 2 });
  const sharpen = o.sharpen ?? 0.5;
  const whileMissing = o.whileMissing ?? 'computed';
  /** Radians per pixel of the last camera, to tell which levels a chunk is read in. */
  let pxAngle = 0.001;
  const camAt = { x: 0, y: 0, z: 0 };

  const target = new RenderTarget(N, N, {
    depth: L,
    count: 2,
    depthBuffer: false,
    generateMipmaps: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
    format: RGBAFormat,
    type: UnsignedByteType,
  });
  const [colorTex, reliefTex] = target.textures;
  colorTex.name = 'output';
  reliefTex.name = 'relief';
  reliefTex.format = RedFormat;
  reliefTex.type = HalfFloatType;
  for (const t of target.textures) {
    t.wrapS = t.wrapT = RepeatWrapping;
    t.minFilter = t.magFilter = LinearFilter;
    t.generateMipmaps = false;
  }

  // --- painting ----------------------------------------------------------------------------------------
  const paintTexel = uniform(T0);
  const paintMaskRect = uniform(o.maskRect);
  const paintMask = texture(o.mask);
  const pBump = property('float', 'pBump');
  const paintColor = Fn(() => {
    const p = positionWorld.xz;
    const m = paintMask.sample(p.sub(paintMaskRect.xy).mul(paintMaskRect.zw));
    const g = groundPattern(o.uniforms, {
      p,
      land: attribute('aLand', 'vec4'),
      front: attribute('aFront', 'vec2'),
      px: paintTexel.add(1e-3),
      mask: m,
      normal: attribute('normal', 'vec3'),
    });
    pBump.assign(g.bump);
    return vec4(sqrt(clamp(g.color, 0, 1)), g.water);
  });
  const paintMaterial = new MeshBasicNodeMaterial({ side: DoubleSide, depthTest: false, depthWrite: false });
  paintMaterial.name = 'painted-ground';
  paintMaterial.fog = false;
  paintMaterial.toneMapped = false;
  paintMaterial.mrtNode = mrt({ output: paintColor(), relief: vec4(pBump, 0, 0, 1) });

  const paintScene = new Scene();
  paintScene.matrixWorldAutoUpdate = false;
  const paintCam = new OrthographicCamera(-1, 1, 1, -1, 1, 60_000);
  paintCam.up.set(0, 0, -1);
  /** The paint copy of each terrain chunk mesh, sharing its geometry. */
  const copies = new Map<Mesh, Mesh>();
  /** Chunk meshes visible at the last update. */
  let shown = new Set<Mesh>();

  function syncChunks(group: Object3D): void {
    const now = new Set<Mesh>();
    for (const c of group.children) {
      const m = c as Mesh;
      if (!m.isMesh || !m.visible) continue;
      now.add(m);
      let copy = copies.get(m);
      if (!copy) {
        copy = new Mesh(m.geometry, paintMaterial);
        copy.matrixAutoUpdate = false;
        // The terrain group sits at the origin, and a chunk's matrix is set once when it arrives.
        copy.matrix.copy(m.matrix);
        copy.matrixWorld.copy(m.matrix);
        copies.set(m, copy);
        paintScene.add(copy);
      }
      copy.visible = true;
      // A chunk that appears is painted over the one it replaces; one that goes is always replaced by another.
      if (!shown.has(m)) invalidateMesh(m);
    }
    for (const [m, copy] of copies) {
      if (now.has(m)) continue;
      copy.visible = false;
      if (m.parent !== group) {
        paintScene.remove(copy);
        copies.delete(m);
      }
    }
    shown = now;
  }

  function invalidateMesh(m: Mesh): void {
    const b = m.geometry.boundingBox;
    if (!b) return;
    const x = m.matrix.elements[12];
    const z = m.matrix.elements[14];
    const x0 = x + b.min.x;
    const z0 = z + b.min.z;
    const x1 = x + b.max.x;
    const z1 = z + b.max.z;
    // The levels it can be read in: no pixel at distance d has a footprint under d·pxAngle, and a pixel reads the
    // level of its footprint less `sharpen`, and the one above it.
    const d = Math.hypot(Math.max(0, x0 - camAt.x, camAt.x - x1), Math.max(0, z0 - camAt.z, camAt.z - z1));
    const finest = Math.floor(Math.log2(Math.max(1e-9, (d * pxAngle) / T0)) - sharpen - 1.5);
    // And the levels where the swap shows: a chunk replaces its parent or its four children, so the coarser of the
    // two has vertices twice its own spacing apart, and a level whose texels are that wide or wider can't tell them apart.
    const coarseSpacing = (2 * (b.max.x - b.min.x)) / CHUNK_SEGMENTS;
    const shows = Math.ceil(Math.log2(coarseSpacing / T0)) - 1;
    // And no coarser than it can be read from here: at horizontal distance r and height h, a pixel's footprint is at
    // most about (r² + h²)·pxAngle/h (grazing), at the chunk's far corner; two levels more for a camera that comes
    // lower or goes farther before the chunk is swapped again.
    const r = Math.hypot(
      Math.max(Math.abs(x0 - camAt.x), Math.abs(x1 - camAt.x)),
      Math.max(Math.abs(z0 - camAt.z), Math.abs(z1 - camAt.z)),
    );
    const h = Math.max(1, camAt.y - b.max.y);
    const widest = ((r * r + h * h) * pxAngle) / h;
    const read = Math.ceil(Math.log2(Math.max(1e-9, widest / T0)) - sharpen) + 1 + 2;
    plan.invalidate(x0, z0, x1, z1, finest, Math.min(shows, read));
  }

  const savedViewport = new Vector4();
  function paint(renderer: Renderer, t: Tile): void {
    const T = T0 * 2 ** t.level;
    const w = t.rect.x1 - t.rect.x0;
    const h = t.rect.z1 - t.rect.z0;
    const x0 = t.rect.x0 * T;
    const z0 = t.rect.z0 * T;
    paintCam.left = 0;
    paintCam.right = w * T;
    paintCam.top = 0;
    paintCam.bottom = -h * T;
    // Camera at the rect's corner (x0, z0), looking down, screen x = world x, screen down = world +z.
    paintCam.position.set(x0, 30_000, z0);
    paintCam.lookAt(x0, 0, z0);
    paintCam.updateProjectionMatrix();
    paintCam.updateMatrixWorld();
    paintTexel.value = T;
    target.viewport.set(t.tx, t.tz, w, h);
    target.scissor.set(t.tx, t.tz, w, h);
    target.scissorTest = true;
    renderer.setRenderTarget(target, t.level);
    renderer.render(paintScene, paintCam);
  }

  // --- reading --------------------------------------------------------------------------------------------
  // renderGroup: the terrain material that reads them is settled (nodes/settled.ts).
  const finestU = uniform(L).setGroup(renderGroup);
  const camXZ = uniform(new Vector2()).setGroup(renderGroup);
  const H0 = coverageHalfWidth(0, T0, N, step);

  const readLevel = (p: V2, k: Node<'int'>, kf: F) => {
    const uv = p.div(exp2(kf).mul(N * T0));
    const c = texture(colorTex, uv).depth(k).level(float(0)) as unknown as V4;
    const r = texture(reliefTex, uv).depth(k).level(float(0)) as unknown as V4;
    return { color: c.xyz.mul(c.xyz), water: c.w, bump: r.x };
  };

  /**
   * The relief's slope (metres a metre) in world x and z, from central differences one texel either side: bilinear
   * texels make that gradient continuous, so the bump's light doesn't step in 2×2 pixel blocks as the screen
   * derivatives do (H-32).
   */
  const reliefGrad = (p: V2, k: Node<'int'>, kf: F): V2 => {
    const span = exp2(kf).mul(N * T0);
    const uv = p.div(span);
    const e = 1 / N;
    const rx0 = texture(reliefTex, uv.sub(vec2(e, 0)))
      .depth(k)
      .level(float(0)) as unknown as V4;
    const rx1 = texture(reliefTex, uv.add(vec2(e, 0)))
      .depth(k)
      .level(float(0)) as unknown as V4;
    const rz0 = texture(reliefTex, uv.sub(vec2(0, e)))
      .depth(k)
      .level(float(0)) as unknown as V4;
    const rz1 = texture(reliefTex, uv.add(vec2(0, e)))
      .depth(k)
      .level(float(0)) as unknown as V4;
    return vec2(rx1.x.sub(rx0.x), rz1.x.sub(rz0.x)).div(span.mul(2 * e));
  };

  const read: PaintedGround['read'] = (p, px, computed, gradBelow) => {
    // The footprint's level: level k is painted at a footprint of T0·2^k.
    const lf = max(log2(px.div(T0)).sub(sharpen), 0);
    // The finest level that covers p, blended towards the next one over the outer tenth of its reach.
    const d = max(abs(p.x.sub(camXZ.x)), abs(p.y.sub(camXZ.y))).div(H0);
    const kc = max(ceil(log2(max(d, 1e-6))), 0);
    const lc = kc.add(smoothstep(0.9, 1, d.div(exp2(kc))));
    const wanted = max(lf, lc).toVar();
    // A level the pixel wants that isn't painted yet (after a jump): the computed pattern, or the next coarser level.
    const l = (
      whileMissing === 'computed' ? finestU.greaterThan(wanted.add(0.01)).select(float(L), max(wanted, finestU)) : max(wanted, finestU)
    ).toVar();
    const color = vec3(0).toVar();
    const bump = float(0).toVar();
    const water = float(0).toVar();
    const grad = vec2(0).toVar();
    const gradK = float(0).toVar();
    // Beyond the coarsest level, or before it is painted: the pattern itself (emitted once).
    If(l.greaterThan(L - 1), () => {
      const g = computed();
      color.assign(g.color);
      bump.assign(g.bump);
      water.assign(g.water);
    });
    If(l.lessThan(L), () => {
      const lp = min(l, L - 1);
      const kf = min(floor(lp), Math.max(0, L - 2)).toVar();
      const f = lp.sub(kf);
      const a = readLevel(p, int(kf), kf);
      const b = readLevel(p, int(kf).add(1), kf.add(1));
      const w = clamp(l.sub(L - 1), 0, 1);
      color.assign(mix(mix(a.color, b.color, f), color, w));
      bump.assign(mix(mix(a.bump, b.bump, f), bump, w));
      water.assign(mix(mix(a.water, b.water, f), water, w));
      if (gradBelow !== undefined) {
        // Near, where the relief is lit and level 0 is read: its slope from level 0.
        If(px.lessThan(gradBelow).and(lp.lessThan(1)).and(w.lessThan(0.001)), () => {
          grad.assign(reliefGrad(p, int(0), float(0)));
          gradK.assign(reliefSlopeWeight(px, lp, gradBelow));
        });
      }
    });
    return { color, bump, water, level: l, wanted, grad, gradK };
  };

  let last: PaintedGroundStats = { texels: 0, tiles: 0, finestReady: L, pendingTexels: 0, bytes: N * N * L * 6 };

  return {
    texel: T0,
    sharpen,
    levels: L,
    read,
    update(renderer, camera, chunks, budget = defaultBudget) {
      const e = camera.matrixWorld.elements;
      const cx = e[12];
      const cz = e[14];
      camAt.x = cx;
      camAt.y = e[13];
      camAt.z = cz;
      const cam = camera as PerspectiveCamera;
      if (cam.isPerspectiveCamera) pxAngle = (2 * Math.tan(MathUtils.degToRad(cam.fov) / 2)) / Math.max(1, renderer.domElement.height);
      syncChunks(chunks);
      const todo = plan.update(cx, cz, budget, budget === defaultBudget ? recoveryBudget : budget);
      let texels = 0;
      if (todo.length) {
        const prevTarget = renderer.getRenderTarget();
        const prevFace = renderer.getActiveCubeFace();
        const prevMip = renderer.getActiveMipmapLevel();
        renderer.getViewport(savedViewport);
        const autoClear = renderer.autoClear;
        renderer.autoClear = false;
        for (const t of todo) {
          paint(renderer, t);
          texels += (t.rect.x1 - t.rect.x0) * (t.rect.z1 - t.rect.z0);
        }
        renderer.autoClear = autoClear;
        renderer.setRenderTarget(prevTarget, prevFace, prevMip);
        renderer.setViewport(savedViewport);
      }
      camXZ.value.set(cx, cz);
      finestU.value = plan.finestReady;
      last = { texels, tiles: todo.length, finestReady: plan.finestReady, pendingTexels: plan.pendingTexels, bytes: N * N * L * 6 };
    },
    invalidateAll: () => plan.invalidateAll(),
    setMask(m, rect) {
      paintMask.value = m;
      paintMaskRect.value.copy(rect);
      plan.reset();
    },
    reset: () => plan.reset(),
    get idle() {
      return plan.idle;
    },
    stats: () => last,
    dispose() {
      target.dispose();
      paintMaterial.dispose();
      paintScene.clear();
      copies.clear();
      shown.clear();
    },
  };
}
