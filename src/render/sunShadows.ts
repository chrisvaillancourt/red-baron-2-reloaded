/**
 * The sun's shadows: a near map drawn every frame and a far map of still scenery drawn now and then.
 *
 * - **Near map:** the sun's own shadow (440 m across, `sun.shadow`), drawn in every frame, with everything that casts
 *   a shadow in it, aircraft included. It follows the camera in whole texels, so edges don't crawl as it moves.
 * - **Far map:** the still scenery (trees, hedgerows, houses, hangars), several kilometres across and a few metres a texel. The
 *   sun doesn't move in a flight and neither does that scenery, so the map is drawn once and kept, and drawn again only
 *   when the camera has moved far enough from its centre, or the scenery in it has changed and has since been still for
 *   half a second, or keeps changing and the last drawing is 150 frames old (`farShadowPlan.ts`). It lands on the same texel grid each time, so a redraw changes nothing
 *   that was already there.
 * - **Joining them:** a surface reads the near map inside it, the far one outside, and a mix of both across a band at
 *   the near map's edge, so no edge shows. The far map fades to sunlit at its own edge.
 *
 * Only the sun's own light is shadowed: this is the sun's shadow node, so ambient light and any firelight are untouched,
 * and cloud shadows still dim that light as before (`cloudShadowNodes.ts`).
 *
 * Which objects cast: three draws only `castShadow` objects into a shadow map. The still layers are registered here
 * (`addStill`), with `'all'` for layers whose every mesh casts (woods, hedgerows), or `'flagged'` for layers that mark
 * their casters themselves (the aerodromes' hangars; the towns' buildings, garden hedges and fruit trees, not their lanes). The far map draws only those; the near map draws them too, and
 * everything else that has `castShadow`.
 *
 * **Phones** (`sceneryInFarOnly`): the near map draws what it drew before there was a far one. Still layers are left out
 * of it, except those registered to stay (the aerodromes), and a surface inside it takes the darker of the two maps'
 * shadows, so woods, hedgerows and towns near the camera cast from the far map only. Without a far map (Medium) they
 * cast nothing.
 */
import { DirectionalLight, Vector3, type Object3D } from 'three';
import { ShadowBaseNode, ShadowNode, type Node, type NodeBuilder, type Renderer } from 'three/webgpu';
import { Fn, If, abs, dot, float, max, min, mix, positionWorld, renderGroup, smoothstep, uniform } from 'three/tsl';
import {
  farBox,
  farDrawn,
  farNeedsRedraw,
  farTick,
  LIGHT_BACK,
  lightAxes,
  newFarPlan,
  snapToTexels,
  type FarPlanLimits,
  type LightAxes,
} from './farShadowPlan';
import type { StillGroup } from './stillGroup';
import { SHADOW_ONLY_LAYER } from './sceneryBatches';

export interface FarShadowConfig {
  /** Texels a side. */
  size: number;
  /** Ground covered each way from the map's centre, m. */
  reach: number;
}

export interface SunShadowOptions {
  /**
   * Still layers cast into the far map only, except those registered with `near` (`addStill`), and a surface near the
   * camera reads that map too (phones: over woods the near map drawn in every frame cost 2.8 to 4.2 ms of the graphics
   * card's time a frame, D-150). Without a far map they cast nothing. Everything else casts as without the option.
   */
  sceneryInFarOnly?: boolean;
}

/** How far a surface must be behind another to be in the far map's shadow, m, and how far along its normal it is moved first. */
const FAR_BIAS_M = 0.6;
const FAR_NORMAL_BIAS_M = 1.2;

type Accept = (o: Object3D) => boolean;
type RenderObjectFn = ReturnType<ShadowBaseNode['getShadowRenderObjectFunction']>;

/** A shadow map that draws the objects `accept` takes, whether or not they have `castShadow`. */
class ChosenShadowNode extends ShadowNode {
  private fn: RenderObjectFn | null = null;
  constructor(
    light: DirectionalLight,
    shadow: DirectionalLight['shadow'],
    private readonly accept: Accept,
  ) {
    super(light, shadow);
  }

