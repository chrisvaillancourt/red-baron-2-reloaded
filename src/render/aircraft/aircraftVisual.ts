/**
 * AircraftVisual implementation (src/core/interfaces.ts): a cloned GLB (or
 * fallback) with per-instance livery materials, propeller + control-surface
 * animation, cockpit gauges, muzzle flashes and damage visuals.
 */
import {
  AdditiveBlending,
  CanvasTexture,
  CircleGeometry,
  Color,
  DataTexture,
  Float32BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Vector3,
  type Camera,
  type Material,
  type Texture,
} from 'three';
import { clamp, float, normalWorld, uniform } from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { logDepthOffset } from '../nodes/shared';
import type { AircraftVisual, AircraftVisualFactory } from '../../core/interfaces';
import type { AircraftEntity, AircraftSpec, CrewStationId, FireArc, GraphicsQuality, Livery } from '../../core/types';
import { crewStations } from '../../data/crew';
import { getStationAim } from '../../sim/combat';
import { gunPitchLimits } from './gunAim';
import { gunFired, type GunLook } from './gunFired';
import { mergeBombStores, showBombs, type BombStoreView } from './bombRacks';
import { propSpinSign, type PropNode } from './propSpin';
import { createGaugeSet, type GaugeKind, type GaugeSet } from './gauges';
import { getLiveryTextures, wingRelief, type LiveryTextures } from './livery';
import { controlSurfaceAngles, metaFromUserData, type AircraftMeta } from './meta';
import { loadTemplate } from './modelLoader';
import { BREAKING_PARTS, separateGauges, takesHoles, zoneOf, type ZoneGroup } from './parts';
import { BOTH_SIDES, DistantAircraft, distantShape, showDetailed, spanPixels, type DistantSource, type Paint } from './distant';
import { createSpotDot } from './spotDot';

// ---------------------------------------------------------------------------
// Shared (non-livery) materials and textures
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Ground bounce: sunlight reflected off the fields onto down-facing surfaces
// (wing undersides seen from the cockpit). The scene's sky environment map is
// dim below the horizon, which left undersides near-black. One shared uniform,
// driven from the scene's sun, feeds every aircraft material.
// ---------------------------------------------------------------------------

const GROUND_BOUNCE = uniform(new Color(0.3, 0.32, 0.26));
/** Irradiance from the sunlit fields below: full on a face looking straight down, none on one looking up. */
const GROUND_BOUNCE_IRRADIANCE = GROUND_BOUNCE.mul(clamp(float(0.5).sub(normalWorld.y.mul(0.5)), 0, 1));
const GROUND_ALBEDO = new Color(0.2, 0.22, 0.16);
let bounceScene: Object3D | null = null;
let bounceSun: DirectionalLight | null = null;
let bounceStamp = -1;

/**
 * Add the ground bounce to a lit material's indirect light, as today's GLSL added it to `irradiance` after
 * `<lights_fragment_maps>`. Three adds a `lightMapNode` to the same irradiance (an IrradianceNode), so it goes
 * there. A plain three material keeps it: three turns it into a node material by copying every property, and
 * keys its shaders by the nodes set on it (RenderObject.getMaterialCacheKey). `normalWorld` is the shaded normal,
 * bump included, as the GLSL's `normal`. It doesn't depend on the mesh, so merged meshes can use it too.
 */
export function addGroundBounce(m: MeshStandardMaterial): void {
  (m as MeshStandardMaterial & { lightMapNode: Node<'vec3'> | null }).lightMapNode = GROUND_BOUNCE_IRRADIANCE;
}

/** Track the scene's sun (once per frame, shared by all visuals). */
function updateGroundBounce(scene: Object3D | null): void {
  const now = performance.now();
  if (now - bounceStamp < 4 || !scene) return;
  bounceStamp = now;
  if (scene !== bounceScene || !bounceSun || bounceSun.parent !== scene) {
    bounceScene = scene;
    bounceSun = null;
    for (const c of scene.children) if ((c as DirectionalLight).isDirectionalLight) bounceSun = c as DirectionalLight;
  }
  const sun = bounceSun;
  if (!sun) return;
  const dir = _sunDir.copy(sun.position).sub(sun.target.position).normalize();
  const e = sun.intensity * Math.max(0.15, dir.y) + 0.35; // direct + a little skylight on the fields
  GROUND_BOUNCE.value.copy(GROUND_ALBEDO).multiply(sun.color).multiplyScalar(e);
}
const _sunDir = new Vector3();

type SurfaceKind = 'wood' | 'leather' | 'fabric' | 'metal';
const surfaceDetails: Partial<Record<SurfaceKind, Texture>> = {};

/** Linear-data maps: red is relief, green is roughness. Shared across aircraft. */
function surfaceDetail(kind: SurfaceKind): Texture {
  const cached = surfaceDetails[kind];
  if (cached) return cached;
  const size = 128;
  const pixels = new Uint8Array(size * size * 4);
  let seed = 173;
  // Metal: streaks along u, as from a file or emery, each row its own random brightness.
  const streak = new Float32Array(size);
  for (let y = 0; y < size; y++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    streak[y] = seed / 4294967296;
  }
  for (let y = 0; y < size; y++) {
    const weft = kind === 'fabric' ? Math.sin((y * Math.PI) / 2) : 0;
    for (let x = 0; x < size; x++) {
      let relief: number;
      // Wood: the grain runs along u, as in woodTexture.
      if (kind === 'wood') relief = 0.5 + 0.5 * Math.sin(2 * Math.PI * (y / 8 + 0.3 * Math.sin((x * 2 * Math.PI) / size)));
      else if (kind === 'fabric') relief = 0.5 + 0.25 * (Math.sin((x * Math.PI) / 2) + weft);
      else {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        relief = 0.6 * streak[y] + 0.25 * streak[(y + 1) % size] + 0.15 * (seed / 4294967296);
      }
      const i = (y * size + x) * 4;
      pixels[i] = Math.round(255 * relief);
      pixels[i + 1] = Math.round(255 * (0.78 + 0.22 * relief));
      pixels[i + 2] = 0;
      pixels[i + 3] = 255;
    }
  }
  const texture = new DataTexture(pixels, size, size);
  texture.name = `${kind}-surface-detail`;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  const repeat = kind === 'fabric' ? 64 : kind === 'leather' ? 8 : 1;
  texture.repeat.set(repeat, repeat);
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  surfaceDetails[kind] = texture;
  return texture;
}

