/**
 * The distant version of an aircraft: one mesh with a color at each triangle, drawn instead of the
 * detailed model while the aircraft is small on screen (docs/models.md, "Runtime").
 *
 * The shape is worked out once per aircraft type from its template and shared. Each aircraft gets its
 * own colors (its livery, charred by zone) and its own index (a lost wing or tail leaves it).
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Frustum,
  Matrix3,
  Matrix4,
  Mesh,
  Sphere,
  SRGBColorSpace,
  Vector3,
  type Camera,
  type Material,
  type Object3D,
  type OrthographicCamera,
  type PerspectiveCamera,
  type Texture,
} from 'three';
import { BREAKING_PARTS, zoneOf, type BreakingPart, type ZoneGroup } from './parts';

/** Wingspan in device pixels below which the distant version is drawn, and above which the detailed one is again. */
export const DISTANT_BELOW_PX = 14;
export const DETAILED_ABOVE_PX = 16;

/** Whether to draw the detailed version, given what was drawn last and the wingspan on screen (px). */
export function showDetailed(wasDetailed: boolean, spanPx: number): boolean {
  return wasDetailed ? spanPx >= DISTANT_BELOW_PX : spanPx > DETAILED_ABOVE_PX;
}

const _inView = new Vector3();
const _viewProjection = new Matrix4();
const _frustum = new Frustum();
const _around = new Sphere();

/**
 * The most device pixels a wingspan (m) at world position `at` can cover in `camera`'s picture, `heightPx`
 * tall: zoom counts, and so does the stretch off the middle of the picture. Drawn `r` metres away and `z`
 * along the view, a length across the line of sight covers up to `span × focal × r / z²` pixels, the
 * straight-line figure in the middle and more towards the edges. NaN where nothing within a wingspan of
 * `at` is in view (behind or beside the camera): nothing of the aircraft is drawn there. The camera's
 * matrices must be current, as they are while three collects what to draw.
 */
export function spanPixels(span: number, at: Vector3, camera: Camera, heightPx: number): number {
  const persp = camera as PerspectiveCamera;
  if (persp.isPerspectiveCamera) {
    _viewProjection.multiplyMatrices(persp.projectionMatrix, persp.matrixWorldInverse);
    // The camera's own depth convention, as three passes it: without it the far plane is missed on reversed depth.
    _frustum.setFromProjectionMatrix(_viewProjection, persp.coordinateSystem, persp.reversedDepth);
    if (!_frustum.intersectsSphere(_around.set(at, span))) return NaN;
    const p = _inView.copy(at).applyMatrix4(persp.matrixWorldInverse);
    const z = -p.z;
    if (z <= 0) return Infinity; // Level with the camera, and in view: it is close.
    const tanV = Math.tan((persp.fov * Math.PI) / 360) / persp.zoom;
    const tanH = tanV * persp.aspect;
    // Off the picture's corner (its centre out of view, a wing in it), count it as at the corner.
    const stretch = Math.min(p.length() / z, Math.sqrt(1 + tanV * tanV + tanH * tanH));
    const focal = heightPx / 2 / tanV;
    return ((span * focal) / z) * stretch;
  }
  const ortho = camera as OrthographicCamera;
  if (ortho.isOrthographicCamera) return (span * heightPx * ortho.zoom) / (ortho.top - ortho.bottom);
  return Infinity;
}

const ZONES: readonly ZoneGroup[] = ['leftWing', 'rightWing', 'tail', 'fuselage', 'engine'];
const PARTS: readonly BreakingPart[] = ['leftWing', 'rightWing', 'tail'];

/**
 * Parts nobody can see when the wingspan is a dozen pixels: the gauges, wires, guns, crew, bombs and
 * their racks, propeller blades (the discs stand in for them) and the small `…Detail` parts of the finer
 * models (cockpit fittings, engine valve gear, rotary fins, shock cords). The coaming and the cockpit's tub
 * stay: they close the opening in the fuselage, which would otherwise show the sky. `Fixed_` meshes are
 * the merged copies of fixed parts (parts.ts); the shape is built from the originals instead.
 */
const LEFT_OUT = /^(Gauge_|Wires|Guns|Gun_|Muzzle_|Pilot|Gunner|PropBlades|Bomb|Fixed_|\w*Detail(_\d+)?$)/;
const LEFT_OUT_MATERIALS = /^(Glass|Gauge)/;

