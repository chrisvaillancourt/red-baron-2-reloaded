/**
 * Cumulus clouds as clusters of lit, soft billboard puffs, generated on a
 * drifting 3 km cell grid around the camera, plus an optional stratus deck
 * for heavy overcast. Puffs fade out as the camera approaches, so flying
 * through a cloud becomes a fog white-out (see densityAt) rather than an
 * overdraw storm. Cloud placement and density come from src/world/clouds.ts,
 * which the AI also reads, so both see the same clouds at the same mission time.
 *
 * On presets with `volumetricClouds` (High and Ultra on a computer, quality.ts `presetFor`) the sprites and decks stay hidden and the same bodies are
 * ray-marched instead (src/render/volumetric/); this class keeps its interface for both.
 */
import {
  Color,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  Vector3,
  type Camera,
} from 'three';
import type { Weather } from '../core/types';
import { CLOUD_CELL as CELL, CloudField, cloudHash as hash, type CloudBody } from '../world/clouds';
import {
  Discard,
  Fn,
  attribute,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  smoothstep,
  uniform,
  varying,
  vec4,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu';
import type { CloudShadows } from './cloudShadows';
import type { SkyParams } from './sky';
import { VolumetricClouds } from './volumetric/volumetricClouds';
import { hazeColor, hazeMix } from './haze';
import { billboardLocal, fbm5, n2, withUniforms, type WithUniforms } from './nodes/shared';

import type { QualityPreset } from './quality';

type F = Node<'float'>;

export interface Puff {
  x: number;
  y: number;
  z: number;
  r: number;
  shade: number; // 0 = cloud base, 1 = top
  seed: number;
}

interface Cloud extends CloudBody {
  puffs: Puff[];
}

/**
 * Where the billboard puffs of one cumulus body stand (drifting frame). What the AI can't see through must look like
 * cloud, and the clear air round it must not (`clouds.test.ts` checks both along sight lines). Each dome is covered
 * across its side view where the AI's sight is blocked: where its e = 1 - ρ²/r² - s⁴/h⁴ exceeds `PUFF_FIT.edge` (on a dome
 * of 300 m radius, about where a level line through it is just hidden), as wide as the dome is there and up to
 * its crown. A tall turret gets its puffs stacked, a wide low dome a ring round a middle puff, and the lowest row is the
 * flat, darker base. A puff hides an aircraft (opacity 0.7) only within about half its radius, inside its soft rim, so
 * it is sized to cover its share of the side view within `PUFF_FIT.hide` of its radius, the lowest of several rows
 * `PUFF_FIT.base` times as large, since a cloud hides most near its base. As many puffs as the old heap
 * had, shared among the domes by the size of their side view, at most four a dome (five for a lone dome).
 * No puff hides what is above its dome's crown or below the base beyond its soft rim: within `PUFF_FIT.rim` of its
 * radius it stays between the two, so on a low dome it is smaller than the dome's width would make it. Sized by the
 * width alone, the puffs of a thin layer hid an aircraft flying above every cloud (D-154).
 */
export const PUFF_FIT = { edge: 0.3, cover: 0.8, hide: 0.47, ring: 0.25, ringWide: 0.65, base: 1.15, most: 4, rim: 0.5 } as const;

export function puffsOf(body: CloudBody): Puff[] {
  const { ix, iz, c, size, floor, crown, domes } = body;
  const puffs: Puff[] = [];
  // The old heap's puffs on its domes and under its five largest.
  const count = Math.round(8 + 22 * Math.min(1, size / 1600)) + Math.min(5, domes.length);
  const heapH = Math.max(1, crown - floor);
  let side = 0;
  for (const d of domes) side += d.r * d.h;
  const most = domes.length === 1 ? PUFF_FIT.most + 1 : PUFF_FIT.most;
  domes.forEach((d, k) => {
    const n = Math.max(1, Math.min(most, Math.round((count * d.r * d.h) / side)));
    // The side view where the AI's sight is blocked: as wide as the dome at e = edge, and as tall.
    const wide = 2 * d.r * Math.sqrt(1 - PUFF_FIT.edge);
    const tall = d.h * Math.sqrt(Math.sqrt(1 - PUFF_FIT.edge));
    const rows = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * tall) / wide))));
    // The largest puff whose hiding part fits between the base and the crown.
    const rMax = d.h / (2 * PUFF_FIT.rim);
    let p = 0;
    for (let row = 0; row < rows; row++) {
      const cols = Math.floor(n / rows) + (row < n % rows ? 1 : 0);
      const cellH = tall / rows;
      const fit = PUFF_FIT.cover * (row === 0 && rows > 1 ? PUFF_FIT.base : 1);
      const r0 = (0.5 * Math.hypot(wide / cols, cellH) * fit) / PUFF_FIT.hide;
      for (let q = 0; q < cols; q++, p++) {
        const h = (j: number) => hash(ix * 31 + c, iz * 17 + k * 5 + p, j);
        const r = Math.min(rMax, r0 * (0.92 + 0.16 * h(83)));
        // Round the dome's axis: a ring of three or more round a middle puff on a wide dome.
        const middle = cols >= 4 && q === 0;
        const rr = cols === 1 || middle ? 0 : (cols >= 4 ? PUFF_FIT.ringWide : PUFF_FIT.ring) * d.r;
        const a = h(81) * Math.PI * 2 + (q * Math.PI * 2) / cols;
        const hy = Math.min(Math.max(cellH * (row + 0.5), r * PUFF_FIT.rim), d.h - r * PUFF_FIT.rim);
        puffs.push({
          x: d.x + Math.cos(a) * rr,
          y: floor + hy,
          z: d.z + Math.sin(a) * rr,
          r,
          // The lowest row is the flat, darker base.
          shade: Math.max(0, Math.min(1, (hy + (row === 0 ? -0.5 : 0.5) * r) / heapH)),
          seed: hash(p, c * 31 + k, 84),
        });
      }
    }
  });
  return puffs;
}