type SurfaceFinish = 'low' | 'medium' | 'full';
let commonMaterials: Record<string, Material> | null = null;
const materialsByFinish: Partial<Record<SurfaceFinish, Record<string, Material>>> = {};

function sharedMaterials(finish: SurfaceFinish): Record<string, Material> {
  const cached = materialsByFinish[finish];
  if (cached) return cached;
  if (!commonMaterials) {
    commonMaterials = {
      Rubber: new MeshStandardMaterial({ color: 0x151412, roughness: 0.92, name: 'Rubber' }),
      Pilot: new MeshStandardMaterial({ color: 0x4a2f1d, roughness: 0.62, name: 'Pilot' }),
      Skin: new MeshStandardMaterial({ color: 0xc99577, roughness: 0.6, name: 'Skin' }),
      Glass: new MeshStandardMaterial({
        color: 0x9fc7d8,
        roughness: 0.05,
        metalness: 0.3,
        transparent: true,
        opacity: 0.3,
        // Most see-through things are drawn after the windscreen (by render order), and must still show behind it.
        depthWrite: false,
        name: 'Glass',
      }),
      Bomb: new MeshStandardMaterial({ color: 0x55583f, metalness: 0.35, roughness: 0.55, name: 'Bomb' }),
      Gauge: new MeshStandardMaterial({ color: 0xe8e0c8, roughness: 0.4, name: 'Gauge' }),
      Fittings: fittingsMaterial(),
    };
    for (const m of Object.values(commonMaterials)) addGroundBounce(m as MeshStandardMaterial);
  }
  const detail = finish !== 'low';
  const relief = finish === 'full';
  const wood = {
    color: 0xffffff,
    map: woodTexture(),
    metalness: 0,
    roughness: 0.5,
    roughnessMap: detail ? surfaceDetail('wood') : null,
    name: 'Wood',
  };
  const variants = {
    // Gunmetal: moderately metallic so it still reads under a dim sky env map (0.85 went black).
    // Worn steel rather than flat black: a little lighter and smoother, with filed streaks in the roughness.
    Metal: new MeshStandardMaterial({
      color: 0x5b5a55,
      metalness: 0.6,
      roughness: 0.44,
      roughnessMap: detail ? surfaceDetail('metal') : null,
      name: 'Metal',
    }),
    Wood: relief
      ? new MeshPhysicalMaterial({ ...wood, bumpMap: surfaceDetail('wood'), bumpScale: 0.0004, clearcoat: 0.25, clearcoatRoughness: 0.35 })
      : new MeshStandardMaterial(wood),
    Leather: new MeshStandardMaterial({
      color: 0x3a2416,
      roughness: 0.78,
      side: DoubleSide,
      roughnessMap: detail ? surfaceDetail('leather') : null,
      bumpMap: relief ? surfaceDetail('leather') : null,
      bumpScale: 0.0003,
      name: 'Leather',
    }),
    Cloth: new MeshStandardMaterial({
      color: 0xe9e4d6,
      roughness: 0.9,
      roughnessMap: detail ? surfaceDetail('fabric') : null,
      bumpMap: relief ? surfaceDetail('fabric') : null,
      bumpScale: 0.0002,
      name: 'Cloth',
    }),
  };
  for (const m of Object.values(variants)) addGroundBounce(m);
  const materials = { ...commonMaterials, ...variants };
  materialsByFinish[finish] = materials;
  return materials;
}

/**
 * Name plates under the big dials, by nation (rows) and dial (columns), over a strip of plain brass
 * (screw heads, buckles) and plain webbing (belts, shock cord). The generator's FIT_* constants give the
 * same layout (tools/blender/aircraft_gen.py). Canvas uv, v down.
 */
export const FITTINGS_PLATES: Record<string, readonly [string, string, string]> = {
  // Columns: revolution counter, air speed, altimeter.
  germany: ['TOURENZÄHLER', 'FAHRTMESSER', 'HÖHENMESSER'],
  britain: ['REVOLUTIONS', 'AIR SPEED', 'ALTIMETER'],
  france: ['COMPTE-TOURS', 'ANÉMOMÈTRE', 'ALTIMÈTRE'],
  usa: ['TACHOMETER', 'AIR SPEED', 'ALTIMETER'],
};

function fittingsMaterial(): MeshStandardMaterial {
  const W = 768,
    H = 384;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  // A second canvas of the same layout: roughness in green, metalness in blue (three's channels).
  const rm = document.createElement('canvas');
  rm.width = W;
  rm.height = H;
  const r = rm.getContext('2d')!;
  const brass = (x: number, y: number, w: number, h: number) => {
    const grad = g.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, '#c9a866');
    grad.addColorStop(0.5, '#a9843f');
    grad.addColorStop(1, '#8c6b31');
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
  };
  const cellW = W / 3,
    cellH = (H * 0.75) / 4;
  Object.values(FITTINGS_PLATES).forEach((names, row) => {
    const black = row === 0; // German plates: black enamel, the letters cut through to brass
    names.forEach((name, col) => {
      const x = col * cellW,
        y = row * cellH;
      brass(x, y, cellW, cellH);
      if (black) {
        g.fillStyle = '#17140f';
        g.fillRect(x + 5, y + 5, cellW - 10, cellH - 10);
      }
      // a bevelled rim and a rivet at each end
      g.strokeStyle = black ? '#b89656' : '#5a4320';
      g.lineWidth = 2;
      g.strokeRect(x + 3, y + 3, cellW - 6, cellH - 6);
      for (const rx of [x + 12, x + cellW - 12]) {
        g.fillStyle = black ? '#b89656' : '#6b5128';
        g.beginPath();
        g.arc(rx, y + cellH / 2, 4, 0, Math.PI * 2);
        g.fill();
      }
      let size = 34;
      g.font = `bold ${size}px "Times New Roman", Georgia, serif`;
      while (g.measureText(name).width > cellW - 44 && size > 12) {
        size -= 1;
        g.font = `bold ${size}px "Times New Roman", Georgia, serif`;
      }
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = black ? '#d8bb78' : '#1e160c';
      g.fillText(name, x + cellW / 2, y + cellH / 2 + 2);
      r.fillStyle = black ? 'rgb(0,90,40)' : 'rgb(0,110,220)';
      r.fillRect(x, y, cellW, cellH);
    });
  });
  brass(0, H * 0.75, W / 2, H * 0.25);
  g.fillStyle = '#e4dcc6';
  g.fillRect(W / 2, H * 0.75, W / 2, H * 0.25);
  r.fillStyle = 'rgb(0,100,230)';
  r.fillRect(0, H * 0.75, W / 2, H * 0.25);
  r.fillStyle = 'rgb(0,235,0)';
  r.fillRect(W / 2, H * 0.75, W / 2, H * 0.25);
  const map = new CanvasTexture(c);
  map.flipY = false;
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const data = new CanvasTexture(rm);
  data.flipY = false;
  return new MeshStandardMaterial({ map, roughnessMap: data, metalnessMap: data, roughness: 1, metalness: 1, name: 'Fittings' });
}