/**
 * Materials the detailed model draws on both sides (aircraftVisual.ts): the fuselage, tail and cowling
 * liveries, which are open or single sheets in places, and leather. The distant version's material is
 * single-sided, so their triangles go in twice, the second time facing the other way. Everything else
 * is drawn on its front only, as in the detailed model: a wing's underside must not show through its top.
 */
export const BOTH_SIDES = /^(Livery_(Fuselage|Tail|Cowling)|Leather)$/;

/** One material of the template's parts, whose look each aircraft chooses (`Paint`). */
export interface DistantSource {
  /** Its name without Blender's `.001` suffix. */
  readonly name: string;
  readonly material: Material;
}

/** The shape of a type's distant version, shared by every aircraft of the type. Three corners per triangle. */
export interface DistantShape {
  readonly triangles: number;
  readonly position: Float32Array;
  readonly normal: Float32Array;
  /** Texture coordinates of each corner (0 where the part has none). */
  readonly uv: Float32Array;
  /** Per triangle: which of `sources` it was drawn with. */
  readonly source: Uint16Array;
  /** Per triangle: its damage zone, as an index into ZONES. */
  readonly zone: Uint8Array;
  /** Per triangle: 0, or 1 + the index in PARTS of the part it breaks off with. */
  readonly part: Uint8Array;
  readonly sources: readonly DistantSource[];
  readonly sphere: Sphere;
}

function leftOut(o: Object3D, root: Object3D): boolean {
  for (let p: Object3D | null = o; p && p !== root; p = p.parent) if (LEFT_OUT.test(p.name)) return true;
  return false;
}

function partOf(o: Object3D, root: Object3D): number {
  for (let p: Object3D | null = o; p && p !== root; p = p.parent)
    for (let k = 0; k < PARTS.length; k++) if (BREAKING_PARTS[PARTS[k]].test(p.name)) return k + 1;
  return 0;
}

const CORNERS = [0, 1, 2] as const;
const MIRRORED = [0, 2, 1] as const;

const shapes = new WeakMap<Object3D, DistantShape>();

/** The distant shape of a template, worked out the first time and then cached with it. */
export function distantShape(template: Object3D): DistantShape {
  let s = shapes.get(template);
  if (!s) shapes.set(template, (s = buildDistantShape(template)));
  return s;
}

/** Every visible surface of the model in its rest pose, in `root`'s frame, as separate triangles. */
export function buildDistantShape(root: Object3D): DistantShape {
  root.updateWorldMatrix(true, true);
  const toRoot = root.matrixWorld.clone().invert();
  const sources: DistantSource[] = [];
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const source: number[] = [];
  const zone: number[] = [];
  const part: number[] = [];
  const m = new Matrix4();
  const nm = new Matrix3();
  const v = new Vector3();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || leftOut(mesh, root)) return;
    const g = mesh.geometry;
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const index = g.getIndex();
    const count = index ? index.count : p.count;
    m.multiplyMatrices(toRoot, mesh.matrixWorld);
    nm.getNormalMatrix(m);
    // A mirrored part turns its triangles round; three draws it the other way round too.
    const order = m.determinant() < 0 ? MIRRORED : CORNERS;
    const z = ZONES.indexOf(zoneOf(mesh));
    const k = partOf(mesh, root);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = Array.isArray(mesh.material) ? g.groups : [{ start: 0, count, materialIndex: 0 }];
    for (const grp of groups) {
      const mat = mats[grp.materialIndex ?? 0];
      if (!mat) continue;
      const name = mat.name.replace(/\.\d+$/, '');
      if (LEFT_OUT_MATERIALS.test(name)) continue;
      let s = sources.findIndex((x) => x.material === mat);
      if (s < 0) s = sources.push({ name, material: mat }) - 1;
      const end = Math.min(count, grp.start + grp.count);
      const faces = BOTH_SIDES.test(name) ? 2 : 1;
      for (let i = grp.start; i + 2 < end; i += 3) {
        for (let face = 0; face < faces; face++) {
          const back = face === 1;
          for (const c of back ? (order === CORNERS ? MIRRORED : CORNERS) : order) {
            const vi = index ? index.getX(i + c) : i + c;
            v.fromBufferAttribute(p, vi).applyMatrix4(m);
            pos.push(v.x, v.y, v.z);
            if (n) v.fromBufferAttribute(n, vi).applyMatrix3(nm).normalize();
            else v.set(0, 1, 0);
            if (back) v.negate();
            nrm.push(v.x, v.y, v.z);
            uvs.push(uv ? uv.getX(vi) : 0, uv ? uv.getY(vi) : 0);
          }
          source.push(s);
          zone.push(z);
          part.push(k);
        }
      }
    }
  });
  const position = new Float32Array(pos);
  const sphere = new Sphere().setFromPoints(
    Array.from({ length: position.length / 3 }, (_, i) => new Vector3().fromArray(position, i * 3)),
  );
  return {
    triangles: source.length,
    position,
    normal: new Float32Array(nrm),
    uv: new Float32Array(uvs),
    source: Uint16Array.from(source),
    zone: Uint8Array.from(zone),
    part: Uint8Array.from(part),
    sources,
    sphere,
  };
}