/**
 * The puff and deck materials: the WebGL game's PUFF and DECK shaders in TSL. Colours are linear; the renderer
 * tone-maps at the end. Haze keeps each material's own amount (`uFogDensity` with the GLSL's factor) and mixes
 * toward the scene's linear haze colour in haze.ts's perceptual space.
 */
export type CloudMaterial = WithUniforms<MeshBasicNodeMaterial>;

/** Haze amount 0..1 of the GLSL: 1 - exp(-(density·dist)²·k). */
const hazeAmountK = (density: F, dist: F, k: number): F => float(1).sub(exp(density.mul(density).mul(dist).mul(dist).mul(k).negate()));

/** Puffs: instanced quads with `iPuff` (xyz centre, w radius) and `iShade` (shade 0 base..1 top, seed). */
function createPuffMaterial(windOffset: Vector3, far: number): CloudMaterial {
  const u = {
    uWindOffset: uniform(windOffset),
    uSunDir: uniform(new Vector3(0, 1, 0)),
    uLit: uniform(new Color(1, 1, 1)),
    uShadow: uniform(new Color(0.5, 0.52, 0.58)),
    uFogDensity: uniform(0.00005),
    uFar: uniform(far),
    uCamRight: uniform(new Vector3()),
    uCamUp: uniform(new Vector3()),
    uCamFwd: uniform(new Vector3()),
  };
  const puff = attribute<'vec4'>('iPuff', 'vec4');
  const shade = attribute<'vec2'>('iShade', 'vec2');
  const mat = new MeshBasicNodeMaterial({ name: 'CloudPuffs', transparent: true, depthWrite: false, blending: NormalBlending, fog: false });

  // Vertex stage: the quad faces the camera, two radii across (nothing shows beyond one radius); fade and distance are
  // per puff.
  const center = puff.xyz.add(u.uWindOffset);
  const r = puff.w;
  mat.positionNode = billboardLocal(center, positionGeometry.xy.mul(r));
  const dist = varying(length(center.sub(cameraPosition)), 'vPuffDist');
  // Fade when the camera gets close or inside.
  const fade = varying(smoothstep(r.mul(0.6), r.mul(2.2), length(center.sub(cameraPosition))), 'vPuffFade');
  const worldCenter = varying(center, 'vPuffCenter');

  const out = Fn(() => {
    const uv = positionGeometry.xy.toVar();
    const r2 = dot(uv, uv).toVar();
    Discard(r2.greaterThan(1));
    // A dense core with a soft, irregular rim reads as water vapour rather than a Gaussian smoke sprite. The
    // edge noise also shades the body. The outer cutoff stays inside the quad, noise excursion included.
    const q = uv.mul(1.7).add(shade.y.mul(17)).toVar();
    const nz = n2(q)
      .mul(0.5)
      .add(n2(q.mul(2.3).add(3)).mul(0.3))
      .add(n2(q.mul(5.1).add(7)).mul(0.2))
      .toVar();
    const rr = r2.sqrt().add(nz.sub(0.5).mul(0.42));
    const a = float(1).sub(smoothstep(0.3, 0.76, rr));
    // Sphere normal in world space for a puffy lit look.
    const nzv = max(0, float(1).sub(r2)).sqrt().toVar();
    const n = normalize(u.uCamRight.mul(uv.x).add(u.uCamUp.mul(uv.y)).sub(u.uCamFwd.mul(nzv)));
    const lambert = dot(n, u.uSunDir).mul(0.5).add(0.5);
    const height = clamp(shade.x.add(uv.y.mul(0.25)), 0, 1);
    const light = clamp(lambert.mul(0.65).add(height.mul(0.65)).sub(0.2).add(nz.sub(0.5).mul(0.3)), 0, 1);
    // Forward-scattering silver lining when looking toward the sun.
    const viewDir = normalize(worldCenter.sub(cameraPosition));
    const fwd = pow(max(dot(viewDir, u.uSunDir), 0), 6)
      .mul(float(1).sub(nzv))
      .mul(0.6);
    const col = mix(u.uShadow, u.uLit, light).add(u.uLit.mul(fwd));
    // Far fade.
    const alpha = a
      .mul(fade)
      .mul(0.92)
      .mul(float(1).sub(smoothstep(u.uFar.mul(0.75), u.uFar, dist)))
      .toVar();
    Discard(alpha.lessThan(0.004));
    const hazed = hazeMix(col, hazeColor.rgb, hazeAmountK(u.uFogDensity, dist, 0.55)).toVar();
    return vec4(hazed, alpha);
  })();
  mat.colorNode = out.rgb;
  mat.opacityNode = out.a;
  return withUniforms(mat, u);
}