let woodTex: Texture | null = null;
/**
 * Mahogany-faced plywood, one metre square (the unatlased faces have a UV unit per metre): the grain runs
 * along u in slow waves, with darker figure lines, pores, a slow change of colour from one plank of veneer
 * to the next, and lighter, worn patches. Seamless: every wave has a whole number of periods per tile.
 * Its mean colour stays that of WOOD, which the distant version paints.
 */
function woodTexture(): Texture {
  if (woodTex) return woodTex;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  const W = c.width,
    H = c.height;
  const image = ctx.createImageData(W, H);
  let seed = 911;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const pores = new Float32Array(W * H);
  for (let k = 0; k < 2600; k++) {
    const px = Math.floor(rnd() * W),
      py = Math.floor(rnd() * H),
      len = 3 + Math.floor(rnd() * 9),
      depth = 0.3 + 0.7 * rnd();
    for (let i = 0; i < len; i++) pores[py * W + ((px + i) % W)] = Math.max(pores[py * W + ((px + i) % W)], depth);
  }
  const TAU = 2 * Math.PI;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W,
        v = y / H;
      const warp =
        0.006 * Math.sin(TAU * (u * 2 + 0.2)) + 0.003 * Math.sin(TAU * (u * 5 + v * 1 + 0.6)) + 0.0015 * Math.sin(TAU * (u * 13 + v * 2));
      const phase = TAU * (v + warp) * 110;
      const line = Math.pow(0.5 + 0.5 * Math.sin(phase), 8); // the darker late wood
      const soft = 0.5 + 0.5 * Math.sin(phase * 0.5 + 1.3);
      const plank = 0.5 + 0.5 * Math.sin(TAU * (v * 3 + 0.15 * Math.sin(TAU * u)));
      const wear = Math.max(0, Math.sin(TAU * (u * 2 + 0.3)) * Math.sin(TAU * (v * 2 + 0.1))) ** 3;
      const k = 0.92 + 0.05 * soft + 0.06 * plank - 0.1 * line - 0.12 * pores[y * W + x] + 0.1 * wear;
      const i = (y * W + x) * 4;
      image.data[i] = Math.min(255, 114 * k + 6 * wear);
      image.data[i + 1] = Math.min(255, 69 * k + 4 * wear);
      image.data[i + 2] = Math.min(255, 40 * k + 2 * wear);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 8;
  woodTex = t;
  return t;
}

let flashTex: Texture | null = null;
function muzzleFlashTexture(): Texture {
  if (flashTex) return flashTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,250,220,1)');
  g.addColorStop(0.25, 'rgba(255,200,90,0.9)');
  g.addColorStop(1, 'rgba(255,120,20,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = 'rgba(255,230,160,0.9)';
  ctx.lineWidth = 3;
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(32, 32);
    ctx.lineTo(32 + Math.cos(a) * 30, 32 + Math.sin(a) * 30);
    ctx.stroke();
  }
  flashTex = new CanvasTexture(c);
  flashTex.colorSpace = SRGBColorSpace;
  return flashTex;
}

let discTex: Texture | null = null;
function propDiscTexture(): Texture {
  if (discTex) return discTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(60,40,25,0.0)');
  g.addColorStop(0.12, 'rgba(60,40,25,0.5)');
  g.addColorStop(0.55, 'rgba(90,60,35,0.35)');
  g.addColorStop(0.9, 'rgba(110,80,50,0.5)');
  g.addColorStop(0.97, 'rgba(200,190,170,0.35)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  // two faint blade "ghosts"
  ctx.fillStyle = 'rgba(40,25,15,0.18)';
  ctx.beginPath();
  ctx.ellipse(128, 128, 14, 124, 0.3, 0, Math.PI * 2);
  ctx.fill();
  discTex = new CanvasTexture(c);
  discTex.colorSpace = SRGBColorSpace;
  return discTex;
}

const LIVERY_MAT: Record<string, keyof LiveryTextures | 'accent'> = {
  Livery_Fuselage: 'fuselage',
  Livery_WingTop: 'wingTop',
  Livery_WingBottom: 'wingBottom',
  Livery_Tail: 'tail',
  Livery_Cowling: 'cowling',
  Livery_Accent: 'accent',
};

const CHAR = new Color(0x2a2018);
const WHITE = new Color(0xffffff);

// ---------------------------------------------------------------------------
// Distant version (distant.ts): the root chooses it while three collects what to draw
// ---------------------------------------------------------------------------

/**
 * An aircraft's root. three calls `update(camera)` on an object marked `isLOD` with `autoUpdate` on,
 * as it collects what to draw from that camera and before it looks at the children (WebGLRenderer and
 * WebGPURenderer alike; not in shadow passes). So the choice uses this frame's camera, and no caller
 * has to pass one. `drawEverythingOnce` (prewarm.ts) turns `autoUpdate` off while it draws.
 */
class AircraftRoot extends Object3D {
  readonly isLOD = true;
  autoUpdate = true;
  constructor(private readonly choose: (camera: Camera) => void) {
    super();
  }
  update(camera: Camera): void {
    this.choose(camera);
  }
}

/** A group whose matrices are left alone while it is hidden. Bring them up to date when showing it. */
class SkipsMatricesWhenHidden extends Object3D {
  override updateMatrixWorld(force?: boolean): void {
    if (this.visible) super.updateMatrixWorld(force);
  }
}

let farMaterial: MeshStandardMaterial | null = null;
/**
 * One material for every distant aircraft: a color at each corner, lit like the others. Single-sided, although the
 * detailed fuselage isn't: seen from afar, the back of a wing's pale underside would fight its top for the same pixels.
 */
function distantMaterial(): MeshStandardMaterial {
  if (farMaterial) return farMaterial;
  farMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, name: 'Distant' });
  addGroundBounce(farMaterial);
  return farMaterial;
}