/** The pixels of a texture, RGBA bytes, top row first (glTF's way round). */
export interface Texels {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayLike<number>;
}
export type TexelReader = (texture: Texture) => Texels | null;

const SMALL = 64;
const texelCache = new WeakMap<Texture, Texels | null>();

/**
 * A small copy of a canvas or image texture's pixels, read once and cached with the texture (livery
 * textures are cached per livery). Null where there's nothing to read, as in Node.
 */
export const readTexels: TexelReader = (texture) => {
  if (texelCache.has(texture)) return texelCache.get(texture)!;
  let out: Texels | null = null;
  const img = texture.image as { data?: ArrayLike<number>; width?: number; height?: number } | null;
  if (img && img.data && img.width && img.height) out = { width: img.width, height: img.height, data: img.data };
  else if (img && img.width && img.height && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = Math.min(SMALL, img.width);
    c.height = Math.min(SMALL, img.height);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img as CanvasImageSource, 0, 0, c.width, c.height);
      out = { width: c.width, height: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
    }
  }
  texelCache.set(texture, out);
  return out;
};

/** How an aircraft paints one source: its color, the texture it multiplies, and whether it chars with its zone. */
export interface Paint {
  color: Color;
  map: Texture | null;
  chars: boolean;
}

const CHAR = new Color(0x2a2018);
/** Charring moves in steps of this much, so the colors are sent again only a few times in a fight. */
export const CHAR_STEP = 1 / 16;
const _c = new Color();
const _t = new Color();

/** One aircraft's distant version. */
export class DistantAircraft {
  readonly mesh: Mesh;
  private readonly shape: DistantShape;
  /** Per triangle, linear RGB before charring. */
  private readonly base: Float32Array;
  private readonly chars: Uint8Array;
  private readonly color: BufferAttribute;
  private readonly index: BufferAttribute;
  private readonly charLevel = new Float32Array(ZONES.length);
  private readonly lost = new Set<number>();

  constructor(shape: DistantShape, paint: (s: DistantSource) => Paint, material: Material, read: TexelReader = readTexels) {
    this.shape = shape;
    const paints = shape.sources.map(paint);
    const tris = shape.triangles;
    this.base = new Float32Array(tris * 3);
    this.chars = new Uint8Array(tris);
    for (let t = 0; t < tris; t++) {
      const pt = paints[shape.source[t]];
      _c.copy(pt.color);
      const texels = pt.map ? read(pt.map) : null;
      if (pt.map && texels) _c.multiply(sampleTriangle(texels, shape.uv, t, pt.map.colorSpace === SRGBColorSpace));
      this.base[t * 3] = _c.r;
      this.base[t * 3 + 1] = _c.g;
      this.base[t * 3 + 2] = _c.b;
      this.chars[t] = pt.chars ? 1 : 0;
    }
    const geometry = new BufferGeometry();
    // Attributes of their own over the shared arrays: disposing one aircraft deletes its buffers, and
    // another aircraft drawing from the same attribute objects would then point at a deleted buffer.
    geometry.setAttribute('position', new BufferAttribute(shape.position, 3));
    geometry.setAttribute('normal', new BufferAttribute(shape.normal, 3));
    this.color = new BufferAttribute(new Float32Array(tris * 9), 3);
    geometry.setAttribute('color', this.color);
    const corners = tris * 3;
    this.index = new BufferAttribute(corners > 65535 ? new Uint32Array(corners) : new Uint16Array(corners), 1);
    for (let i = 0; i < corners; i++) this.index.array[i] = i;
    geometry.setIndex(this.index);
    geometry.boundingSphere = shape.sphere.clone();
    for (let t = 0; t < tris; t++) this.paintTriangle(t);
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'Distant';
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
  }