/** Overcast decks: sheets of `uCol` with fbm coverage `uCover`, drifting with the wind. */
function createDeckMaterial(windOffset: Vector3, top: boolean): CloudMaterial {
  const u = {
    uWindOffset: uniform(windOffset),
    uCol: uniform(new Color()),
    uCover: uniform(0.8),
    uFogDensity: uniform(0.00005),
    uIsTop: uniform(top ? 1 : 0),
  };
  const mat = new MeshBasicNodeMaterial({ name: 'CloudDeck', transparent: true, depthWrite: false, side: DoubleSide, fog: false });
  const out = Fn(() => {
    const p = positionWorld.sub(u.uWindOffset).xz.div(2600).toVar();
    const d = fbm5(p);
    const cov = smoothstep(float(1).sub(u.uCover).sub(0.1), float(1).sub(u.uCover).add(0.25), d);
    // The GLSL measured this from the wind-shifted position, so the deck's haze drifted with mission time; the
    // distance to the camera is what was meant.
    const dist = length(positionWorld.sub(cameraPosition));
    const col = u.uCol.mul(float(0.82).add(fbm5(p.mul(3).add(2)).mul(0.3)));
    const f = hazeAmountK(u.uFogDensity, dist, 0.5).toVar();
    // Haze also thins the deck, so it never ends in a hard rim at the far edge.
    const hazed = hazeMix(col, hazeColor.rgb, f).toVar();
    return vec4(hazed, cov.mul(0.97).mul(float(1).sub(smoothstep(0.7, 1, f))));
  })();
  mat.colorNode = out.rgb;
  mat.opacityNode = out.a;
  return withUniforms(mat, u);
}

/** The overcast sheets are drawn before the puffs (10), the far one of the two first. */
const DECK_ORDER = 9;