/** Color of the wood texture's grain (woodTexture), as the distant version paints wood. */
const WOOD = new Color().setRGB(110 / 255, 66 / 255, 38 / 255, SRGBColorSpace);
const _camAt = new Vector3();
const _rootAt = new Vector3();

interface Debris {
  obj: Object3D;
  vel: Vector3;
  spin: Vector3;
  life: number;
}

const MAX_HOLES = 160;
const HOLES_PER_PART = 40;
const UP = new Vector3(0, 1, 0);
const _aim = new Vector3();
const _invQ = new Quaternion();
const RAD_TO_DEG = 180 / Math.PI;
const RIGHT = new Vector3(1, 0, 0);

/** One propeller: pivot, blades and its blur disc. Twins have two (`Propeller_L`, `Propeller_R`). */
interface PropView {
  pivot: Object3D;
  blades: Object3D | null;
  disc: Mesh;
  /** The same disc in the distant version, still. */
  farDisc: Mesh;
  /** Index into `DamageState.engines`. */
  engine: number;
  /** Spin sign: handed twins turn opposite ways, pushers backwards. */
  sign: number;
  angle: number;
}

/** A station's gun mounts (`Gun_<station>`, `Gun_<station>_2`...) and where they rest. */
interface StationGuns {
  pivots: Object3D[];
  /** The station's fields of fire, which bound how far the guns pitch (gunPitchLimits). */
  arcs: readonly FireArc[];
  /** Rest pose: yaw and pitch (rad) the guns are stowed at until aimed. */
  stowYaw: number;
  stowPitch: number;
  /** Laid by the sim's gunner last frame (getStationAim), so stow when he goes idle. */
  simAimed: boolean;
}

class AircraftVisualImpl implements AircraftVisual {
  readonly object: Object3D;
  readonly eyePoint = new Vector3();
  readonly stationEyes: ReadonlyMap<CrewStationId, Vector3>;
  /** Body-frame ground contact points (wheel bottoms, tail-skid tip). */
  readonly contactPoints: { wheelL: Vector3; wheelR: Vector3; skid: Vector3 };
  readonly meta: AircraftMeta;

  private readonly spec: AircraftSpec;
  private readonly props: PropView[] = [];
  private readonly dotGeometry: BufferGeometry;
  private readonly surfaces: Partial<Record<'aileronL' | 'aileronR' | 'elevator' | 'rudder', Object3D>> = {};
  private readonly pilot: Object3D | null;
  private readonly stationGuns = new Map<CrewStationId, StationGuns>();
  private readonly crewFigures = new Map<number, Object3D>();
  /** The first flexible station, for the older single-gunner `aimFlexibleGun`. */
  private readonly firstFlexStation: CrewStationId | null;
  private bombStores: ReadonlyMap<number, BombStoreView> = new Map();
  private readonly muzzles: { node: Object3D; sprite: Sprite; last: GunLook; flash: number }[] = [];
  private readonly zoneMats = new Map<ZoneGroup, MeshStandardMaterial[]>();
  private readonly zoneMeshes = new Map<ZoneGroup, Mesh[]>();
  private readonly holeMat: MeshBasicNodeMaterial;
  private readonly holeMeshes = new Map<Mesh, Mesh>();
  private holeCount = 0;
  private readonly zoneHoleLevel: Record<ZoneGroup, number> = { leftWing: 0, rightWing: 0, tail: 0, fuselage: 0, engine: 0 };
  private readonly debris: Debris[] = [];
  private detached = new Set<string>();
  private gauges: GaugeSet | null = null;
  private gaugeTimer = 0;
  private cockpit = false;
  private readonly ownedMaterials: Material[] = [];
  private readonly ownedGeometries: BufferGeometry[] = [];
  private readonly discGeometry: BufferGeometry;
  private flexAim: Vector3 | null = null;
  /** The model as built, and its distant version (distant.ts); one of the two is drawn. */
  private readonly detailed: Object3D;
  private readonly distant: Object3D;
  private readonly far: DistantAircraft;
  private readonly drawnHeight: () => number;

