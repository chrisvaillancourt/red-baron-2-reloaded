/**
 * WorldRenderer implementation (see src/core/interfaces.ts).
 *
 * Owns the WebGPURenderer (native WebGPU or its WebGL 2 fallback, gpuRenderer.ts), the scene, sky/sun/fog, streamed terrain, sea,
 * towns, trees, aerodromes, clouds and the effects system. Game code adds
 * aircraft visuals to `scene` and renders with its own camera.
 */
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
  Group,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  type Camera,
  type Object3D,
  type Texture,
} from 'three';
import { PMREMGenerator, type CubeRenderTarget, type Node, type WebGPURenderer } from 'three/webgpu';
import type { BombView, BulletView, WorldQuery, WorldRenderer } from '../core/interfaces';
import type { BalloonEntity, RendererInfo, GameEvent, GraphicsQuality, GroundTargetType, Side, TimeOfDay, Weather } from '../core/types';
import { AerodromeLayer } from './aerodromes';
import { cirrusFor } from './cirrus';
import { CloudLayer, inCloudWhiteOut } from './clouds';
import { CloudShadows } from './cloudShadows';
import { SHADOW_N } from './volumetric/cloudShadowPass';
import { forgetVolumetricShaders, markVolumetricShaders } from './volumetricShaders';
import { cloudShadowNode, shadeSunlight } from './cloudShadowNodes';
import { drawCalls } from './drawCalls';
import { EffectsSystem } from './effects/effectsSystem';
import { atmosphereFor } from './atmosphere';
import { seasonOf } from './environment';
import { groundStateFor } from './groundState';
import { roofSnow } from './facades';
import { balloonBurnState, createBalloonVisual, syncBalloonVisual } from './objects/balloon';
import { CraterGridLoader } from './terrain/craterGridLoader';
import { createGroundTargetVisual, setGroundTargetDestroyed } from './objects/groundTargets';
import {
  backendOf,
  createGpuRenderer,
  releaseRenderer,
  waitForGpu,
  depthModeOf,
  type DepthMode,
  type RendererBackend,
} from './gpuRenderer';
import {
  applyHazeAlong,
  displayToLinear,
  hazeColor,
  hazeDensity,
  hazeAirMie,
  hazeAirRayleigh,
  hazeFogNode,
  hazeLocalDensity,
  hazeShaftDepth,
  hazeSunDir,
  hazeSunGlow,
} from './haze';
import { releaseGpuResources } from './releaseGpu';
import { PostFx, type PostOverlay } from './post/postFx';
import { canDrawWarming, drawWarming, pipelinesBuilt, pipelinesPending } from './pipelineWarmup';
import { revealEverything } from './prewarm';
import { gradeFor } from './post/grade';
import { isPhone, paintedGroundFor, presetFor, QUALITY, requestedGround, type QualityPreset } from './quality';
import { RiverRibbons } from './rivers';
import { RoadRibbons } from './roadRibbons';
import { Sea } from './sea';
import { skyRadiance, SkyDome, type SkyParams } from './sky';
import { buildFeatureMask, type FeatureMask } from './terrain/featureMask';
import { PALETTES } from './terrain/terrainMaterial';
import { createTerrainNodeMaterial, type TerrainNodeMaterial } from './terrain/terrainNodeMaterial';
import { createDetailTexture } from './terrain/detailTexture';
import { TerrainSystem } from './terrain/terrainSystem';
import { LIGHT_BACK, keptShadowFar, nearShadowFar } from './farShadowPlan';
import { goldenLight, SunShadows } from './sunShadows';
import { TownLayer } from './towns';
import { HedgeLayer } from './hedgerows';
import { TreeLayer } from './trees';
import { setTreeSun } from './treeShapes';
import { terrainHeightAt } from '../world/terrain';

export interface WorldRendererOptions {
  quality: GraphicsQuality;
  date: string;
}

export interface WorldRendererStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  terrainChunks: number;
  terrainPending: number;
  particles: number;
  cpu: Record<string, number>;
  trees?: Record<string, number>;
  /** Which of WebGPURenderer's backends drew: native WebGPU, or the WebGL 2 fallback. */
  backend: RendererBackend;
  depth: DepthMode;
}

const DEFAULT_WEATHER: Weather = {
  cloudCover: 0.35,
  cloudBaseM: 1500,
  cloudTopM: 2300,
  wind: [4, 0, 1],
  visibilityM: 30_000,
  turbulence: 0.2,
};

/**
 * How far a surface must be behind another to be in its shadow, in meters. Three wants a share of the
 * shadow camera's range, which grows with altitude. It must stay well below the gap between two wings.
 */
const SHADOW_BIAS_M = 0.1;

/** No in-cloud whiteout (made once: the frame loop reads it every frame). */
const NO_WHITE_OUT = { density: 0, colorShare: 0 } as const;

export class WorldRendererImpl implements WorldRenderer {
  readonly scene = new Scene();
  readonly renderer: WebGPURenderer;
  readonly backend: RendererBackend;
  readonly quality: QualityPreset;
  readonly sun = new DirectionalLight(0xffffff, 3);
  readonly sunDirection = new Vector3(0, 1, 0);
  /** Recommended camera clip planes for this renderer. */
  readonly near = 0.2;
  readonly far: number;

