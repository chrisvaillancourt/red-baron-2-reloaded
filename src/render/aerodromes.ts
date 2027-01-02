/**
 * Aerodromes active on the mission date: Bessonneau canvas hangars, bell
 * tents, wooden huts, fuel drums, a landing "T" and a windsock that follows
 * the wind. Placed on the (flattened) terrain from src/data/aerodromes.ts.
 */
import {
  BoxGeometry,
  CanvasTexture,
  RepeatWrapping,
  SRGBColorSpace,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Weather } from '../core/types';
import { aerodromesActiveOn, type AerodromeWorld } from '../data/aerodromes';
import { terrainHeightAt } from '../world/terrain';
import { bakeStatic } from './objects/bakeStatic';
import { ON_GROUND } from './groundLayers';
import { lieOnGround } from './nodes/shared';
import { settle } from './nodes/settled';
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  materialColor,
  materialOpacity,
  min,
  mix,
  renderGroup,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { movesByItself, StillGroup } from './stillGroup';
import { SnowTopMaterial } from './snowTop';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;

// Value noise for the worn grass, the same arithmetic as the GLSL it replaces, so the bare patches stay put.
const aeroHash = Fn(([p]: [V2]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({ name: 'aeroHash', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

const aeroNoise = Fn(([p]: [V2]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3).sub(f.mul(2)));
  return mix(mix(aeroHash(i), aeroHash(i.add(vec2(1, 0))), u.x), mix(aeroHash(i.add(vec2(0, 1))), aeroHash(i.add(vec2(1, 1))), u.x), u.y);
}).setLayout({ name: 'aeroNoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

const LUMA = vec3(0.3, 0.55, 0.15);

/**
 * The landing ground's pattern on the 560 m × (runway + 120 m) decal, from its uv: the grass color (map ×
 * color) made a little grayer with patchy growth, worn toward dry earth along the landing lane by the T and on
 * the apron before the hangars, and the alpha of a ragged, feathered edge about 25 m wide into the fields.
 */
export function wornGrass(grass: V3, p: V2): { color: V3; alpha: F; wear: F; noise: F } {
  const x = p.x.mul(560).sub(280); // meters across the field
  const n1 = aeroNoise(p.mul(vec2(14, 22)))
    .mul(0.65)
    .add(aeroNoise(p.mul(vec2(37, 55)).add(3)).mul(0.35));
  const n2 = aeroNoise(p.mul(vec2(90, 140)).add(7));
  // Less golf course: a little grayer, with patchy growth.
  const c = mix(vec3(dot(grass, LUMA)), grass, 0.8).mul(n1.mul(0.26).add(0.86));
  // The landing lane near the T, worn toward dry earth, heaviest at the touchdown ends.
  const lt = x.add(30).add(n1.sub(0.5).mul(40)).div(55);
  const lane = exp(lt.mul(lt).negate());
  const ends = smoothstep(0.18, 0.42, abs(p.y.sub(0.5)))
    .mul(0.45)
    .add(0.55);
  const apron = smoothstep(70, 110, x)
    .mul(float(1).sub(smoothstep(190, 230, x)))
    .mul(float(1).sub(smoothstep(0.12, 0.2, abs(p.y.sub(0.5)))));
  const wear = clamp(
    lane
      .mul(ends)
      .mul(n1.mul(0.6).add(0.3))
      .add(apron.mul(n1.mul(0.5).add(0.35))),
    0,
    1,
  );
  // Dry, trampled earth at the grass's own brightness, a little darker (never frosty).
  const worn = vec3(1.12, 0.98, 0.7).mul(dot(c, LUMA)).mul(n2.mul(0.16).add(0.82));
  // Ragged, feathered edge (about 25 m) into the surrounding ground.
  const e = min(min(p.x, float(1).sub(p.x)).mul(560), min(p.y, float(1).sub(p.y)).mul(700));
  return { color: mix(c, worn, wear.mul(0.7)), alpha: smoothstep(0, 24, e.add(n1.sub(0.5).mul(22))), wear, noise: n1 };
}

/** Mown-grass stripes (tileable greyscale, tinted by material color). */
function mownTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  // Alternating mower bands with fine grass noise. A seeded LCG (not a sine hash,
  // whose diagonal structure aliased into chevrons at grazing angles), then a
  // slight blur so the texture mips cleanly.
  let s = 1234567;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296;
  const img = ctx.createImageData(256, 256);
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      const band = Math.floor(x / 32) % 2 === 0 ? 228 : 214;
      const n = band + Math.round((rnd() - 0.5) * 16);
      const k = (y * 256 + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = n;
      img.data[k + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  ctx.filter = 'blur(0.8px)';
  ctx.drawImage(c, 0, 0);
  ctx.filter = 'none';
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(560 / 64, 12);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Bessonneau hangar: wooden frame with a canvas roof of shallow arched profile. Its faces look outward: inside out, it shades itself. */
export function bessonneauGeometry(): BufferGeometry {
  const w = 20,
    d = 24,
    wallH = 3.2,
    ridge = 8.2;
  const segs = 10;
  const pos: number[] = [];
  // Profile: vertical walls to wallH then an ogee-ish curve to the ridge.
  const prof: [number, number][] = [];
  prof.push([-w / 2, 0], [-w / 2, wallH]);
  for (let i = 1; i < segs; i++) {
    const t = i / segs;
    const x = -w / 2 + t * w;
    const y = wallH + (ridge - wallH) * Math.sin(t * Math.PI) ** 0.8;
    prof.push([x, y]);
  }
  prof.push([w / 2, wallH], [w / 2, 0]);
  for (let i = 0; i < prof.length - 1; i++) {
    const [x0, y0] = prof[i];
    const [x1, y1] = prof[i + 1];
    pos.push(x0, y0, -d / 2, x1, y1, d / 2, x1, y1, -d / 2, x0, y0, -d / 2, x0, y0, d / 2, x1, y1, d / 2);
  }
  // Back wall (closed) as a fan.
  for (let i = 1; i < prof.length - 1; i++) {
    const [x0, y0] = prof[i];
    const [x1, y1] = prof[i + 1];
    pos.push(0, 0, -d / 2, x0, y0, -d / 2, x1, y1, -d / 2);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

function hut(): BufferGeometry {
  const b = new BoxGeometry(6, 2.6, 12).translate(0, 1.3, 0);
  const r = new BoxGeometry(6.6, 0.2, 12.6).translate(0, 2.7, 0);
  b.deleteAttribute('uv');
  r.deleteAttribute('uv');
  return mergeGeometries([b, r]);
}

function tent(): BufferGeometry {
  const c = new ConeGeometry(2.4, 3, 10, 1, false);
  c.translate(0, 1.5, 0);
  return c;
}

export class AerodromeLayer {
  readonly group = new StillGroup();
  // Hangars, huts and tents take the day's snow on their roofs (snowTop.ts). Settled: they stand still, and besides
  // the camera they read only the snow, which is in renderGroup.
  private readonly canvasMat = settle(new SnowTopMaterial({ color: 0xb1a584, roughness: 0.95, side: DoubleSide }, 0.9));
  private readonly germanCanvasMat = settle(new SnowTopMaterial({ color: 0x8d8876, roughness: 0.95, side: DoubleSide }, 0.9));
  private readonly woodMat = settle(new SnowTopMaterial({ color: 0x5b4632, roughness: 0.9 }, 0.9));
  private readonly tentMat = settle(new SnowTopMaterial({ color: 0xc4b894, roughness: 0.95 }, 0.8));
  private readonly sockMat = new MeshStandardMaterial({ color: 0xe0dcd0, roughness: 0.8, side: DoubleSide });
  private readonly grassMat = lieOnGround(new MeshStandardNodeMaterial({ map: mownTexture(), roughness: 0.95, color: 0x6e8a44 }));
  private readonly markMat = lieOnGround(new MeshStandardNodeMaterial({ color: 0xe8e4d8, roughness: 0.9 }));
  /** In renderGroup: the grass material is settled. */
  private readonly snow = uniform(0).setGroup(renderGroup);
  private readonly drumMat = new MeshStandardMaterial({ color: 0x3a3d33, roughness: 0.6, metalness: 0.3 });

  /** Lit materials, for renderer-wide shading such as cloud shadows. */
  litMaterials(): Material[] {
    return [this.canvasMat, this.germanCanvasMat, this.woodMat, this.tentMat, this.sockMat, this.grassMat, this.markMat, this.drumMat];
  }
  private readonly hangarGeo = bessonneauGeometry();
  private readonly hutGeo = hut();
  private readonly tentGeo = tent();
  /** The buildings and stores by hangar count and side, baked once and shared by every field like it. */
  private readonly camps = new Map<string, Mesh[]>();
  /** Each windsock's pivot, and the heading of the field it stands on. */
  private readonly socks: { pivot: Group; fieldRot: number }[] = [];
  private t = 0;

  constructor(date: string) {
    this.group.name = 'aerodromes';
    this.wearGrass();
    this.build(date);
  }

  setDate(date: string): void {
    this.group.clear();
    this.socks.length = 0;
    this.build(date);
  }

  private build(date: string): void {
    for (const a of aerodromesActiveOn(date)) this.group.add(this.buildField(a));
  }

  private buildField(a: AerodromeWorld): Group {
    const g = new Group();
    g.name = `aerodrome:${a.id}`;
    const y = terrainHeightAt(a.x, a.z);
    g.position.set(a.x, y, a.z);
    // Local frame: runway along local -Z (heading), hangars to the right side.
    g.rotation.y = -(a.runwayHeadingDeg * Math.PI) / 180;
    g.add(...this.camp(3 + (a.id.length % 3), a.side).map((m) => m.clone()));
    // Mown landing ground (the field is flattened, so a flat decal sits on it), in squares of about 80 m, because
    // each corner is raised by its own distance.
    const length = a.runwayLength + 120;
    const grass = new Mesh(new PlaneGeometry(560, length, 7, Math.round(length / 80)).rotateX(-Math.PI / 2), this.grassMat);
    grass.position.y = ON_GROUND.grass;
    grass.receiveShadow = true;
    // Before other transparents (canopy glass, muzzle flashes) so it never covers them.
    grass.renderOrder = -1;
    g.add(grass);
    // Landing T at the downwind end of the strip (allied practice; harmless on German fields).
    const T = new Group();
    const bar = new Mesh(new PlaneGeometry(1.5, 12).rotateX(-Math.PI / 2), this.markMat);
    const top = new Mesh(new PlaneGeometry(10, 1.5).rotateX(-Math.PI / 2), this.markMat);
    top.position.z = -6;
    T.add(bar, top);
    const mark = bakeStatic(T)[0];
    mark.position.set(-40, ON_GROUND.landingMark, a.runwayLength / 2 - 60);
    g.add(mark);
    // Windsock
    const sock = new Group();
    const pole = new Mesh(new CylinderGeometry(0.08, 0.12, 7, 6), this.woodMat);
    pole.position.y = 3.5;
    const cone = new Mesh(new ConeGeometry(0.45, 3, 10, 1, true).rotateZ(Math.PI / 2).translate(1.5, 0, 0), this.sockMat);
    const pivot = movesByItself(new Group());
    pivot.position.y = 6.8;
    pivot.add(cone);
    sock.add(pole, pivot);
    sock.position.set(100, 0, -a.runwayLength / 2);
    g.add(sock);
    this.socks.push({ pivot, fieldRot: g.rotation.y });
    return g;
  }

  /** Hangars, huts, tents and fuel drums, to the right of the strip. */
  private camp(hangars: number, side: AerodromeWorld['side']): Mesh[] {
    const key = `${hangars}:${side}`;
    let baked = this.camps.get(key);
    if (!baked) this.camps.set(key, (baked = bakeStatic(this.buildCamp(hangars, side))));
    return baked;
  }

  private buildCamp(nH: number, side: AerodromeWorld['side']): Group {
    const g = new Group();
    const canvas = side === 'central' ? this.germanCanvasMat : this.canvasMat;
    for (let i = 0; i < nH; i++) {
      const h = new Mesh(this.hangarGeo, canvas);
      // Hangar mouths face the strip (-X).
      h.rotation.y = Math.PI / 2;
      h.position.set(150, 0, -((nH - 1) / 2) * 26 + i * 26);
      h.castShadow = true;
      h.receiveShadow = true;
      g.add(h);
    }
    for (let i = 0; i < 3; i++) {
      const m = new Mesh(this.hutGeo, this.woodMat);
      m.position.set(200, 0, -60 + i * 40);
      m.castShadow = true;
      g.add(m);
    }
    for (let i = 0; i < 8; i++) {
      const t = new Mesh(this.tentGeo, this.tentMat);
      t.position.set(235 + (i % 2) * 9, 0, -40 + Math.floor(i / 2) * 11);
      t.castShadow = true;
      g.add(t);
    }
    const drum = new CylinderGeometry(0.3, 0.3, 0.9, 8);
    for (let i = 0; i < 10; i++) {
      const d = new Mesh(drum, this.drumMat);
      d.position.set(135 + (i % 3) * 0.7, 0.45, 60 + Math.floor(i / 3) * 0.7);
      g.add(d);
    }
    return g;
  }

  /**
   * Make the landing ground look used: patchy growth, a worn landing lane, a scuffed
   * apron in front of the hangars, and a feathered, ragged edge into the fields
   * around it instead of a hard-edged carpet.
   */
  /** The landing ground blends into the fields at its edge: transparent, drawn before other transparents, no depth write. */
  private wearGrass(): void {
    const m = this.grassMat;
    m.name = 'aerodrome-grass';
    m.transparent = true;
    m.depthWrite = false;
    const worn = wornGrass(materialColor.rgb, uv());
    // Snow on the landing ground (as on the fields around it, groundState.ts): trodden grey and dirty where the
    // aircraft land and stand.
    const snow = vec3(0.64, 0.66, 0.7).mul(worn.noise.mul(0.1).add(0.95));
    const trodden = mix(snow.mul(0.82), worn.color, worn.wear.mul(0.55));
    m.colorNode = vec4(mix(worn.color, trodden, this.snow), 1);
    m.opacityNode = materialOpacity.mul(worn.alpha);
    settle(m); // still ground; three watches the color and opacity it reads
  }

  /** Snow lying on the landing grounds, 0..1 (0 on Low, as the fields). */
  setSnow(k: number): void {
    this.snow.value = k;
  }

  /** Tint the mown grass to the season palette. */
  setGrassColor(hex: string): void {
    this.grassMat.color.set(hex).multiplyScalar(1.12);
  }

  update(dt: number, weather: Weather): void {
    this.t += dt;
    const [wx, , wz] = weather.wind;
    const speed = Math.hypot(wx, wz);
    for (const { pivot, fieldRot } of this.socks) {
      // Sock points downwind (the direction the wind blows toward).
      const worldAng = Math.atan2(-wz, wx);
      pivot.rotation.y = worldAng - fieldRot + Math.sin(this.t * 3.1) * 0.08;
      pivot.rotation.z = -Math.max(0, 1.2 - speed * 0.15) + Math.sin(this.t * 4.3) * 0.05;
      this.group.moved(pivot);
    }
  }
}