  constructor(template: Object3D, spec: AircraftSpec, livery: Livery, quality: GraphicsQuality) {
    this.spec = spec;
    const root = new AircraftRoot((camera) => this.choose(camera));
    root.copy(template, false);
    // The model goes under `detailed`, with no transform of its own, beside the distant version and the dot.
    const detailed = new SkipsMatricesWhenHidden();
    detailed.name = 'Detailed';
    for (const c of template.children) detailed.add(c.clone());
    root.add(detailed);
    this.detailed = detailed;
    this.object = root;
    root.name = `Aircraft_${spec.id}`;
    this.meta = metaFromUserData(template.userData, spec.geometry);
    root.userData = { ...template.userData };
    root.userData.graphicsQuality = quality;
    const tex = getLiveryTextures(spec, livery, this.meta);
    // High and ultra share the unchanged full finish; cheaper tiers never mutate it.
    const finish: SurfaceFinish = quality === 'high' || quality === 'ultra' ? 'full' : quality;
    const sm = sharedMaterials(finish);
    const bombHolder = root.getObjectByName('Bombs');
    if (bombHolder) {
      const racks = mergeBombStores(bombHolder);
      this.bombStores = racks.stores;
      this.ownedGeometries.push(...racks.geometries);
    }

    // Per-instance livery materials, split by damage zone so each zone can char independently.
    const cache = new Map<string, MeshStandardMaterial>();
    const liveryMat = (name: string, zone: ZoneGroup): MeshStandardMaterial => {
      const key = `${name}|${zone}`;
      let m = cache.get(key);
      if (m) return m;
      const slot = LIVERY_MAT[name];
      if (slot === 'accent') {
        m = new MeshStandardMaterial({ color: new Color(livery.accent), roughness: 0.5, metalness: 0.1 });
      } else {
        const ply = slot === 'fuselage' && spec.geometry.fuselageShape === 'plywood-oval';
        m = new MeshStandardMaterial({
          map: tex[slot],
          roughness: slot === 'cowling' ? 0.38 : ply ? 0.5 : 0.8,
          metalness: slot === 'cowling' ? 0.45 : 0,
        });
        if (finish !== 'low') {
          const surface = surfaceDetail(slot === 'cowling' ? 'metal' : ply ? 'wood' : 'fabric');
          m.roughnessMap = surface;
          if (finish === 'full' && (slot === 'wingTop' || slot === 'wingBottom')) {
            // Ribs, rib tapes and the fabric's sag: a normal map, which takes the place of the weave's bump.
            m.normalMap = wingRelief(this.meta);
          } else if (finish === 'full' && slot !== 'cowling') {
            m.bumpMap = surface;
            m.bumpScale = ply ? 0.0004 : 0.0002;
          }
        }
        if (BOTH_SIDES.test(name)) m.side = DoubleSide;
      }
      m.name = name;
      addGroundBounce(m);
      cache.set(key, m);
      this.ownedMaterials.push(m);
      const list = this.zoneMats.get(zone) ?? [];
      list.push(m);
      this.zoneMats.set(zone, list);
      return m;
    };

    root.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const zone = zoneOf(mesh);
      const swap = (m: Material): Material => {
        const n = m.name.replace(/\.\d+$/, '');
        if (n in LIVERY_MAT) return liveryMat(n, zone);
        return sm[n] ?? m;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
      mesh.castShadow = (mesh.material as Material).name !== 'Glass';
      mesh.receiveShadow = true;
      const zm = this.zoneMeshes.get(zone) ?? [];
      if (takesHoles(mesh)) zm.push(mesh);
      this.zoneMeshes.set(zone, zm);
    });

    this.surfaces.aileronL = root.getObjectByName('Aileron_L');
    this.surfaces.aileronR = root.getObjectByName('Aileron_R');
    this.surfaces.elevator = root.getObjectByName('Elevator');
    this.surfaces.rudder = root.getObjectByName('Rudder');
    this.pilot = root.getObjectByName('Pilot') ?? null;
    // Gunner figures by crew member: Gunner (1), Gunner_2, Gunner_3.
    for (let c = 1; c < 4; c++) {
      const fig = root.getObjectByName(c === 1 ? 'Gunner' : `Gunner_${c}`);
      if (fig) this.crewFigures.set(c, fig);
    }

    // Crew stations: gun mounts and eye points (EyePoint_<station>).
    const eyes = new Map<CrewStationId, Vector3>();
    let firstFlex: CrewStationId | null = null;
    for (const st of crewStations(spec)) {
      const e = root.getObjectByName(`EyePoint_${st.id}`);
      if (e) eyes.set(st.id, e.position.clone());
      if (st.id === 'pilot') continue;
      const pivots: Object3D[] = [];
      for (let k = 1; ; k++) {
        const p = root.getObjectByName(k === 1 ? `Gun_${st.id}` : `Gun_${st.id}_${k}`);
        if (!p) break;
        pivots.push(p);
      }
      // Models built before stations named the observer's mount Gun_Flexible.
      if (pivots.length === 0 && firstFlex === null) {
        const legacy = root.getObjectByName('Gun_Flexible');
        if (legacy) pivots.push(legacy);
      }
      if (pivots.length === 0) continue;
      firstFlex ??= st.id;
      const firstGun = spec.guns[st.guns[0]];
      const aft =
        st.id === 'dorsal' || st.id === 'ventral' || st.id === 'rear' || (st.id === 'observer' && !!firstGun && firstGun.position[2] > 0);
      const g: StationGuns = {
        pivots,
        arcs: st.arcs,
        stowYaw: aft ? Math.PI : 0,
        stowPitch: st.id === 'ventral' ? -0.6 : aft ? 0.12 : 0,
        simAimed: false,
      };
      this.stationGuns.set(st.id, g);
      this.stow(g);
    }
    this.stationEyes = eyes;
    this.firstFlexStation = firstFlex;

    const eye = root.getObjectByName('EyePoint');
    if (eye) this.eyePoint.copy(eye.position);
    else this.eyePoint.set(0, 0.8, 0.4);
    const cp = (n: string, d: Vector3) => root.getObjectByName(n)?.position.clone() ?? d;
    this.contactPoints = {
      wheelL: cp('Contact_WheelL', new Vector3(-0.8, -1.1, -0.5)),
      wheelR: cp('Contact_WheelR', new Vector3(0.8, -1.1, -0.5)),
      skid: cp('Contact_Skid', new Vector3(0, -0.3, 4)),
    };