  override getShadowRenderObjectFunction(renderer: Renderer): RenderObjectFn {
    if (this.fn) return this.fn;
    const accept = this.accept;
    const shadowCamera = this.shadow.camera;
    this.fn = (object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
      if (!accept(object)) return;
      const sc = scene;
      const g = group as never;
      object.onBeforeShadow(renderer as never, sc, camera, shadowCamera, geometry, sc.overrideMaterial!, g);
      renderer.renderObject(object, sc, camera, geometry, material, g, lightsNode, clippingContext ?? null, passId ?? null);
      object.onAfterShadow(renderer as never, sc, camera, shadowCamera, geometry, sc.overrideMaterial!, g);
    };
    return this.fn;
  }
}

/** The map's centre, axes, and 1 / half width and 1 / half height, for telling how near its edge a point is. */
type MapUniforms = ReturnType<typeof mapUniforms>;

/**
 * In renderGroup, like three's own light and shadow uniforms: they change after the materials are built (the near
 * centre in every frame), and a settled material (nodes/settled.ts) would keep a default-group value it was first
 * drawn with.
 */
function mapUniforms() {
  return {
    centre: uniform(new Vector3()).setGroup(renderGroup),
    right: uniform(new Vector3(1, 0, 0)).setGroup(renderGroup),
    upL: uniform(new Vector3(0, 0, 1)).setGroup(renderGroup),
    invX: uniform(1).setGroup(renderGroup),
    invY: uniform(1).setGroup(renderGroup),
  };
}

/** 0 at a map's centre, 1 at its edge, in its own light-space axes. */
function edgeOf(u: MapUniforms): Node<'float'> {
  const d = positionWorld.sub(u.centre);
  return max(abs(dot(d, u.right)).mul(u.invX), abs(dot(d, u.upL)).mul(u.invY));
}

/**
 * The sun's shadow node: the near map inside, the far map outside, blended at the near map's edge. With
 * `both` (scenery is only in the far map) a surface inside takes the darker of the two, blending to the far map alone
 * across the same band: one sun is hidden once, however many things stand before it. Chosen when the node is built: a
 * phone pays for all the code in a shader, taken or not (D-145).
 */
class NearFarShadowNode extends ShadowBaseNode {
  constructor(
    light: DirectionalLight,
    private readonly nearNode: ShadowNode,
    private readonly farNode: ShadowNode | null,
    private readonly nearU: MapUniforms,
    private readonly farU: MapUniforms,
    private readonly both: boolean,
  ) {
    super(light);
  }

  override setup(builder: NodeBuilder): Node<'float'> {
    const near = this.nearNode as unknown as Node<'float'>;
    const far = this.farNode as unknown as Node<'float'> | null;
    return Fn(() => {
      this.setupShadowPosition(builder);
      if (!far) return near;
      const out = float(1).toVar();
      // From the near map to the far one over the outer fifth of the near map.
      const t = smoothstep(0.78, 0.96, edgeOf(this.nearU)).toVar();
      const fade = smoothstep(0.82, 0.98, edgeOf(this.farU)).toVar();
      if (this.both) {
        If(t.lessThan(1), () => {
          out.assign(mix(near, float(1), t));
        });
        If(fade.lessThan(1), () => {
          out.assign(min(out, mix(far, float(1), fade))); // no shadow past the far map
        });
        return out;
      }
      If(t.lessThan(1), () => {
        out.assign(near);
      });
      If(t.greaterThan(0), () => {
        const beyond = float(1).toVar(); // no shadow past the far map either
        If(fade.lessThan(1), () => {
          beyond.assign(mix(far, float(1), fade));
        });
        out.assign(mix(out, beyond, t));
      });
      return out;
    })();
  }

  override dispose(): void {
    this.nearNode.dispose();
    this.farNode?.dispose();
    super.dispose();
  }
}

const tmp = new Vector3();
const tmpCentre = new Vector3();

export class SunShadows {
  private readonly stillAll = new Set<Object3D>();
  private readonly stillFlagged = new Set<Object3D>();
  /** Of those, the layers that cast into the near map whatever `sceneryInFarOnly` says. */
  private readonly stillNear = new Set<Object3D>();
  private readonly stillGroups: StillGroup[] = [];
  private stillVersion = -1;
  private readonly nearU = mapUniforms();
  private readonly farU = mapUniforms();
  private readonly farLight: DirectionalLight | null;
  private readonly plan = newFarPlan();
  private readonly limits: FarPlanLimits;
  private axes: LightAxes;
  private readonly nearHalf: number;
  /** Far-map drawings so far, for tests and measurements. */
  farDraws = 0;
  /** Dev: draw the far map in every frame, to measure what a drawing costs. */
  redrawEveryFrame = false;