  private readonly sky = new SkyDome();
  private readonly terrain: TerrainSystem;
  private readonly terrainMaterial: TerrainNodeMaterial;
  private readonly grainTexture: Texture;
  private readonly sea = new Sea();
  private readonly towns: TownLayer;
  private readonly trees: TreeLayer;
  private readonly hedges: HedgeLayer;
  private readonly aerodromes: AerodromeLayer;
  private readonly clouds: CloudLayer;
  private readonly cloudShadows = new CloudShadows();
  /** The near and far shadow maps (sunShadows.ts), or null on presets without shadows. */
  readonly sunShadows: SunShadows | null;
  private readonly rivers: RiverRibbons;
  private readonly roads: RoadRibbons;
  private readonly tmpColor = new Color();
  /** Smoothed CPU ms per subsystem update (diagnostics). */
  readonly timings: Record<string, number> = {};
  readonly effects: EffectsSystem;
  private readonly pmrem: PMREMGenerator;
  private envTarget: CubeRenderTarget | null = null;
  /** True once the device or context is lost. */
  get lost(): boolean {
    return this.deviceLost;
  }
  /** Set when the device or context is lost; nothing is drawn after that (see onDeviceLost). */
  private deviceLost = false;
  /** Set first thing in dispose(); nothing is drawn after that. */
  private disposed = false;
  /** Resolves once the world is disposed or its device lost: every wait of a loading screen ends there. */
  private readonly ended: Promise<void>;
  private end: () => void = () => {};
  /** Disposed or lost: what runs after a wait must stop. */
  private get gone(): boolean {
    return this.disposed || this.deviceLost;
  }
  /**
   * From whenReady() until it ends, and in prewarm()'s drawings but the last, drawings are warm-up drawings (pipelineWarmup.ts): every new pipeline
   * is built in parallel, and what would need one still compiling is left out of that drawing.
   */
  private warming = false;
  /** The environment map's first drawing asks for its pipelines (pipelineWarmup.ts); this resolves once it is drawn with them. */
  private envBuilt: Promise<void> | null = null;
  private envPending = false;
  /** The sunlight the environment map shows: a drawing put off until its pipelines are built uses the latest. */
  private envSunlight = 0;
  /** How the environment map's deferred drawing failed, for prewarm() to throw once. */
  private envError: { error: unknown } | null = null;
  /** Likewise the painted ground's first paint: null until then, true once its pipeline is built and everything repainted. */
  private paintWarm: Promise<void> | true | null = null;
  /** Called once when the graphics device or context is lost (flights end or recover on it). */
  onDeviceLost: ((message: string) => void) | null = null;
  private mask: FeatureMask;
  private date: string;
  private weather: Weather = DEFAULT_WEATHER;
  private readonly balloonVisuals = new Map<number, Group>();
  private time = 0;
  private frameTimes: number[] = [];
  private lastFrame = performance.now();
  private readonly skyParams: SkyParams = {
    sunDirection: new Vector3(0, 1, 0),
    turbidity: 4,
    rayleigh: 1.5,
    mieCoefficient: 0.005,
    mieDirectionalG: 0.8,
    overcast: 0,
  };
  private readonly fogDisplay = new Color();
  /**
   * Drawn over the scene with its own camera and depth, before the post effects (Airfield Defense's guns).
   */
  overlay: PostOverlay | null = null;
  /** Post effects (post/postFx.ts), or null on presets without them. */
  readonly post: PostFx | null;
  /** Draws every frame: the post effects, or on Low only tone mapping with an opaque result. */
  private readonly output: PostFx;