    // Propellers, each with a blur disc (blurred arc at speed).
    const discGeo = new CircleGeometry(this.meta.prop_radius, 40);
    this.discGeometry = discGeo;
    // Twins have handed propellers turning opposite ways; pushers turn the other way from
    // tractors, judged from where the hub sits (propSpinSign).
    const pivots: [PropNode, string, number][] = [
      ['Propeller', 'PropBlades', 0],
      ['Propeller_L', 'PropBlades_L', 0],
      ['Propeller_R', 'PropBlades_R', 1],
    ];
    root.updateMatrixWorld(true);
    // The distant version: one mesh, the propeller discs (not turning) and nothing else.
    const distant = new SkipsMatricesWhenHidden();
    distant.name = 'DistantVersion';
    distant.visible = false;
    this.distant = distant;
    const toRoot = root.matrixWorld.clone().invert();
    for (const [node, bladesName, engine] of pivots) {
      const pivot = root.getObjectByName(node);
      if (!pivot) continue;
      const blades = root.getObjectByName(bladesName);
      const sign = propSpinSign(node, root.worldToLocal(pivot.getWorldPosition(new Vector3())).z);
      // One pass: three draws a see-through double-sided material twice, re-deriving its shader both times, every frame.
      const discMat = new MeshBasicMaterial({
        map: propDiscTexture(),
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        forceSinglePass: true,
        opacity: 0,
      });
      this.ownedMaterials.push(discMat);
      const disc = new Mesh(discGeo, discMat);
      disc.name = 'PropDisc';
      disc.renderOrder = 2;
      pivot.add(disc);
      const farDisc = new Mesh(discGeo, discMat);
      farDisc.name = 'PropDisc';
      farDisc.renderOrder = 2;
      farDisc.matrixAutoUpdate = false;
      farDisc.matrix.multiplyMatrices(toRoot, pivot.matrixWorld);
      distant.add(farDisc);
      this.props.push({ pivot, blades: blades ?? null, disc, farDisc, engine, sign, angle: engine * 1.3 });
    }

    const paint = (s: DistantSource): Paint => {
      const slot = LIVERY_MAT[s.name];
      if (slot === 'accent') return { color: new Color(livery.accent), map: null, chars: true };
      if (slot) return { color: WHITE.clone(), map: tex[slot], chars: true };
      if (s.name === 'Wood') return { color: WOOD.clone(), map: null, chars: false };
      const m = (sm[s.name] ?? s.material) as Partial<MeshStandardMaterial>;
      return { color: m.color?.clone() ?? WHITE.clone(), map: m.map ?? null, chars: false };
    };
    this.far = new DistantAircraft(distantShape(template), paint, distantMaterial());
    distant.add(this.far.mesh);
    root.add(distant);

    // Muzzle flashes
    spec.guns.forEach((_g, i) => {
      const node = root.getObjectByName(`Muzzle_${i}`);
      if (!node) return;
      const mat = new SpriteMaterial({ map: muzzleFlashTexture(), blending: AdditiveBlending, depthWrite: false, transparent: true });
      this.ownedMaterials.push(mat);
      const sprite = new Sprite(mat);
      sprite.scale.setScalar(0.45);
      sprite.visible = false;
      node.add(sprite);
      this.muzzles.push({ node, sprite, last: { roundsLeft: -Infinity, cooldown: Infinity }, flash: 0 });
    });

    // Spotting dot for distant viewing (see spotDot.ts)
    const dot = createSpotDot(spec.geometry.span);
    root.add(dot.points);
    this.drawnHeight = dot.drawnHeight;
    this.ownedMaterials.push(dot.material);
    this.dotGeometry = dot.points.geometry;