/**
 * The white-out inside a cloud: extra haze density (1/m) and the share of the fog colour that is the cloud's inside
 * colour, from the AI's cloud density at the camera (`densityAt`). The billboard clouds draw nothing round a camera
 * inside them, so the haze does it. The volumetric clouds' march draws the cloud round the camera itself; a white-out
 * there painted everything behind the cloud a pale colour the cloud didn't have, which showed as hard-edged pale
 * patches wherever the march's cloud was thinner than the AI's. Asked every frame, it writes one object, made once: read
 * it before the next call.
 */
export function inCloudWhiteOut(inside: number, volumetric: boolean): Readonly<{ density: number; colorShare: number }> {
  const on = !volumetric && inside > 0;
  WHITE_OUT.density = on ? inside * 0.012 : 0;
  WHITE_OUT.colorShare = on ? Math.min(1, inside * 1.5) : 0;
  return WHITE_OUT;
}
const WHITE_OUT = { density: 0, colorShare: 0 };

export class CloudLayer {
  readonly group = new Group();
  readonly insideColor = new Color(0.8, 0.82, 0.85);
  private readonly geo: InstancedBufferGeometry;
  private readonly puffAttr: InstancedBufferAttribute;
  private readonly shadeAttr: InstancedBufferAttribute;
  private readonly mat: CloudMaterial;
  private readonly mesh: Mesh;
  private readonly deckBase: Mesh;
  private readonly deckTop: Mesh;
  private readonly cells = new Map<string, Cloud[]>();
  private weather: Weather = { cloudCover: 0, cloudBaseM: 1500, cloudTopM: 2200, wind: [0, 0, 0], visibilityM: 30000, turbulence: 0 };
  private field = new CloudField(this.weather);
  /** Mission time of the last update (the drift is wind × time). */
  private time = 0;
  private readonly windOffset = new Vector3();
  private lastBuild = new Vector3(1e9, 0, 0);
  private sortTimer = 0;
  private visible: Puff[] = [];
  /** The ray-marched clouds, or null on presets that keep the sprites. */
  readonly volumetric: VolumetricClouds | null;
  /** 1 until the clouds can be drawn as they will look (tools that wait for streaming read it). */
  pendingCount = 1;
  /** Resolves when the clouds can be drawn as they will look (the volumetric noise is built). */
  readonly ready: Promise<void>;

  constructor(
    private readonly q: QualityPreset,
    hazeFor?: (rgb: Node<'vec3'>, distance: Node<'float'>, dir: Node<'vec3'>) => Node<'vec3'>,
    /** The ground cloud shadow (cloudShadowNodes.ts), for shafts of sunlight. */
    shadow?: (xz: Node<'vec2'>) => Node<'float'>,
    /** Ground cloud shadows to draw from the volumetric clouds (CloudShadows.useGpu), if any. */
    shadows?: CloudShadows,
  ) {
    this.group.name = 'clouds';
    this.volumetric = q.volumetricClouds
      ? new VolumetricClouds(q, q.volumetricClouds, this.weather, hazeFor ?? ((rgb) => rgb), shadow ?? null, shadows ?? null)
      : null;
    this.ready = this.volumetric?.ready ?? Promise.resolve();
    void this.ready.then(() => (this.pendingCount = 0));
    if (this.volumetric) this.group.add(this.volumetric.group);
    const quad = new PlaneGeometry(2, 2);
    this.geo = new InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.puffAttr = new InstancedBufferAttribute(new Float32Array(q.cloudPuffBudget * 4), 4);
    this.shadeAttr = new InstancedBufferAttribute(new Float32Array(q.cloudPuffBudget * 2), 2);
    // Not DynamicDrawUsage: three r188 uploads such a buffer for every render() call, changed or not. Rebuilds set needsUpdate.
    this.geo.setAttribute('iPuff', this.puffAttr);
    this.geo.setAttribute('iShade', this.shadeAttr);
    this.geo.instanceCount = 0;
    this.mat = createPuffMaterial(this.windOffset, q.cloudRadius);
    this.mesh = new Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.group.add(this.mesh);

    const mkDeck = (top: boolean) => {
      const m = new Mesh(
        new PlaneGeometry(2 * q.cloudRadius, 2 * q.cloudRadius, 1, 1).rotateX(top ? -Math.PI / 2 : Math.PI / 2),
        createDeckMaterial(this.windOffset, top),
      );
      m.frustumCulled = false;
      m.renderOrder = DECK_ORDER;
      m.visible = false;
      this.group.add(m);
      return m;
    };
    this.deckBase = mkDeck(false);
    this.deckTop = mkDeck(true);
  }