  constructor(
    private readonly sun: DirectionalLight,
    private readonly far: FarShadowConfig | null,
    opts: SunShadowOptions = {},
  ) {
    const sc = sun.shadow.camera;
    this.nearHalf = (sc.right - sc.left) / 2;
    this.axes = lightAxes(new Vector3(0, 1, 0));
    this.limits = { recentre: far ? far.reach * 0.3 : Infinity, quietFrames: 30, maxFrames: 150 };
    const farOnly = opts.sceneryInFarOnly ?? false;
    // A mesh that casts through a simpler stand-in (sceneryBatches.ts) is left out; the stand-in is on a layer only
    // the shadow cameras see. Woods, hedgerows and towns have them, so with those left out the near camera skips that
    // layer, and three doesn't even cull them for it.
    if (!farOnly) sun.shadow.camera.layers.enable(SHADOW_ONLY_LAYER);
    const nearNode = new ChosenShadowNode(
      sun,
      sun.shadow,
      farOnly
        ? (o) => o.castShadow && !o.userData.castsThroughProxy && !this.inFarOnly(o)
        : (o) => !o.userData.castsThroughProxy && (o.castShadow || this.isStill(o, false)),
    );
    let farNode: ShadowNode | null = null;
    if (far) {
      // A light only as a holder of the far map: it isn't in the scene, so it lights nothing.
      const fl = (this.farLight = new DirectionalLight());
      fl.castShadow = true;
      fl.name = 'far sun';
      const fs = fl.shadow;
      fs.mapSize.set(far.size, far.size);
      fs.autoUpdate = false;
      fs.needsUpdate = false;
      fs.normalBias = FAR_NORMAL_BIAS_M;
      fs.camera.layers.enable(SHADOW_ONLY_LAYER);
      farNode = new ChosenShadowNode(fl, fs, (o) => !o.userData.castsThroughProxy && this.isStill(o, true));
    } else this.farLight = null;
    sun.shadow.shadowNode = new NearFarShadowNode(sun, nearNode, farNode, this.nearU, this.farU, farOnly);
  }

  /** The far map's shadow, or null without one (perf checks draw it in every frame through its `autoUpdate`). */
  get farShadow(): DirectionalLight['shadow'] | null {
    return this.farLight?.shadow ?? null;
  }

  /**
   * A layer of still scenery:`'all'` if every mesh in it casts, `'flagged'` if only those with `castShadow`. `near`: its
   * `castShadow` meshes stay in the near map with `sceneryInFarOnly` too.
   */
  addStill(group: StillGroup, mode: 'all' | 'flagged', near = false): void {
    (mode === 'all' ? this.stillAll : this.stillFlagged).add(group);
    if (near) this.stillNear.add(group);
    this.stillGroups.push(group);
  }

  private isStill(o: Object3D, farMap: boolean): boolean {
    const layer = this.stillLayerOf(o);
    if (layer && this.stillAll.has(layer)) return true;
    return layer || !farMap ? o.castShadow : false;
  }

  /** Whether `o` is in a still layer that `sceneryInFarOnly` leaves out of the near map. */
  private inFarOnly(o: Object3D): boolean {
    const layer = this.stillLayerOf(o);
    return layer !== null && !this.stillNear.has(layer);
  }

  /** The still layer `o` is in, up to four levels up, or null. */
  private stillLayerOf(o: Object3D): Object3D | null {
    for (let p = o.parent, i = 0; p && i < 4; p = p.parent, i++) if (this.stillAll.has(p) || this.stillFlagged.has(p)) return p;
    return null;
  }

  /** A new sun: the maps' axes change, and the far map is drawn again. */
  setSun(direction: Vector3): void {
    this.axes = lightAxes(direction);
    for (const u of [this.nearU, this.farU]) {
      u.right.value.copy(this.axes.right);
      u.upL.value.copy(this.axes.upL);
    }
    this.nearU.invX.value = 1 / this.nearHalf;
    this.nearU.invY.value = 1 / this.nearHalf;
    this.plan.drawn = false;
  }