  /** Char a zone by `d` (0 clean to 1 black, as the detailed materials), in steps of CHAR_STEP. */
  char(zone: ZoneGroup, d: number): void {
    const z = ZONES.indexOf(zone);
    const level = Math.round(Math.min(1, Math.max(0, d)) / CHAR_STEP) * CHAR_STEP;
    if (level === this.charLevel[z]) return;
    this.charLevel[z] = level;
    for (let t = 0; t < this.shape.triangles; t++) if (this.shape.zone[t] === z && this.chars[t]) this.paintTriangle(t);
    this.color.needsUpdate = true;
  }

  /** The zone's current charring, as drawn. */
  charOf(zone: ZoneGroup): number {
    return this.charLevel[ZONES.indexOf(zone)];
  }

  /** Leave out a part that broke off, as `breakApart` takes it from the detailed model. */
  drop(part: BreakingPart): void {
    const k = PARTS.indexOf(part) + 1;
    if (this.lost.has(k)) return;
    this.lost.add(k);
    const a = this.index.array;
    let n = 0;
    for (let t = 0; t < this.shape.triangles; t++) {
      if (this.lost.has(this.shape.part[t])) continue;
      a[n++] = t * 3;
      a[n++] = t * 3 + 1;
      a[n++] = t * 3 + 2;
    }
    this.mesh.geometry.setDrawRange(0, n);
    this.index.needsUpdate = true;
  }

  /** Triangles drawn now. */
  get drawnTriangles(): number {
    return Math.min(this.mesh.geometry.drawRange.count, this.index.count) / 3;
  }

  /** The geometry this aircraft owns; the shape's arrays and the shared material stay. */
  dispose(): void {
    this.mesh.geometry.dispose();
  }

  private paintTriangle(t: number): void {
    const b = this.base;
    _c.setRGB(b[t * 3], b[t * 3 + 1], b[t * 3 + 2]);
    if (this.chars[t]) _c.multiply(_t.setRGB(1, 1, 1).lerp(CHAR, this.charLevel[this.shape.zone[t]]));
    const a = this.color.array;
    for (let c = 0; c < 3; c++) {
      a[t * 9 + c * 3] = _c.r;
      a[t * 9 + c * 3 + 1] = _c.g;
      a[t * 9 + c * 3 + 2] = _c.b;
    }
  }
}

const _s = new Color();
const _sum = new Color();
/** The mean color of a texture over a triangle: its middle and halfway to each corner. */
function sampleTriangle(texels: Texels, uv: Float32Array, t: number, srgb: boolean): Color {
  const u0 = uv[t * 6],
    v0 = uv[t * 6 + 1],
    u1 = uv[t * 6 + 2],
    v1 = uv[t * 6 + 3],
    u2 = uv[t * 6 + 4],
    v2 = uv[t * 6 + 5];
  const cu = (u0 + u1 + u2) / 3;
  const cv = (v0 + v1 + v2) / 3;
  _sum.setRGB(0, 0, 0);
  const at = (u: number, v: number) => {
    const x = Math.min(texels.width - 1, Math.max(0, Math.floor(u * texels.width)));
    const y = Math.min(texels.height - 1, Math.max(0, Math.floor(v * texels.height)));
    const i = (y * texels.width + x) * 4;
    const d = texels.data;
    _s.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, srgb ? SRGBColorSpace : undefined);
    _sum.r += _s.r / 4;
    _sum.g += _s.g / 4;
    _sum.b += _s.b / 4;
  };
  at(cu, cv);
  at((cu + u0) / 2, (cv + v0) / 2);
  at((cu + u1) / 2, (cv + v1) / 2);
  at((cu + u2) / 2, (cv + v2) / 2);
  return _sum;
}