    // Bullet-hole decals
    this.holeMat = logDepthOffset(
      new MeshBasicNodeMaterial({
        color: 0x0d0b09,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        side: DoubleSide,
      }),
      0.001,
    );
    this.ownedMaterials.push(this.holeMat);
    // One decal mesh from the start, hidden until the first hit, so its shader is ready by then.
    const skin = this.zoneMeshes.get('fuselage')?.[0];
    if (skin) this.decalOn(skin).visible = false;
  }

  /** Draw the detailed model or the distant version, by the wingspan on screen (called by three, see AircraftRoot). */
  private choose(camera: Camera): void {
    const span = this.spec.geometry.span;
    const at = _rootAt.setFromMatrixPosition(this.object.matrixWorld);
    const dist = _camAt.setFromMatrixPosition(camera.matrixWorld).distanceTo(at);
    // Before the first picture, guess a common screen height; the next frame corrects it.
    const px = spanPixels(span, at, camera, this.drawnHeight() || 1080);
    // Out of view (NaN), nothing is drawn: keep what it has until it comes into view.
    if (Number.isNaN(px) && !this.cockpit) return;
    const detailed = this.cockpit || dist < span || showDetailed(this.detailed.visible, px);
    if (detailed === this.detailed.visible) return;
    this.detailed.visible = detailed;
    this.distant.visible = !detailed;
    // Its matrices were left alone while hidden: bring them up to date, or it is drawn a frame in the wrong place.
    (detailed ? this.detailed : this.distant).updateMatrixWorld(true);
  }

  /** The bullet-hole mesh of a part. It lives in the part's own space so it follows detached and moving parts. */
  private decalOn(mesh: Mesh): Mesh {
    let decal = this.holeMeshes.get(mesh);
    if (!decal) {
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(new Float32Array(HOLES_PER_PART * 18 * 3), 3));
      g.setDrawRange(0, 0);
      decal = new Mesh(g, this.holeMat);
      decal.name = 'BulletHoles';
      decal.frustumCulled = false;
      mesh.add(decal);
      this.holeMeshes.set(mesh, decal);
    }
    return decal;
  }

  update(ac: AircraftEntity, dt: number): void {
    const o = this.object;
    o.position.copy(ac.state.position);
    o.quaternion.copy(ac.state.orientation);
    updateGroundBounce(o.parent);

    // Propellers: rotary engines spin the whole cylinder block with them. A twin's dead engine
    // windmills its propeller with the airflow.
    const engines = ac.damage.engines;
    for (const p of this.props) {
      const dead = engines ? (engines[p.engine] ?? 0) >= 1 : false;
      const rpm = Math.max(0, dead ? Math.min(ac.state.engineRpm, ac.state.airspeed * 9) : ac.state.engineRpm);
      p.angle = (p.angle + (rpm / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
      p.pivot.rotation.z = p.sign * p.angle;
      const blur = smooth(250, 800, rpm);
      (p.disc.material as MeshBasicMaterial).opacity = blur * (this.cockpit ? 0.1 : 0.75); // from the seat the blur is a faint shimmer
      p.disc.visible = blur > 0.01;
      p.farDisc.visible = p.disc.visible;
      if (p.blades) p.blades.visible = rpm < 700 || this.detached.has('prop');
    }

    // Bombs on the racks: draw as many as are left in each store (none when the sortie carries none).
    showBombs(this.bombStores, ac.bombs);

    // Control surfaces
    const a = controlSurfaceAngles(ac.controls);
    if (this.surfaces.aileronL) this.surfaces.aileronL.rotation.x = a.aileronL;
    if (this.surfaces.aileronR) this.surfaces.aileronR.rotation.x = a.aileronR;
    if (this.surfaces.elevator) this.surfaces.elevator.rotation.x = a.elevator;
    if (this.surfaces.rudder) this.surfaces.rudder.rotation.y = a.rudder;

    // Gun rings follow the sim's gunners (getStationAim: the AI's firing solution, or the
    // player's aim at his station); an idle station goes back to its rest pose. Without a sim
    // aim, an integrator's aimFlexibleGun / setStationAim still holds.
    _invQ.copy(ac.state.orientation).invert();
    for (const [station, g] of this.stationGuns) {
      const w = getStationAim(ac, station);
      if (w) {
        this.aimGuns(g, _aim.copy(w).applyQuaternion(_invQ));
        g.simAimed = true;
      } else if (station === this.firstFlexStation && this.flexAim) {
        const local = this.object.worldToLocal(_aim.copy(this.flexAim)).sub(g.pivots[0].position);
        this.aimGuns(g, local);
        g.simAimed = false;
      } else if (g.simAimed) {
        this.stow(g);
        g.simAimed = false;
      }
    }

    // Muzzle flashes, for the guns fired since the last frame.
    for (let i = 0; i < this.muzzles.length; i++) {
      const m = this.muzzles[i];
      const g = ac.guns[i];
      if (!g) continue;
      if (gunFired(m.last, g)) m.flash = 0.06;
      m.last.roundsLeft = g.roundsLeft;
      m.last.cooldown = g.cooldown;
      m.flash -= dt;
      m.sprite.visible = m.flash > 0 && Math.random() > 0.25;
      if (m.sprite.visible) {
        m.sprite.scale.setScalar((0.3 + Math.random() * 0.3) * (this.cockpit ? 0.4 : 1));
        m.sprite.material.rotation = Math.random() * Math.PI;
      }
    }

    this.updateDamage(ac, dt);

    if (this.cockpit && this.gauges) {
      this.gaugeTimer -= dt;
      if (this.gaugeTimer <= 0) {
        this.gaugeTimer = 0.1;
        this.gauges.draw(ac);
      }
    }
  }

  /** Swing a station's gun mounts to point along `aimBody` (body frame, any length). */
  setStationAim(station: CrewStationId, aimBody: Vector3): void {
    const g = this.stationGuns.get(station);
    if (!g) return;
    if (station === this.firstFlexStation) this.flexAim = null;
    this.aimGuns(g, aimBody);
  }

  stowStation(station: CrewStationId): void {
    const g = this.stationGuns.get(station);
    if (!g) return;
    if (station === this.firstFlexStation) this.flexAim = null;
    this.stow(g);
    g.simAimed = false;
  }

  private aimGuns(g: StationGuns, dir: Vector3): void {
    if (dir.lengthSq() < 1e-9) return;
    const yaw = Math.atan2(-dir.x, -dir.z);
    const pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    // The station's own fields of fire bound the pitch (a bomber's nose gun reaches 60° down,
    // a ventral gun can't point up), so the barrel stays on the sim's tracers.
    const [lo, hi] = gunPitchLimits(g.arcs, Math.atan2(dir.x, -dir.z) * RAD_TO_DEG);
    for (const p of g.pivots) {
      p.rotation.set(0, 0, 0);
      p.rotateY(yaw);
      p.rotateX(Math.max(lo, Math.min(hi, pitch)));
    }
  }

  private stow(g: StationGuns): void {
    for (const p of g.pivots) {
      p.rotation.set(0, 0, 0);
      p.rotateY(g.stowYaw);
      p.rotateX(g.stowPitch);
    }
  }

  private updateDamage(ac: AircraftEntity, dt: number): void {
    const z = ac.damage.zones;
    const level: Record<ZoneGroup, number> = {
      leftWing: z.leftWing,
      rightWing: z.rightWing,
      tail: Math.max(z.tail, z.controls * 0.5),
      fuselage: Math.max(z.fuselage, z.pilot * 0.3, z.fuelTank * 0.5),
      engine: z.engine,
    };
    const burning = ac.damage.onFire || ac.damage.destroyed;
    for (const zone of Object.keys(level) as ZoneGroup[]) {
      const d = Math.min(1, level[zone] * 0.55 + (burning ? 0.45 : 0));
      for (const m of this.zoneMats.get(zone) ?? []) m.color.copy(WHITE).lerp(CHAR, d);
      this.far.char(zone, d);
    }
    // Holes: add a few per 4% of new damage in a zone.
    for (const zone of Object.keys(level) as ZoneGroup[]) {
      const target = Math.floor(level[zone] * 25);
      while (this.zoneHoleLevel[zone] < target && this.holeCount < MAX_HOLES) {
        this.zoneHoleLevel[zone]++;
        for (let k = 0; k < 3; k++) this.addHole(zone);
      }
    }
    if (ac.damage.structuralFailure) this.breakApart(ac);
    // Debris physics
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.vel.y -= 9.81 * dt;
      d.vel.multiplyScalar(1 - 0.35 * dt);
      d.obj.position.addScaledVector(d.vel, dt);
      d.obj.rotation.x += d.spin.x * dt;
      d.obj.rotation.y += d.spin.y * dt;
      d.obj.rotation.z += d.spin.z * dt;
      d.life -= dt;
      if (d.life <= 0) {
        d.obj.removeFromParent();
        this.debris.splice(i, 1);
      }
    }
  }

  private addHole(zone: ZoneGroup): void {
    const meshes = this.zoneMeshes.get(zone);
    if (!meshes || meshes.length === 0) return;
    const mesh = meshes[Math.floor(Math.random() * meshes.length)];
    const geo = mesh.geometry;
    const pos = geo.getAttribute('position');
    const index = geo.getIndex();
    const triCount = index ? index.count / 3 : pos.count / 3;
    if (triCount < 1) return;
    const t = Math.floor(Math.random() * triCount);
    const vi = (k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
    const a = new Vector3().fromBufferAttribute(pos, vi(0));
    const b = new Vector3().fromBufferAttribute(pos, vi(1));
    const c = new Vector3().fromBufferAttribute(pos, vi(2));
    let u = Math.random(),
      v = Math.random();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const p = a.clone().addScaledVector(b.clone().sub(a), u).addScaledVector(c.clone().sub(a), v);
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    if (n.lengthSq() < 1e-12) return;
    n.normalize();
    const decal = this.decalOn(mesh);
    decal.visible = true;
    const g = decal.geometry;
    const used = g.drawRange.count / 18;
    if (used >= HOLES_PER_PART) return;
    const attr = g.getAttribute('position') as Float32BufferAttribute;
    const e1 = new Vector3().crossVectors(n, Math.abs(n.y) < 0.9 ? UP : RIGHT).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    const r = 0.018 + Math.random() * 0.03;
    p.addScaledVector(n, 0.003);
    const q = new Vector3();
    for (let k = 0; k < 6; k++) {
      const a0 = (k / 6) * Math.PI * 2,
        a1 = ((k + 1) / 6) * Math.PI * 2;
      const base = (used * 18 + k * 3) * 3;
      attr.array[base] = p.x;
      attr.array[base + 1] = p.y;
      attr.array[base + 2] = p.z;
      q.copy(p)
        .addScaledVector(e1, Math.cos(a0) * r)
        .addScaledVector(e2, Math.sin(a0) * r * (0.7 + Math.random() * 0.6));
      attr.array[base + 3] = q.x;
      attr.array[base + 4] = q.y;
      attr.array[base + 5] = q.z;
      q.copy(p)
        .addScaledVector(e1, Math.cos(a1) * r)
        .addScaledVector(e2, Math.sin(a1) * r);
      attr.array[base + 6] = q.x;
      attr.array[base + 7] = q.y;
      attr.array[base + 8] = q.z;
    }
    attr.needsUpdate = true;
    g.setDrawRange(0, (used + 1) * 18);
    this.holeCount++;
  }

  private breakApart(ac: AircraftEntity): void {
    const z = ac.damage.zones;
    let part: 'leftWing' | 'rightWing' | 'tail' = 'tail';
    if (z.leftWing >= z.rightWing && z.leftWing >= z.tail) part = 'leftWing';
    else if (z.rightWing > z.leftWing && z.rightWing >= z.tail) part = 'rightWing';
    if (this.detached.has(part)) return;
    this.detached.add(part);
    const scene = this.object.parent;
    if (!scene) return;
    this.far.drop(part);
    const names = BREAKING_PARTS[part];
    const parts: Object3D[] = [];
    this.object.traverse((o) => {
      if (names.test(o.name) && !parts.some((p) => isAncestor(p, o))) parts.push(o);
    });
    this.object.updateMatrixWorld(true);
    const baseVel = ac.state.velocity.clone();
    for (const p of parts) {
      scene.attach(p);
      this.debris.push({
        obj: p,
        vel: baseVel
          .clone()
          .multiplyScalar(0.85)
          .add(new Vector3((Math.random() - 0.5) * 8, 3 + Math.random() * 4, (Math.random() - 0.5) * 8)),
        spin: new Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6),
        life: 25,
      });
    }
  }

  /** Point the first gunner's weapon at a world position (null = stow). Two-seaters' older API. */
  aimFlexibleGun(worldTarget: Vector3 | null): void {
    this.flexAim = worldTarget ? (this.flexAim ?? new Vector3()).copy(worldTarget) : null;
    const g = this.firstFlexStation ? this.stationGuns.get(this.firstFlexStation) : undefined;
    // A station the sim's gunner is laying keeps his aim (the next update applies it).
    if (!worldTarget && g && !g.simAimed) this.stow(g);
  }

  setStationView(station: CrewStationId | null): void {
    const st = station ? crewStations(this.spec).find((s) => s.id === station) : undefined;
    for (const [crew, fig] of this.crewFigures) fig.visible = !st || st.crewIndex !== crew;
    if (this.pilot) this.pilot.visible = !this.cockpit && st?.crewIndex !== 0;
  }

  setCockpitView(enabled: boolean): void {
    this.cockpit = enabled;
    if (this.pilot) this.pilot.visible = !enabled;
    if (enabled && !this.gauges) {
      this.gauges = createGaugeSet(this.spec.nation, this.spec.performance.engineType === 'rotary', this.spec.performance.fuelCapacityL);
      for (const face of separateGauges(this.object)) face.material = this.gauges.materials[face.name as GaugeKind];
      this.gaugeTimer = 0;
    }
  }

  dispose(): void {
    this.object.removeFromParent();
    for (const d of this.debris) d.obj.removeFromParent();
    this.debris.length = 0;
    this.gauges?.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const g of this.ownedGeometries) g.dispose();
    this.discGeometry.dispose();
    this.dotGeometry.dispose();
    this.far.dispose();
    for (const d of this.holeMeshes.values()) d.geometry.dispose();
  }
}