  /**
   * Under cloud the sun is a bright patch, not a point: shadows fade with the overcast (0 clear, 1 full), to a
   * sixth of their darkness under full cover, as the sun's own light fades to a quarter.
   */
  setOvercast(overcast: number): void {
    const k = 1 - 0.85 * Math.max(0, Math.min(1, overcast));
    this.sun.shadow.intensity = k;
    if (this.farLight) this.farLight.shadow.intensity = k;
  }

  /** Draw the far map again in the next frame (after a new date, or behind the loading screen). */
  invalidate(): void {
    this.plan.drawn = false;
  }

  /**
   * Place the near map under the camera, in whole texels, and the far map when it is due. `ground` is the ground's
   * height under the camera. Call before rendering, each frame.
   */
  update(cam: Vector3, ground: number): void {
    const sc = this.sun.shadow.camera;
    const texel = (sc.right - sc.left) / this.sun.shadow.mapSize.x;
    const c = snapToTexels(cam, this.axes, texel, texel, tmpCentre);
    this.sun.position.copy(c).addScaledVector(this.axes.sun, LIGHT_BACK);
    this.sun.target.position.copy(c);
    this.sun.target.updateMatrixWorld();
    this.nearU.centre.value.copy(c);
    const fl = this.farLight;
    const far = this.far;
    if (!fl || !far) return;
    let v = 0;
    for (const g of this.stillGroups) v += g.version;
    farTick(this.plan, v !== this.stillVersion);
    this.stillVersion = v;
    this.lastCam.copy(cam);
    this.lastGround = ground;
    if (!this.redrawEveryFrame && !farNeedsRedraw(this.plan, cam.x, cam.z, this.limits)) return;
    this.placeFar(cam, ground);
  }

  /** Draw the far map in the next render, around the camera of the last update (prewarm uses it). */
  drawFarNow(): void {
    if (this.farLight) this.placeFar(this.lastCam, this.lastGround);
  }

  private readonly lastCam = new Vector3();
  private lastGround = 0;

  private placeFar(cam: Vector3, ground: number): void {
    const fl = this.farLight!;
    const far = this.far!;
    const s = this.axes.sun.y;
    const box = farBox(far.reach, far.size, s);
    const g = snapToTexels(tmp.set(cam.x, ground, cam.z), this.axes, box.texelX, box.texelY, tmpCentre);
    const fs = fl.shadow;
    const cosEl = Math.sqrt(Math.max(0, 1 - s * s));
    // Casters up to ~600 m above the centre's ground (hills, tall trees); receivers down to the far side of the box.
    const lift = far.reach * cosEl + 800;
    const cam3 = fs.camera;
    cam3.left = -box.halfX;
    cam3.right = box.halfX;
    cam3.top = box.halfY;
    cam3.bottom = -box.halfY;
    cam3.near = 1;
    cam3.far = lift * 2 + 1500;
    cam3.updateProjectionMatrix();
    fs.bias = -FAR_BIAS_M / (cam3.far - cam3.near);
    fl.position.copy(g).addScaledVector(this.axes.sun, lift);
    fl.target.position.copy(g);
    fl.updateMatrixWorld();
    fl.target.updateMatrixWorld();
    fs.updateMatrices(fl);
    fs.needsUpdate = true;
    this.farU.centre.value.copy(g);
    this.farU.invX.value = 1 / box.halfX;
    this.farU.invY.value = 1 / box.halfY;
    farDrawn(this.plan, cam.x, cam.z);
    this.farDraws++;
  }

  dispose(): void {
    const node = this.sun.shadow.shadowNode as unknown as { dispose?: () => void } | null;
    node?.dispose?.();
    this.farLight?.shadow.dispose();
    this.sun.shadow.shadowNode = null;
  }
}

/**
 * How much stronger the sun and how much dimmer the sky light are when the sun is low, where there are shadows to see.
 * Flat ground gets only the sine of the sun's height of its light: at 4 degrees, 7%, and the shadows of trees, houses
 * and crater rims vanished in the light of the sky. Our eyes and a camera adapt to such a scene, which the fixed
 * exposure doesn't. Full below 4 degrees (dawn and dusk), none above 14.
 */
export function goldenLight(elevationDeg: number): { sun: number; sky: number } {
  const t = Math.min(1, Math.max(0, (14 - elevationDeg) / 10));
  const k = t * t * (3 - 2 * t);
  return { sun: 1 + 2.5 * k, sky: 1 - 0.23 * k };
}