  /**
   * `light` (the sun's linear colour times its intensity, the sky's parameters and the ground's colour) lights the
   * volumetric clouds; the sprites don't need it.
   */
  setWeather(w: Weather, sunDir: Vector3, overcast: number, light?: { sun: Vector3; sky: SkyParams; ground: Vector3 }): void {
    if (this.volumetric && light) this.volumetric.setWeather(w, sunDir, light.sun, light.sky, light.ground);
    const changed =
      w.cloudCover !== this.weather.cloudCover || w.cloudBaseM !== this.weather.cloudBaseM || w.cloudTopM !== this.weather.cloudTopM;
    this.weather = w;
    if (changed || w.wind.some((v, i) => v !== this.field.weather.wind[i])) this.field = new CloudField(w);
    const u = this.mat.uniforms;
    u.uSunDir.value.copy(sunDir);
    const el = Math.max(0, sunDir.y);
    const warm = Math.max(0, 1 - el / 0.45);
    // Lit side: white → gold at low sun; shadow side: blue-grey, darker when overcast.
    const lit = new Color(1.25, 1.2 - 0.25 * warm, 1.15 - 0.5 * warm).multiplyScalar(0.45 + 0.55 * Math.min(1, el / 0.25));
    lit.multiplyScalar(1 - 0.35 * overcast);
    u.uLit.value.copy(lit);
    u.uShadow.value.setRGB(0.42, 0.44, 0.5).multiplyScalar((0.45 + 0.55 * Math.min(1, el / 0.25)) * (1 - 0.3 * overcast));
    u.uFogDensity.value = 2.0 / Math.max(2000, w.visibilityM);
    this.insideColor
      .setRGB(0.78, 0.8, 0.83)
      .multiplyScalar(0.5 + 0.5 * Math.min(1, el / 0.3))
      .multiplyScalar(1 - 0.3 * overcast);
    for (const [deck, top] of [
      [this.deckBase, false],
      [this.deckTop, true],
    ] as const) {
      const du = (deck.material as CloudMaterial).uniforms;
      du.uCover.value = Math.min(1, (w.cloudCover - 0.55) * 2.2);
      du.uFogDensity.value = u.uFogDensity.value;
      du.uCol.value.copy(top ? lit : u.uShadow.value.clone().multiplyScalar(1.15));
      deck.visible = w.cloudCover > 0.6 && !this.volumetric;
    }
    if (changed) {
      this.cells.clear();
      this.lastBuild.set(1e9, 0, 0);
    }
  }

  private cloudsInCell(ix: number, iz: number): Cloud[] {
    const key = `${ix},${iz}`;
    let list = this.cells.get(key);
    if (list) return list;
    list = [];
    for (const body of this.field.bodiesInCell(ix, iz)) list.push({ ...body, puffs: puffsOf(body) });
    this.cells.set(key, list);
    return list;
  }