function isAncestor(a: Object3D, b: Object3D): boolean {
  for (let o: Object3D | null = b.parent; o; o = o.parent) if (o === a) return true;
  return false;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export type { AircraftVisualImpl };
export type AircraftVisualExt = AircraftVisual & {
  readonly contactPoints: { wheelL: Vector3; wheelR: Vector3; skid: Vector3 };
  readonly meta: AircraftMeta;
  readonly stationEyes: ReadonlyMap<CrewStationId, Vector3>;
  setStationAim(station: CrewStationId, aimBody: Vector3): void;
  setStationView(station: CrewStationId | null): void;
  aimFlexibleGun(worldTarget: Vector3 | null): void;
};

/** Factory matching AircraftVisualFactory; resolves to the extended visual. */
export async function createAircraftVisual(
  spec: AircraftSpec,
  livery: Livery,
  quality: GraphicsQuality = 'high',
): Promise<AircraftVisualExt> {
  const template = await loadTemplate(spec);
  return new AircraftVisualImpl(template, spec, livery, quality);
}

// Compile-time check that the factory satisfies the shared contract.
const _factoryCheck: AircraftVisualFactory = createAircraftVisual;
// oxlint-disable-next-line typescript/no-meaningless-void-operator -- the check is its type, so nothing uses the value.
void _factoryCheck;