  /** Use createWorldRenderer(): the renderer must have finished `init()`. */
  constructor(renderer: WebGPURenderer, opts: WorldRendererOptions) {
    this.quality = presetFor(QUALITY[opts.quality]);
    // Before anything is built: this renderer's shaders read the volumetric clouds only where it draws them.
    markVolumetricShaders(renderer, this.quality.volumetricClouds !== null);
    this.far = this.quality.farPlane;
    this.date = opts.date;
    this.renderer = renderer;
    this.backend = backendOf(renderer);
    this.ended = new Promise((resolve) => (this.end = resolve));
    renderer.onDeviceLost = (info) => {
      if (this.deviceLost) return;
      this.deviceLost = true;
      this.end();
      console.warn(`[render] ${info.api} device lost: ${info.message}`);
      this.onDeviceLost?.(info.message);
    };
    void this.craterGrids.ensure(this.date); // whenReady() waits for it.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality.pixelRatioCap));
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.shadowMap.enabled = this.quality.shadows;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.pmrem = new PMREMGenerator(this.renderer);
    // Post passes are extra render calls: count the whole frame, reset in render().
    this.renderer.info.autoReset = false;
    this.output = new PostFx({
      effects: this.quality.postFx,
      bloom: this.quality.bloom,
      bloomStrength: 0.32,
      bloomThreshold: 0.86,
      vignette: 0.22,
      grain: 0.018,
    });
    this.post = this.quality.postFx ? this.output : null;
    // Clear to transparent: an overlay pass is laid over the scene by its alpha. The canvas itself is opaque.
    this.renderer.setClearColor(0x000000, 0);

    this.scene.add(this.sky);
    this.scene.fog = new FogExp2(0xb0b8c0, 0.00005);
    // Haze for every material with fog on (haze.ts); scene.fog above keeps the values.
    (this.scene as Scene & { fogNode?: Node }).fogNode = hazeFogNode();

    // Sun (+ shadows following the camera).
    this.sun.castShadow = this.quality.shadows;
    this.sun.shadow.mapSize.set(this.quality.shadowMapSize, this.quality.shadowMapSize);
    const sc = this.sun.shadow.camera;
    sc.left = -220;
    sc.right = 220;
    sc.top = 220;
    sc.bottom = -220;
    sc.near = 10;
    sc.far = 4000;
    this.sun.shadow.bias = -SHADOW_BIAS_M / (sc.far - sc.near);
    this.sun.shadow.normalBias = 0.6;
    this.scene.add(this.sun, this.sun.target);

    this.mask = buildFeatureMask(this.date, this.quality.maskResolution);
    this.grainTexture = createDetailTexture(Math.min(8, this.renderer.getMaxAnisotropy()));
    const painted = paintedGroundFor(this.quality, requestedGround(), isPhone());
    this.terrainMaterial = createTerrainNodeMaterial({
      mask: this.mask.texture,
      maskRect: this.mask.rect,
      grain: this.grainTexture,
      ground: painted ? 'painted' : 'computed',
      rich: this.quality.richGround,
      ...(painted ? { painted } : {}),
    });
    // Cloud shadows dim only the sun's own light, on every lit material (cloudShadowNodes.ts). With volumetric
    // clouds they are drawn from the clouds' own density.
    if (this.quality.volumetricClouds) this.cloudShadows.useGpu(SHADOW_N);
    shadeSunlight(this.sun, this.cloudShadows.uniforms);
    this.terrain = new TerrainSystem(this.terrainMaterial.material, this.date, {
      maxLevel: this.quality.terrainMaxLevel,
      splitFactor: this.quality.terrainSplit,
      maxCached: this.quality.terrainCache,
      workers: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2)),
      farDistance: this.far * 1.1,
    });
    this.scene.add(this.terrain.group);
    this.scene.add(this.sea.mesh);

    this.roads = new RoadRibbons();
    this.scene.add(this.roads.group);
    this.rivers = new RiverRibbons();
    this.scene.add(this.rivers.group);
    this.towns = new TownLayer(this.date, this.quality);
    this.scene.add(this.towns.group);
    this.trees = new TreeLayer(this.date, this.quality);
    this.scene.add(this.trees.group);
    this.hedges = new HedgeLayer(this.date, this.quality);
    this.scene.add(this.hedges.group);
    this.aerodromes = new AerodromeLayer(this.date);
    this.scene.add(this.aerodromes.group);
    this.clouds = new CloudLayer(this.quality, applyHazeAlong, cloudShadowNode(this.cloudShadows.uniforms), this.cloudShadows);
    this.scene.add(this.clouds.group);
    this.effects = new EffectsSystem(this.quality.maxParticles, (x, z) => this.sideOfGround(x, z), {
      fireLights: this.quality.fireLights,
      simple: this.quality.fireLights === 0,
    });
    this.scene.add(this.effects.group);
    if (this.quality.shadows) {
      this.sunShadows = new SunShadows(this.sun, this.quality.farShadow, { sceneryInFarOnly: isPhone() });
      this.sunShadows.addStill(this.trees.group, 'all');
      this.sunShadows.addStill(this.towns.group, 'flagged');
      this.sunShadows.addStill(this.hedges.group, 'all');
      this.sunShadows.addStill(this.aerodromes.group, 'flagged', true);
    } else this.sunShadows = null;
    // Fire lights sit outside the effects group: hiding the effects must not change the lights every material is built with.
    this.scene.add(this.effects.fireLights.group);

    this.setEnvironment(this.date, 'morning', DEFAULT_WEATHER);
    if (import.meta.env?.DEV) (globalThis as unknown as { __rb2render?: WorldRendererImpl }).__rb2render = this;
  }

  private sideOfGround: (x: number, z: number) => Side = () => 'allied';

  setEnvironment(date: string, timeOfDay: TimeOfDay, weather: Weather): void {
    const dateChanged = date !== this.date;
    this.date = date;
    this.weather = weather;
    const atm = atmosphereFor(date, timeOfDay, weather, this.renderer.toneMappingExposure, this.quality.volumetricClouds !== null);
    const { overcast, warm } = atm;
    this.sunDirection.copy(atm.sunDirection);
    this.sunShadows?.setSun(this.sunDirection);
    this.sunShadows?.setOvercast(overcast);
    const p = this.skyParams;
    Object.assign(p, atm.sky, { sunDirection: p.sunDirection.copy(atm.sunDirection) });
    this.sky.setParams(p);

    // Fog colour: the sky just above the horizon, averaged around the compass, display space.
    this.fogDisplay.setRGB(...atm.fogDisplay);
    const fog = this.scene.fog as FogExp2;
    // three encodes fog.color (linear) to the output space before mixing; our display-space value must be decoded.
    fog.color.setRGB(this.fogDisplay.r, this.fogDisplay.g, this.fogDisplay.b, SRGBColorSpace);
    fog.density = 2.0 / Math.max(2000, weather.visibilityM);
    this.sky.material.uniforms.hazeBand.value = atm.hazeBand;

    // Sun light: warm and weak near the horizon, dimmed by overcast.
    const el = Math.max(0, atm.elevationDeg);
    this.sun.color.setRGB(...atm.sunColor);
    // The sun's own light before the low-sun boost of the shadowed presets (goldenLight), which only the ground needs.
    const sunlight = atm.sunIntensity;
    const golden = this.sunShadows ? goldenLight(el) : { sun: 1, sky: 1 };
    this.sun.intensity = sunlight * golden.sun;

    const own = this.sharedOwn;
    // The clear air in front of a distant cloud (the volumetric clouds fade into the sky behind by it).
    own.airRayleigh = atm.airRayleigh;
    own.airMie = atm.airMie;
    // Haze toward the sun: forward scattering, weaker under cloud; shafts deeper at low sun (volumetric presets).
    own.sunGlow.setRGB(...atm.sunGlow);
    own.shaftDepth = this.quality.volumetricClouds ? (0.09 + 0.2 * warm) * (1 - overcast) : 0;
    this.syncHaze(); // the picture of the sky below (renderEnvironment) reads it

    // High thin cloud, lit like the sky around it.
    {
      const zen: [number, number, number] = [0, 0, 0];
      skyRadiance(new Vector3(0, 1, 0), p, zen);
      const sunLit = new Color(this.sun.color.r, this.sun.color.g, this.sun.color.b).multiplyScalar(sunlight / (1 - 0.75 * overcast));
      this.sky.setHighCloud(cirrusFor(date, weather), this.sunDirection, sunLit, new Color(zen[0], zen[1], zen[2]).multiplyScalar(1.3));
    }

    // Image-based ambient from the sky.
    this.renderEnvironment(sunlight);
    this.scene.environmentIntensity = (0.65 * (1 - 0.3 * overcast) + 0.15) * golden.sky;

    // Season palette.
    this.terrainMaterial.setPalette(PALETTES[seasonOf(date).name]);
    const ground = groundStateFor(date, timeOfDay, weather);
    this.terrainMaterial.setGround(ground, this.sunDirection);
    own.roofSnow = this.quality.richGround ? Math.min(1, ground.snow * 1.2) * (1 - 0.6 * ground.thaw) : 0;
    this.applySharedUniforms();
    this.aerodromes.setSnow(this.quality.richGround ? Math.min(1, ground.snow * 1.4) * (1 - 0.7 * ground.thaw) : 0);
    this.aerodromes.setGrassColor(PALETTES[seasonOf(date).name].pasture);

    if (dateChanged) {
      void this.craterGrids.ensure(date);
      this.terrain.setDate(date);
      this.mask.texture.dispose();
      this.mask = buildFeatureMask(date, this.quality.maskResolution);
      this.terrainMaterial.setMask(this.mask.texture, this.mask.rect);
      this.towns.setDate(date);
      this.trees.setDate(date);
      this.hedges.setDate(date);
      this.aerodromes.setDate(date);
    }
    this.trees.setSeason(seasonOf(date).name);
    this.hedges.setSeason(seasonOf(date).name);
    this.clouds.setWeather(weather, this.sunDirection, overcast, {
      // Sunlight above the clouds: the overcast's dimming of the ground's sun is the clouds' own doing there.
      sun: new Vector3(this.sun.color.r, this.sun.color.g, this.sun.color.b).multiplyScalar(sunlight / (1 - 0.75 * overcast)),
      sky: p,
      ground: (({ r, g, b }) => new Vector3(r, g, b).multiplyScalar(0.6))(new Color(PALETTES[seasonOf(date).name].pasture)),
    });
    this.cloudShadows.setWeather(weather, this.sunDirection, overcast);
    this.effects.setWind(weather.wind);
    this.effects.setDate(date);
    const lightK = Math.min(1, 0.35 + sunlight / 3);
    this.effects.setFog(fog.density, new Color(lightK, lightK * (1 - 0.1 * warm), lightK * (1 - 0.2 * warm)));
    // Smoke is lit by the sun from its real direction, by the sky above and the ground below (effects/particles.ts).
    const h = own.haze;
    const hg = (h.r + h.g + h.b) / 3;
    const sky = new Color(hg + (h.r - hg) * 0.5, hg + (h.g - hg) * 0.5, hg + (h.b - hg) * 0.5)
      .multiplyScalar(0.8)
      .multiplyScalar(this.scene.environmentIntensity);
    const fromBelow = new Color(h.r * 0.26, h.g * 0.24, h.b * 0.19).multiplyScalar(this.scene.environmentIntensity);
    this.effects.setLighting(
      this.sunDirection,
      this.sun.color.clone().multiplyScalar(sunlight * (0.6 + 0.4 * golden.sun) * 0.34),
      sky,
      fromBelow,
    );
    if (this.post) Object.assign(this.post.grade, gradeFor(atm.elevationDeg, overcast, weather.visibilityM));
  }

  /** The environment map, lit by `sunlight` (before the low-sun boost of the shadowed presets, goldenLight). */
  private renderEnvironment(sunlight: number): void {
    this.envSunlight = sunlight;
    if (this.envPending) return; // drawn once its pipelines are built, as the environment is then
    if (this.envBuilt) return this.drawEnvironment();
    const built = this.drawWarming(() => this.drawEnvironment());
    if (!built) {
      this.envBuilt = Promise.resolve();
      return;
    }
    this.envPending = true;
    this.envBuilt = built
      .then(() => {
        this.envPending = false;
        if (!this.gone) this.drawEnvironment();
      })
      .catch((error: unknown) => {
        this.envError = { error }; // for whoever loads (prewarm()), not an unhandled rejection
      });
  }

  /**
   * Whether loading screens build pipelines in parallel (pipelineWarmup.ts): on WebGPU, but not on a phone. The owner's
   * iPhone failed to finish loading that way twice in five tries, and it hardly loaded faster (D-156). Decided at the
   * first drawing and kept: a tablet that gains a trackpad while loading must not change ways halfway.
   */
  private get inParallel(): boolean {
    return (this.parallel ??= this.backend === 'webgpu' && !isPhone());
  }
  private parallel: boolean | null = null;

  /**
   * A warm-up drawing (pipelineWarmup.ts) where pipelines are built in parallel; null when it drew as usual. The fallback draws as before:
   * three checks a WebGL program compiled in parallel once an animation frame until it is done, and for good when it
   * was deleted meanwhile (an object disposed while loading), which throws once the context is lost.
   */
  private drawWarming(draw: () => void): Promise<number> | null {
    if (this.inParallel) return drawWarming(this.renderer, draw);
    draw();
    return null;
  }

  private drawEnvironment(): void {
    this.applySharedUniforms(); // the sky reads them, and another renderer may have written its own meanwhile
    const envScene = new Scene();
    const u = this.sky.material.uniforms;
    const prevHaze = (u.hazeColor.value as Color).clone();
    // Below the horizon in the env map: a dim, linear ground colour.
    (u.hazeColor.value as Color).setRGB(0.12, 0.13, 0.1).multiplyScalar(Math.max(0.15, this.envSunlight / 3));
    u.sunDisc.value = 0;
    const at = this.sky.position.clone(); // around the camera (update()), as the next drawing needs it
    envScene.add(this.sky);
    this.sky.position.set(0, 0, 0);
    const prev = this.envTarget;
    this.envTarget = this.pmrem.fromScene(envScene, 0, 1, 3000, prev ? { renderTarget: prev } : {});
    this.scene.environment = this.envTarget.texture;
    u.sunDisc.value = 1;
    (u.hazeColor.value as Color).copy(prevHaze);
    this.sky.position.copy(at);
    this.scene.add(this.sky);
  }

  update(
    dt: number,
    camera: Camera,
    world: WorldQuery,
    bullets: readonly BulletView[],
    bombs?: readonly BombView[],
    cameraMoved = false,
  ): void {
    this.debugCameraHook?.(camera);
    this.lastCamera = camera;
    camera.updateMatrixWorld();
    this.time += dt;
    this.sideOfGround = (x, z) => world.sideOfFrontAt(x, z);
    const cam = camera.getWorldPosition(new Vector3());
    this.sky.position.copy(cam);
    this.sky.setTime(world.time);
    const T = (k: string, f: () => void) => {
      const t0 = performance.now();
      f();
      const ms = performance.now() - t0;
      this.lastCpu[k] = ms;
      this.timings[k] = (this.timings[k] ?? 0) * 0.9 + ms * 0.1;
    };
    T('terrain', () => this.terrain.update(camera));
    this.sea.update(dt, camera);
    this.terrainMaterial.update(this.time, camera, this.renderer.domElement.height);
    // The near shadow map follows the camera in whole texels; the far one is placed when it is due (sunShadows.ts).
    const groundY = Math.max(0, terrainHeightAt(cam.x, cam.z));
    if (this.sunShadows) this.sunShadows.update(cam, groundY);
    else {
      this.sun.position.copy(cam).addScaledVector(this.sunDirection, LIGHT_BACK);
      this.sun.target.position.copy(cam);
      this.sun.target.updateMatrixWorld();
    }
    // The shadow box must reach the ground down the sun's ray from the camera: with a reversed depth
    // buffer, fragments beyond the shadow camera's far plane read as shadowed.
    {
      const sc = this.sun.shadow.camera;
      const far = keptShadowFar(sc.far, nearShadowFar(cam.y, this.sunDirection.y));
      if (far !== sc.far) {
        sc.far = far;
        sc.updateProjectionMatrix();
        this.sun.shadow.bias = -SHADOW_BIAS_M / (sc.far - sc.near);
      }
    }
    T('towns', () => this.towns.update(cam));
    T('trees', () => this.trees.update(cam));
    T('hedges', () => this.hedges.update(cam));
    T('rivers', () => this.rivers.update(cam));
    T('roads', () => this.roads.update(cam));
    this.aerodromes.update(dt, this.weather);
    T('clouds', () => {
      this.clouds.update(dt, camera, world.time);
      this.cloudShadows.update(cam, world.time);
    });
    T('effects', () => this.effects.update(dt, camera, world, bullets, bombs, cameraMoved));
    this.syncBalloons(world, dt);
    // In-cloud whiteout: thicken fog when the camera is inside a cloud (the billboard clouds; the march draws its own,
    // and asks the density itself). Out of cloud, nothing to ask or make.
    const inside = this.quality.volumetricClouds !== null ? 0 : this.clouds.densityAt(cam);
    const white = inside > 0 ? inCloudWhiteOut(inside, false) : NO_WHITE_OUT;
    const fog = this.scene.fog as FogExp2;
    const base = 2.0 / Math.max(2000, this.weather.visibilityM);
    fog.density = base + white.density;
    this.sharedOwn.whiteOut = white.density;
    this.tmpColor.copy(this.fogDisplay).lerp(this.clouds.insideColor, white.colorShare);
    fog.color.setRGB(this.tmpColor.r, this.tmpColor.g, this.tmpColor.b, SRGBColorSpace);
    this.syncHaze(this.tmpColor);
  }

  private readonly hazeDisplay = new Color(-1, -1, -1);
  /** This renderer's values of the module-level uniforms every world renderer shares (applySharedUniforms). */
  private readonly sharedOwn = {
    roofSnow: 0,
    density: 0,
    /** The haze's linear color. */
    haze: new Color(),
    whiteOut: 0,
    sunGlow: new Color(0, 0, 0),
    shaftDepth: 0,
    airRayleigh: 0,
    airMie: 0,
  };
  /**
   * Set haze.ts's uniforms: scene.fog's density, and the linear color that tone-maps to `display` (today's fog
   * color was a display value, mixed in after tone mapping). scene.fog keeps the display color sRGB-decoded.
   */
  private syncHaze(display: Color = this.fogDisplay): void {
    // scene.fog's density, the white-out inside a billboard cloud included, as a425434 had it: its flat haze reads only
    // this (haze.ts `hazeFogNode`). The volumetric presets have no white-out, and their haze, which thins with height,
    // would read it as hazeLocalDensity, which doesn't.
    this.sharedOwn.density = (this.scene.fog as FogExp2).density;
    if (!display.equals(this.hazeDisplay)) {
      this.hazeDisplay.copy(display);
      const lin = displayToLinear([display.r, display.g, display.b], this.renderer.toneMappingExposure);
      this.sharedOwn.haze.setRGB(lin[0], lin[1], lin[2]);
    }
    this.applySharedUniforms();
  }

  /**
   * Write this renderer's snow, haze and sun into the module-level uniforms (facades.ts, haze.ts, treeShapes.ts), before each drawing:
   * another renderer may have written its own since, such as one a recovery started too late and threw away
   * (rendererRecovery.ts), and a value written once would stay in this one's picture.
   */
  private applySharedUniforms(): void {
    const own = this.sharedOwn;
    roofSnow.value = own.roofSnow;
    hazeDensity.value = own.density;
    hazeColor.value.copy(own.haze);
    hazeLocalDensity.value = own.whiteOut;
    hazeSunDir.value.copy(this.sunDirection);
    hazeSunGlow.value.copy(own.sunGlow);
    hazeShaftDepth.value = own.shaftDepth;
    hazeAirRayleigh.value = own.airRayleigh;
    hazeAirMie.value = own.airMie;
    // Leaves lit from behind glow in the sun's light.
    setTreeSun(this.sunDirection, this.sun.color, this.sun.intensity);
  }

  private syncBalloons(world: WorldQuery, dt: number): void {
    for (const b of world.balloons) {
      const v = this.balloonVisuals.get(b.id);
      if (!v) continue;
      // Mission time: a replay jumps back in it, and a burning balloon or a parachute must follow.
      syncBalloonVisual(v, b, world.time, world.groundHeightAt(b.anchor.x, b.anchor.z));
      const burn = balloonBurnState(v);
      if (burn && v.visible) this.effects.balloonFire(burn.pos, burn.intensity, dt);
    }
  }

  handleEvent(e: GameEvent): void {
    this.effects.handleEvent(e);
  }

  clearEffects(keepCraters = false): void {
    this.effects.clear(keepCraters);
  }

  setTimeScale(scale: number): void {
    this.effects.setTimeScale(scale);
  }

  /** Dev/QA: called with the game camera just before rendering (screenshot rigs). */
  private readonly craterGrids = new CraterGridLoader();
  /** The camera of the last update(), for painting the ground behind the loading screen. */
  private lastCamera: Camera | null = null;
  /** Raw CPU ms per subsystem for the most recent frame (hitch diagnosis). */
  readonly lastCpu: Record<string, number> = {};
  debugCameraHook: ((camera: Camera) => void) | null = null;

  render(camera: Camera): void {
    this.debugCameraHook?.(camera);
    const now = performance.now();
    this.frameTimes.push(now - this.lastFrame);
    if (this.frameTimes.length > 120) this.frameTimes.shift();
    this.lastFrame = now;
    if (camera instanceof PerspectiveCamera && (camera.far !== this.far || camera.near > 1)) {
      // Keep clip planes sane for the world scale.
      camera.far = this.far;
      camera.updateProjectionMatrix();
    }
    if (this.gone) return;
    const t0 = performance.now();
    this.renderer.info.reset();
    this.applySharedUniforms();
    const dt = Math.min(0.1, this.frameTimes[this.frameTimes.length - 1] / 1000);
    // The painted ground first (paintedGround.ts): the strips that came into range, then stale land use within a budget.
    if (this.terrainMaterial.painted) {
      const p0 = performance.now();
      this.paint(camera);
      this.lastCpu.paint = performance.now() - p0;
      this.timings.paint = (this.timings.paint ?? 0) * 0.9 + this.lastCpu.paint * 0.1;
    }
    this.output.overlay = this.overlay;
    if (this.warming) this.drawFrameWarming(camera, dt);
    else this.drawFrame(camera, dt);
    this.lastCpu.render = performance.now() - t0;
    this.timings.render = (this.timings.render ?? 0) * 0.9 + this.lastCpu.render * 0.1;
  }

  private drawFrame(camera: Camera, dt: number): void {
    this.clouds.prepare(this.renderer, camera);
    this.output.render(this.renderer, this.scene, camera, dt);
  }

  /** On its own, so that render() holds no closure and a flight's frames allocate nothing for one. */
  private drawFrameWarming(camera: Camera, dt: number): void {
    void this.drawWarming(() => this.drawFrame(camera, dt));
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
  }

  createBalloonVisual(b: BalloonEntity): Object3D {
    const v = createBalloonVisual(b);
    this.balloonVisuals.set(b.id, v);
    return v;
  }

  createGroundTargetVisual(type: GroundTargetType, side: Side): Object3D {
    return createGroundTargetVisual(type, side);
  }

  setGroundTargetDestroyed(obj: Object3D): void {
    setGroundTargetDestroyed(obj);
  }

  /**
   * Resolves once terrain, near trees, the town tiles within `townDetailDistance` and the near hedgerow cells
   * around the camera have streamed in, or when disposed (loading screens keep calling update()). Farther town
   * tiles and hedges follow in the first seconds of flight, nearest first.
   */
  async whenReady(): Promise<void> {
    this.warming = true;
    try {
      await this.streamedIn();
    } finally {
      this.warming = false;
    }
  }

  private async streamedIn(): Promise<void> {
    await this.terrain.whenReady();
    await this.craterGrids.whenReady();
    await this.clouds.ready;
    await new Promise<void>((resolve) => {
      const t0 = performance.now();
      const check = () => {
        const ready = this.trees.pendingCount === 0 && this.towns.nearPendingCount === 0 && this.hedges.nearPendingCount === 0;
        if (ready || this.gone || performance.now() - t0 > 8000) resolve();
        else setTimeout(check, 40);
      };
      check();
    });
    // Behind the loading screen: paint the ground whole around the camera the flight starts with.
    const cam = this.lastCamera;
    if (cam && !this.gone) {
      cam.updateMatrixWorld();
      await this.paintWhole(cam);
    }
    // And the far shadow map, with all that streamed in.
    this.sunShadows?.drawFarNow();
  }

  /** Paint all the ground that is due around `camera`, its pipeline first (see paint()). */
  private async paintWhole(camera: Camera): Promise<void> {
    const painted = this.terrainMaterial.painted;
    for (let i = 0; painted && i < 24 && !painted.idle && !this.gone; i++) {
      this.applySharedUniforms(); // another renderer may have written its own while this one waited
      this.paint(camera, Infinity);
      if (this.paintWarm instanceof Promise) await Promise.race([this.paintWarm, this.ended]);
    }
  }

  /**
   * Paint the ground that is due (paintedGround.ts). The first paint only asks for its pipeline, in parallel
   * (pipelineWarmup.ts); once that is built, everything is painted again, and until then nothing is.
   */
  private paint(camera: Camera, budget?: number): void {
    const painted = this.terrainMaterial.painted;
    if (!painted || this.paintWarm instanceof Promise) return;
    if (this.paintWarm === true) return painted.update(this.renderer, camera, this.terrain.group, budget);
    const built = this.drawWarming(() => painted.update(this.renderer, camera, this.terrain.group, budget));
    if (!built) {
      this.paintWarm = true; // painted as usual
      return;
    }
    this.paintWarm = built.then((asked) => {
      // None asked for: what it painted stands, and the next paint is a warm-up paint again.
      if (asked === 0) return void (this.paintWarm = null);
      this.paintWarm = true;
      if (!this.gone) painted.reset(); // what it painted meanwhile was left out
    });
  }

  /**
   * Build every pipeline and upload every buffer of everything now in `scene` (and the overlay), hidden or not,
   * and wait for the graphics card to finish, so nothing is compiled in flight (loading screens call it last; see
   * prewarm.ts). It draws through render(), so what it builds is what the flight uses: the same post pass
   * target and sample count, the same lights and shadow map, the glow's passes and the pass to the canvas. On WebGPU
   * the first drawing is a warm-up drawing (pipelineWarmup.ts), which asks for all of those at once, to be built in
   * parallel. Once they are built it draws again, until a drawing finds nothing left to build: terrain that comes
   * meanwhile (after a hidden tab, or from a slow worker) brings pipelines of its own. The fallback and phones compile the scene
   * pass first, in parallel where the browser can (KHR_parallel_shader_compile; drawWarming() says why no more than
   * that), then draws.
   */
  async prewarm(camera: Camera): Promise<void> {
    if (this.gone) return;
    const warmUp = this.inParallel && canDrawWarming(this.renderer);
    let whole = false; // the last drawing had every pipeline, over ground painted whole
    const undo = revealEverything(this.scene, this.terrain.group);
    const undoOverlay = this.overlay ? revealEverything(this.overlay.scene, null) : () => {};
    try {
      this.output.overlay = this.overlay;
      // Never more than a few rounds; the limit is for a three that asks for the same pipeline in every drawing.
      for (let i = 0; warmUp && i < 10 && !this.gone; i++) {
        // The terrain this camera sees: chunks that came since the last drawing are drawn and painted now.
        this.terrain.update(camera);
        // And the far shadow map, which a drawing with pipelines missing leaves incomplete and doesn't draw again.
        this.sunShadows?.drawFarNow();
        // The same goes for the clouds' shadows on the ground and for the cloud they keep from frame to frame.
        this.clouds.drawAfresh();
        this.warming = true;
        try {
          this.render(camera);
        } finally {
          this.warming = false;
        }
        whole = !pipelinesPending(this.renderer) && !this.envPending && (this.terrainMaterial.painted?.idle ?? true);
        if (whole) break;
        // Also those that loading-screen drawings asked for, however long they take, as compileAsync did.
        await Promise.race([Promise.all([pipelinesBuilt(this.renderer), this.envBuilt, this.paintWarm]), this.ended]);
        await this.paintWhole(camera);
      }
      if (this.envError) {
        const { error } = this.envError;
        this.envError = null;
        throw error;
      }
      if (!warmUp) await this.output.compile(this.renderer, this.scene, camera); // the fallback, a phone, or three changed: the scene pass at least
      if (!whole && !this.gone) {
        this.sunShadows?.drawFarNow(); // its pipelines are built here too
        this.render(camera);
      }
    } finally {
      undoOverlay();
      undo();
    }
    if (this.gone) return;
    // What was revealed was drawn into the far map too: draw it again as the flight sees it.
    this.sunShadows?.drawFarNow();
    this.render(camera); // never leave that frame on the screen
    await waitForGpu(this.renderer);
  }

  get info(): RendererInfo {
    return { backend: this.backend, depth: depthModeOf(this.renderer) };
  }

  stats(): WorldRendererStats {
    const avg = this.frameTimes.length ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length : 16.7;
    const info = this.renderer.info.render;
    return {
      fps: 1000 / avg,
      frameMs: avg,
      drawCalls: drawCalls(this.renderer),
      triangles: info.triangles,
      terrainChunks: this.terrain.drawnCount,
      terrainPending: this.terrain.pendingCount,
      particles: this.effects.activeCount,
      cpu: Object.fromEntries(Object.entries(this.timings).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      trees: {
        ...this.trees.takePerf(),
        ...this.hedges.takePerf(),
        townBuildMax: this.towns.buildMaxMs,
        frameMax: this.frameTimes.length ? Math.max(...this.frameTimes) : 0,
      },
      backend: this.backend,
      depth: depthModeOf(this.renderer),
    };
  }

  dispose(): void {
    this.disposed = true; // before anything is released: what waits must not draw again
    this.end();
    forgetVolumetricShaders(this.renderer);
    // Dev QA hook: don't let it pin a finished flight's renderer (and its GL context).
    const g = globalThis as unknown as { __rb2render?: WorldRendererImpl };
    if (g.__rb2render === this) g.__rb2render = undefined;
    // First, so shared/cached resources drop this renderer's dispose listeners (releaseGpu.ts).
    releaseGpuResources(this.scene);
    this.craterGrids.dispose();
    this.terrain.dispose();
    this.trees.dispose();
    this.hedges.dispose();
    this.towns.dispose();
    this.envTarget?.dispose();
    this.pmrem.dispose();
    this.output.dispose();
    this.terrainMaterial.painted?.dispose();
    this.mask.texture.dispose();
    this.grainTexture.dispose();
    this.effects.dispose();
    this.clouds.dispose();
    this.cloudShadows.dispose();
    this.sunShadows?.dispose();
    this.renderer.onDeviceLost = () => {};
    releaseRenderer(this.renderer);
  }
}

/** Start a renderer on `canvas` and build the world on it; rejects if the renderer can't start. */
export async function createWorldRenderer(canvas: HTMLCanvasElement, opts: WorldRendererOptions): Promise<WorldRendererImpl> {
  const renderer = await createGpuRenderer(canvas, { antialias: QUALITY[opts.quality].antialias });
  try {
    return new WorldRendererImpl(renderer, opts);
  } catch (e) {
    releaseRenderer(renderer);
    throw e;
  }
}