  /** `time` is mission time: the clouds sit where src/world/clouds.ts says they are. */
  update(dt: number, camera: Camera, time: number): void {
    const w = this.weather;
    this.time = time;
    this.windOffset.set(w.wind[0] * time, 0, w.wind[2] * time);
    const cam = camera.position;
    const u = this.mat.uniforms;
    camera.matrixWorld.extractBasis(u.uCamRight.value, u.uCamUp.value, u.uCamFwd.value);
    (u.uCamFwd.value as Vector3).negate(); // camera looks down -Z
    for (const deck of [this.deckBase, this.deckTop]) {
      const top = deck === this.deckTop;
      deck.position.set(cam.x, top ? w.cloudBaseM + (w.cloudTopM - w.cloudBaseM) * 0.6 : w.cloudBaseM + 60, cam.z);
    }
    // The sheet on the camera's side of the cloud lies over the other. Left to three, which sorts by how far ahead
    // their centers are, the two changed places whenever the nose crossed the horizon, since both centers are straight
    // above or below the camera: an overcast sky jumped between light and dark.
    const above = cam.y > (this.deckBase.position.y + this.deckTop.position.y) / 2;
    this.deckBase.renderOrder = above ? DECK_ORDER : DECK_ORDER + 0.5;
    this.deckTop.renderOrder = above ? DECK_ORDER + 0.5 : DECK_ORDER;
    if (w.cloudCover <= 0.02 || this.volumetric) {
      this.geo.instanceCount = 0;
      return;
    }
    // Cells in the drifting frame.
    const lx = cam.x - this.windOffset.x;
    const lz = cam.z - this.windOffset.z;
    const local = new Vector3(lx, cam.y, lz);
    if (local.distanceTo(this.lastBuild) > 1500) {
      this.lastBuild.copy(local);
      const R = this.q.cloudRadius;
      const rc = Math.ceil(R / CELL);
      const cx = Math.floor(lx / CELL),
        cz = Math.floor(lz / CELL);
      const vis: Puff[] = [];
      const all: { cl: Cloud; d: number }[] = [];
      for (let i = -rc; i <= rc; i++)
        for (let j = -rc; j <= rc; j++) {
          const ccx = (cx + i + 0.5) * CELL,
            ccz = (cz + j + 0.5) * CELL;
          if (Math.hypot(ccx - lx, ccz - lz) > R + CELL) continue;
          for (const cl of this.cloudsInCell(cx + i, cz + j)) {
            const d = Math.hypot(cl.cx - lx, cl.cz - lz);
            if (d < R) all.push({ cl, d });
          }
        }
      // Nearest clouds first; distant ones use fewer, larger puffs (LOD).
      all.sort((a, b) => a.d - b.d);
      const budget = this.q.cloudPuffBudget;
      for (const { cl, d } of all) {
        const stride = d < 10_000 ? 1 : d < 22_000 ? 2 : 4;
        const grow = stride === 1 ? 1 : stride === 2 ? 1.3 : 1.65;
        for (let k = 0; k < cl.puffs.length && vis.length < budget; k += stride) {
          const p = cl.puffs[k];
          vis.push(stride === 1 ? p : { ...p, r: p.r * grow });
        }
        if (vis.length >= budget) break;
      }
      // Drop old cells far away.
      if (this.cells.size > 1500) this.cells.clear();
      this.visible = vis;
      this.sortTimer = 0;
    }
    this.sortTimer -= dt;
    if (this.sortTimer <= 0) {
      this.sortTimer = 0.25;
      const vis = this.visible;
      const d = new Float32Array(vis.length);
      for (let i = 0; i < vis.length; i++) {
        const p = vis[i];
        const dx = p.x - lx,
          dy = p.y - cam.y,
          dz = p.z - lz;
        d[i] = dx * dx + dy * dy + dz * dz;
      }
      const order = Array.from(vis.keys()).sort((a, b) => d[b] - d[a]);
      const pa = this.puffAttr.array as Float32Array;
      const sa = this.shadeAttr.array as Float32Array;
      order.forEach((k, i) => {
        const p = vis[k];
        pa[i * 4] = p.x;
        pa[i * 4 + 1] = p.y;
        pa[i * 4 + 2] = p.z;
        pa[i * 4 + 3] = p.r;
        sa[i * 2] = p.shade;
        sa[i * 2 + 1] = p.seed;
      });
      this.puffAttr.needsUpdate = true;
      this.shadeAttr.needsUpdate = true;
      this.geo.instanceCount = vis.length;
    }
  }

  /** Draw what the volumetric clouds keep from frame to frame again in the next one (VolumetricClouds). */
  drawAfresh(): void {
    this.volumetric?.drawAfresh();
  }

  /** Volumetric clouds: march and accumulate for this frame's camera, before the scene is drawn. */
  prepare(renderer: WebGPURenderer, camera: Camera): void {
    // Hidden (perf:layers leaves the clouds out): no march either.
    if (this.group.visible) this.volumetric?.render(renderer, camera, this.time);
  }

  /** 0..1 cloud density at a world position (for in-cloud fog). */
  densityAt(p: Vector3): number {
    return this.field.densityAt(p.x, p.y, p.z, this.time);
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
    this.volumetric?.dispose();
  }
}
