/**
 * Tree shapes and the tree material, shared by every layer that draws trees: woods and field trees
 * (trees.ts), trees standing in hedgerows (hedgerows.ts) and fruit trees in gardens and orchards
 * (towns.ts). Each shape stands on y = 0 and is scaled per instance; the instance colour gives the
 * season's leaf tone. Crowns carry a `crown` attribute of 1 (trunks 0), which the material uses in
 * winter to turn them into a see-through tangle of bare twigs.
 */
import {
  BackSide,
  type BufferAttribute,
  type InstancedMesh,
  type InterleavedBuffer,
  InterleavedBufferAttribute,
  type Object3D,
  DoubleSide,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  Discard,
  Fn,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  cos,
  diffuseColor,
  dot,
  float,
  floor,
  fract,
  fwidth,
  hash,
  int,
  length,
  max,
  modelWorldMatrix,
  mix,
  nodeObject,
  normalFlat,
  normalViewGeometry,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  renderGroup,
  saturate,
  sin,
  smoothstep,
  specularColor,
  specularColorBlended,
  specularF90,
  uint,
  uniform,
  uv,
  vec3,
  vec4,
  vec2,
} from 'three/tsl';
import { BufferAttributeNode, MeshStandardNodeMaterial, type Node, type NodeBuilder, type UniformNode } from 'three/webgpu';
import { n2 } from './nodes/shared';
import { settle } from './nodes/settled';
import type { Season } from './treeCells';

function paint(g: BufferGeometry, c: Color): BufferGeometry {
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(n), 1));
  return withUv(g);
}

/** Vertex colours darkening toward the bottom of the crown (cheap self-shadowing). */
function paintCrown(g: BufferGeometry): BufferGeometry {
  const p = g.getAttribute('position');
  let y0 = Infinity,
    y1 = -Infinity;
  for (let i = 0; i < p.count; i++) {
    y0 = Math.min(y0, p.getY(i));
    y1 = Math.max(y1, p.getY(i));
  }
  const a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = (p.getY(i) - y0) / Math.max(1e-3, y1 - y0);
    const k = 0.55 + 0.5 * t;
    a[i * 3] = k;
    a[i * 3 + 1] = k;
    a[i * 3 + 2] = k * 0.95;
  }
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(p.count).fill(1), 1));
  return withUv(g);
}

function jitterSphere(g: BufferGeometry, amount: number, seed: number): BufferGeometry {
  const p = g.getAttribute('position');
  let s = seed;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  // Jitter shared positions consistently (non-indexed geometry duplicates vertices).
  const map = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let f = map.get(k);
    if (f === undefined) map.set(k, (f = 1 + (r() - 0.5) * amount));
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f, p.getZ(i) * f);
  }
  // Keep the crown's original normals: smooth radial lighting for detailed
  // foliage, faceted for distant low-poly crowns. Recomputing on these
  // non-indexed triangles makes every near-canopy face a separate flat plane.
  return g;
}

function ni(g: BufferGeometry): BufferGeometry {
  return g.index ? g.toNonIndexed() : g;
}

const BARK = new Color('#4a3b2c');

/** A broadleaf tree about 9 m tall: a trunk and one crown (two lobes when detailed). */
export function broadleafGeometry(detail: boolean): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.18, 0.28, 3.2, detail ? 6 : 4).translate(0, 1.6, 0), BARK);
  const crown = paintCrown(
    jitterSphere(new IcosahedronGeometry(1, detail ? 1 : 0), 0.35, 11)
      .scale(3.2, 3.6, 3.2)
      .translate(0, 5.6, 0),
  );
  if (detail) {
    const c2 = paintCrown(jitterSphere(new IcosahedronGeometry(1, 1), 0.4, 23).scale(2.2, 2.4, 2.2).translate(1.4, 4.4, 0.6));
    return mergeGeometries([ni(trunk), ni(crown), ni(c2)]);
  }
  return mergeGeometries([ni(trunk), ni(crown)]);
}

/** How much smaller a shadow shape's crowns are than the drawn ones, so they stay inside them. */
const SHADOW_SHRINK = 0.86;

const shadowBall = (sx: number, sy: number, sz: number, x: number, y: number, z: number) =>
  ni(paintCrown(new IcosahedronGeometry(1, 0).scale(sx * SHADOW_SHRINK, sy * SHADOW_SHRINK, sz * SHADOW_SHRINK).translate(x, y, z)));
const shadowTrunk = (r0: number, r1: number, h: number) => ni(paint(new CylinderGeometry(r0, r1, h, 4).translate(0, h / 2, 0), BARK));

/**
 * What a detailed tree casts in the shadow maps in place of itself: its crowns as twenty-sided balls, a little
 * smaller than the drawn ones (no sunlit surface lies in its own shadow), on a four-sided trunk. The near map
 * holds every tree within a few hundred metres, and the detailed shapes were most of its triangles.
 */
export function treeShadowGeometry(kind: 'broadleaf' | 'poplar' | 'pollard' | 'orchard'): BufferGeometry {
  switch (kind) {
    case 'poplar':
      return mergeGeometries([shadowTrunk(0.15, 0.25, 3), shadowBall(1.5, 7, 1.5, 0, 8.5, 0)]);
    case 'pollard':
      return mergeGeometries([shadowTrunk(0.28, 0.36, 3), shadowBall(1.9, 1.7, 1.9, 0, 4.3, 0)]);
    case 'orchard':
      return mergeGeometries([
        shadowTrunk(0.1, 0.16, 1.9),
        shadowBall(1.9, 1.35, 1.9, 0, 3.0, 0),
        shadowBall(1.2, 1.0, 1.2, 0.7, 2.7, -0.6),
      ]);
    default:
      return mergeGeometries([
        shadowTrunk(0.18, 0.28, 3.6),
        shadowBall(3.2, 3.6, 3.2, 0, 5.6, 0),
        shadowBall(2.2, 2.4, 2.2, 1.4, 4.4, 0.6),
      ]);
  }
}

export function poplarGeometry(detail: boolean): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.15, 0.25, 2.5, detail ? 6 : 4).translate(0, 1.25, 0), BARK);
  const crown = paintCrown(
    jitterSphere(new IcosahedronGeometry(1, detail ? 1 : 0), 0.25, 5)
      .scale(1.5, 7, 1.5)
      .translate(0, 8.5, 0),
  );
  return mergeGeometries([ni(trunk), ni(crown)]);
}

export function stumpGeometry(): BufferGeometry {
  const t = paint(new CylinderGeometry(0.07, 0.2, 1, 5).translate(0, 0.5, 0), new Color('#6e655a'));
  const b = paint(new CylinderGeometry(0.02, 0.07, 0.8, 3).rotateZ(0.7).translate(0.25, 0.75, 0), new Color('#5b5248'));
  return mergeGeometries([ni(t), ni(b)]);
}

/** How much lighter the far shapes of High and Ultra are than Low's, to match a wood of the leafy crowns they stand for where they switch, 1.3 km off (treeShapes.dom.test.ts). */
export const FAR_LEAFY_SHADE = { broadleaf: 1.2, poplar: 1.5 };

function lighten(g: BufferGeometry, k: number): BufferGeometry {
  const c = g.getAttribute('color');
  for (let i = 0; i < c.count; i++) c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k);
  return g;
}

/** A far broadleaf: an eight-sided crown. `leafy` (High and Ultra) as light as the leafy crown it replaces at the switch. */
export function farTreeGeometry(leafy = false): BufferGeometry {
  const crown = paintCrown(new OctahedronGeometry(1, 0).scale(3.6, 4.3, 3.6).translate(0, 5.3, 0));
  const g = lighten(ni(crown), leafy ? FAR_LEAFY_SHADE.broadleaf : 1);
  return leafy ? withBendBounds(g) : g;
}

/**
 * A far Lombardy poplar (High and Ultra): a tall, narrow eight-sided crown, so a row along a road doesn't swell into
 * round trees at the switch, as light as the near poplar's column. A little wider than that column: its flat outline
 * covers fewer pixels than ragged leaves of the same width do.
 */
export function farPoplarGeometry(): BufferGeometry {
  return withBendBounds(
    lighten(ni(paintCrown(new OctahedronGeometry(1, 0).scale(1.8, 6.9, 1.8).translate(0, 8.7, 0))), FAR_LEAFY_SHADE.poplar),
  );
}

/**
 * A fruit tree of an orchard or garden, about 4.5 m tall at scale 1: a short trunk forking into two
 * limbs under a low, wide, rounded crown.
 */
export function orchardTreeGeometry(): BufferGeometry {
  const parts = [
    paint(new CylinderGeometry(0.11, 0.17, 1.4, 5).translate(0, 0.7, 0), BARK),
    paint(new CylinderGeometry(0.05, 0.09, 1.3, 4).rotateZ(0.6).translate(-0.35, 1.8, 0), BARK),
    paint(new CylinderGeometry(0.05, 0.09, 1.3, 4).rotateZ(-0.55).translate(0.35, 1.8, 0.1), BARK),
    paintCrown(jitterSphere(new IcosahedronGeometry(1, 1), 0.3, 17).scale(1.9, 1.35, 1.9).translate(0, 3.0, 0)),
    paintCrown(jitterSphere(new IcosahedronGeometry(1, 1), 0.35, 29).scale(1.2, 1.0, 1.2).translate(0.7, 2.7, -0.6)),
  ];
  return mergeGeometries(parts.map(ni));
}

/**
 * A pollarded hedgerow tree, about 6 m tall at scale 1: a thick, short bole cut at head height,
 * with a dense, rounded head of young growth on top.
 */
export function pollardGeometry(): BufferGeometry {
  const parts = [
    paint(new CylinderGeometry(0.3, 0.38, 2.6, 6).translate(0, 1.3, 0), BARK),
    paint(new CylinderGeometry(0.05, 0.1, 1.6, 4).rotateZ(0.5).translate(-0.4, 3.1, 0), BARK),
    paint(new CylinderGeometry(0.05, 0.1, 1.6, 4).rotateZ(-0.5).translate(0.4, 3.1, 0), BARK),
    paintCrown(jitterSphere(new IcosahedronGeometry(1, 1), 0.35, 41).scale(1.9, 1.7, 1.9).translate(0, 4.3, 0)),
  ];
  return mergeGeometries(parts.map(ni));
}

// ---------------------------------------------------------------------------------------------------------------
// Leafy crowns (High and Ultra): a crown is a few masses of leaves, each a cluster of leaf clumps over a dark core.

/** The kinds of tree with a leafy crown. */
export type TreeKind = 'broadleaf' | 'poplar' | 'pollard' | 'orchard';

/** How a leafy crown's clumps are drawn: crossed cards with a cutout leaf mask, or small solid lumps. */
export type CrownStyle = 'cards' | 'clumps';

/** The style High and Ultra draw. */
export const LEAFY_STYLE: CrownStyle = 'cards';

/**
 * A mass of leaves: an ellipsoid (radii, centre) with its clumps' count and size as a share of the mass. Sizes are a tenth
 * smaller than the first leafy crowns', for a fifth less card area to shade: the look from 25 and 60 m is the same.
 */
interface Mass {
  r: [number, number, number];
  c: [number, number, number];
  clumps: number;
  size: number;
}

interface Limb {
  r0: number;
  r1: number;
  len: number;
  /** Tilt from upright, rad, and the direction it leans to, rad about y. */
  tilt: number;
  yaw: number;
  /** Where it starts. */
  at: [number, number, number];
}

interface Species {
  trunk: { r0: number; r1: number; h: number };
  limbs: Limb[];
  masses: Mass[];
  seed: number;
  /** How far the clumps reach below a mass's middle, in its radius (-1 the bottom, 0 the middle). */
  low: number;
  /** Clumps of upright shoots (a poplar's): tall, narrow cards standing up, none lying flat. */
  upright?: boolean;
  /** A mass's dark core, in its radius (0.62 if not given). */
  core?: number;
  /**
   * A crown of one tall mass drawn in as a flame: its width at its foot and its tip, as a share of the mass's, from
   * one to the other in a straight line. A Lombardy poplar's: widest low down, narrowing to a point.
   */
  flame?: { foot: number; tip: number };
}

/**
 * The shapes, at scale 1. Their crowns fill the same boxes as the simpler shapes of Low and Medium
 * (treeShapes.test.ts), which the far tree and the shadow stand-ins were made for.
 */
const SPECIES: Record<TreeKind, Species> = {
  // An oak or elm of a wood or a hedge, about 9.5 m: a trunk forking into three limbs under four masses of many small clumps.
  broadleaf: {
    trunk: { r0: 0.2, r1: 0.3, h: 3.6 },
    limbs: [
      { r0: 0.06, r1: 0.15, len: 3.6, tilt: 0.55, yaw: 0.2, at: [0, 3.0, 0] },
      { r0: 0.05, r1: 0.14, len: 3.4, tilt: 0.6, yaw: 2.6, at: [0, 3.2, 0] },
      { r0: 0.05, r1: 0.12, len: 3.0, tilt: 0.5, yaw: 4.4, at: [0, 3.4, 0] },
    ],
    masses: [
      { r: [2.2, 2.4, 2.1], c: [0.1, 6.5, 0.0], clumps: 13, size: 0.45 },
      { r: [1.8, 1.9, 1.7], c: [-1.4, 4.9, 0.4], clumps: 9, size: 0.468 },
      { r: [1.7, 2.0, 1.7], c: [1.4, 5.3, 0.5], clumps: 9, size: 0.468 },
      { r: [1.8, 1.8, 1.6], c: [0.2, 4.7, -1.3], clumps: 7, size: 0.504 },
    ],
    seed: 11,
    low: -0.65,
  },
  // A Lombardy poplar, about 15 m: one dense, narrow flame of upright shoots, closed from near the ground to the tip.
  // One mass, not a stack of them: each mass is lit as a ball, so a stack read as balls on a stick.
  poplar: {
    trunk: { r0: 0.1, r1: 0.25, h: 12 },
    limbs: [],
    masses: [{ r: [1.35, 7.2, 1.35], c: [0, 8.7, 0], clumps: 38, size: 0.26 }],
    seed: 5,
    low: -0.95,
    upright: true,
    core: 0.88,
    flame: { foot: 1.15, tip: 0.55 },
  },
  // A pollard willow by a ditch, about 6 m: a thick bole cut at head height with a head of upright shoots.
  pollard: {
    trunk: { r0: 0.3, r1: 0.38, h: 2.6 },
    limbs: [
      { r0: 0.03, r1: 0.07, len: 2.6, tilt: 0.25, yaw: 0, at: [0.1, 2.5, 0] },
      { r0: 0.03, r1: 0.07, len: 2.4, tilt: 0.35, yaw: 1.6, at: [0, 2.5, 0.1] },
      { r0: 0.03, r1: 0.07, len: 2.5, tilt: 0.3, yaw: 3.2, at: [-0.1, 2.5, 0] },
      { r0: 0.03, r1: 0.07, len: 2.3, tilt: 0.4, yaw: 4.7, at: [0, 2.5, -0.1] },
    ],
    masses: [
      { r: [1.6, 1.4, 1.6], c: [0, 4.5, 0], clumps: 15, size: 0.36 },
      { r: [1.0, 0.9, 1.0], c: [0.2, 5.6, -0.2], clumps: 5, size: 0.495 },
    ],
    seed: 41,
    low: -0.55,
  },
  // An apple tree of an orchard or garden, about 4.5 m: a short trunk, two limbs, a low, wide, uneven crown.
  orchard: {
    trunk: { r0: 0.11, r1: 0.17, h: 1.5 },
    limbs: [
      { r0: 0.04, r1: 0.09, len: 1.7, tilt: 0.75, yaw: 0, at: [0, 1.3, 0] },
      { r0: 0.04, r1: 0.09, len: 1.6, tilt: 0.7, yaw: 2.9, at: [0, 1.35, 0] },
    ],
    masses: [
      { r: [1.4, 1.1, 1.4], c: [-0.3, 3.1, 0.2], clumps: 10, size: 0.414 },
      { r: [1.2, 1.0, 1.2], c: [0.6, 2.8, -0.4], clumps: 8, size: 0.414 },
    ],
    seed: 17,
    low: -0.5,
  },
};

/** The most triangles each leafy shape may have (and its shadow stand-in). */
export const TRIANGLE_BUDGET: Record<TreeKind, { near: number; shadow: number }> = {
  broadleaf: { near: 450, shadow: 100 },
  poplar: { near: 380, shadow: 120 },
  pollard: { near: 300, shadow: 60 },
  orchard: { near: 240, shadow: 60 },
};

const rng = (seed: number) => {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
};

/** Draw a point of a flame-shaped mass in toward its axis: the mass's width at that height (Species.flame). */
function flameAt(p: Vector3, m: Mass, flame: Species['flame']): Vector3 {
  if (!flame) return p;
  const k = flameWidth(p, m, flame);
  p.x = m.c[0] + (p.x - m.c[0]) * k;
  p.z = m.c[2] + (p.z - m.c[2]) * k;
  return p;
}

/** A flame's width at the height of `p`, as a share of its mass's. */
function flameWidth(p: Vector3, m: Mass, flame: NonNullable<Species['flame']>): number {
  const t = Math.max(0, Math.min(1, (p.y - (m.c[1] - m.r[1])) / (2 * m.r[1])));
  return flame.foot + (flame.tip - flame.foot) * t;
}

/** Every vertex of `g` drawn in as `flameAt` says. */
function flameShape(g: BufferGeometry, m: Mass, flame: Species['flame']): BufferGeometry {
  if (!flame) return g;
  const p = g.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) p.setXYZ(i, ...flameAt(v.fromBufferAttribute(p, i), m, flame).toArray());
  return g;
}

/** How far out in a mass a point is: 0 at its middle, 1 on its surface, whatever the mass's shape. */
function outerIn(p: Vector3, m: Mass): number {
  const d = new Vector3(p.x - m.c[0], p.y - m.c[1], p.z - m.c[2]).divide(new Vector3(...m.r));
  return Math.max(0, Math.min(1, d.length()));
}

/** Where a mass's clumps sit: spread over its surface by a golden-angle spiral, jittered, most of them outside. */
function clumpPlaces(m: Mass, low: number, r: () => number): { p: Vector3; out: Vector3; size: number }[] {
  const out: { p: Vector3; out: Vector3; size: number }[] = [];
  const centre = new Vector3(...m.c);
  const mean = (m.r[0] + m.r[1] + m.r[2]) / 3;
  for (let i = 0; i < m.clumps; i++) {
    // y from the top down to `low`, evenly by area, then jittered.
    const y = 1 - ((i + 0.5) / m.clumps) * (1 - low) + (r() - 0.5) * 0.25;
    const a = i * 2.39996 + r() * 0.8;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const dir = new Vector3(Math.cos(a) * ring, Math.max(-1, Math.min(1, y)), Math.sin(a) * ring).normalize();
    // Clumps stand a little inside the surface, some deeper: an uneven edge, with room for hollows.
    const depth = 0.62 + 0.3 * r();
    const p = new Vector3(dir.x * m.r[0], dir.y * m.r[1], dir.z * m.r[2]).multiplyScalar(depth).add(centre);
    out.push({ p, out: dir, size: mean * m.size * (0.8 + 0.4 * r()) });
  }
  return out;
}

/** An open cylinder from `at`, leaning `tilt` toward `yaw`. */
function limb(l: Limb): BufferGeometry {
  const g = new CylinderGeometry(l.r0, l.r1, l.len, 5, 1, true).translate(0, l.len / 2, 0);
  g.rotateZ(-l.tilt)
    .rotateY(l.yaw)
    .translate(...l.at);
  return paint(g, BARK);
}

/** The ellipsoid a whole crown fills: its masses' box. Normals lean out from it, so a crown is shaded as one body. */
interface Body {
  c: Vector3;
  r: Vector3;
}

function bodyOf(masses: Mass[]): Body {
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const m of masses) {
    lo.min(new Vector3(m.c[0] - m.r[0], m.c[1] - m.r[1], m.c[2] - m.r[2]));
    hi.max(new Vector3(m.c[0] + m.r[0], m.c[1] + m.r[1], m.c[2] + m.r[2]));
  }
  return { c: lo.clone().add(hi).multiplyScalar(0.5), r: hi.clone().sub(lo).multiplyScalar(0.5) };
}

/** How light a crown part is: the core of a mass (outer 0) darker, its outside and the top of the tree lighter. */
export const CROWN_SHADE = { base: 0.62, outer: 0.5, height: 0.42 };

/**
 * Give a crown part its colours, normals and uv. Colours darken toward the inside and underside of the tree
 * (light that gets into a real crown only from above and outside). Normals are the crown's, not the card's: half
 * from the whole crown's body and half from the mass, so the tree is lit as one rounded body with a few bulges,
 * and a card seen from either side is lit as the crown's surface there is (the material doesn't turn them over).
 */
function shadeCrownPart(g: BufferGeometry, mass: Mass, body: Body, outer: number, top: number, cardUv: boolean): BufferGeometry {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const centre = new Vector3(...mass.c);
  const radii = new Vector3(...mass.r);
  const v = new Vector3();
  const nm = new Vector3();
  const nb = new Vector3();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    nm.copy(v).sub(centre).divide(radii).normalize();
    nb.copy(v).sub(body.c).divide(body.r).normalize();
    nm.add(nb).normalize();
    n.setXYZ(i, nm.x, nm.y, nm.z);
    // Height in the whole crown (0 bottom, 1 top), and how far out in the mass.
    const h = Math.max(0, Math.min(1, v.y / top));
    const k = Math.min(1.6, (CROWN_SHADE.base + CROWN_SHADE.outer * outer + CROWN_SHADE.height * h) * (0.8 + 0.25 * Math.max(0, nm.y)));
    col.set([k, k, k * 0.95], i * 3);
  }
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(p.count).fill(1), 1));
  if (!cardUv) withUv(g);
  return g;
}

/**
 * Three quads crossed at 60° about a tilted axis, 2s wide: 6 triangles. Their uv sits in square `cell`. Upright
 * clumps (a poplar's shoots) are tall, narrow cards about a nearly vertical axis, none lying flat.
 */
function cardClump(s: number, r: () => number, cell: number, upright = false): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const tilt = new Vector3(r() - 0.5, upright ? 4 : 1.6, r() - 0.5).normalize();
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), tilt);
  const spin = r() * Math.PI;
  for (let k = 0; k < 3; k++) {
    const g = upright
      ? new PlaneGeometry(1.4 * s, 2.8 * s).rotateY(spin + (k * Math.PI) / 3)
      : new PlaneGeometry(2 * s, 2 * s).rotateX(k === 2 ? -Math.PI / 2 + 0.5 : 0).rotateY(spin + (k * Math.PI) / 3);
    g.applyQuaternion(q);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + cell * 3 + k, uv.getY(i) + (cell % 7));
    parts.push(g.toNonIndexed());
  }
  return mergeGeometries(parts);
}

/** A small, lumpy solid clump: a jittered twenty-sided ball. */
function lumpClump(s: number, seed: number): BufferGeometry {
  // An icosahedron is made without an index: three warns at toNonIndexed on it.
  const g = ni(jitterSphere(new IcosahedronGeometry(1, 0), 0.5, seed).scale(s, s * 0.85, s));
  withUv(g);
  return g;
}

/**
 * The detailed tree of High and Ultra. Its crown is several masses of leaves; each mass is a cluster of leaf
 * clumps over a dark core, so sky shows between the clumps at the edge, the limbs show through, and the
 * inside and underside are darker. `style` says how a clump is drawn (LEAFY_STYLE for the game).
 */
export function leafyTreeGeometry(kind: TreeKind, style: CrownStyle = LEAFY_STYLE): BufferGeometry {
  const sp = SPECIES[kind];
  const r = rng(sp.seed * 7919 + 1);
  const parts: BufferGeometry[] = [
    paint(new CylinderGeometry(sp.trunk.r0, sp.trunk.r1, sp.trunk.h, 6, 1, true).translate(0, sp.trunk.h / 2, 0), BARK),
    ...sp.limbs.map(limb),
  ];
  const top = Math.max(...sp.masses.map((m) => m.c[1] + m.r[1]));
  const body = bodyOf(sp.masses);
  const coreShare = sp.core ?? 0.62;
  let cell = 0;
  for (const m of sp.masses) {
    if (style === 'cards') {
      // The dark core keeps the middle of the crown from being see-through and gives it its shadowed inside.
      // A flame's core is finer: as a twenty-sided ball drawn out to 15 m its outline was a zigzag.
      const core = ni(
        new IcosahedronGeometry(1, sp.flame ? 1 : 0).scale(m.r[0] * coreShare, m.r[1] * coreShare, m.r[2] * coreShare).translate(...m.c),
      );
      parts.push(shadeCrownPart(flameShape(core, m, sp.flame), m, body, 0, top, false));
    }
    // Solid lumps are 20 triangles to a card clump's 6: fewer and larger, for the same budget.
    const mm = style === 'cards' ? m : { ...m, clumps: Math.ceil(m.clumps * 0.3), size: m.size * 1.35 };
    for (const c of clumpPlaces(mm, sp.low, r)) {
      // A flame's shoots are as wide as the flame is there, so its tip is a point, not a stack of card-wide steps.
      const size = sp.flame ? c.size * flameWidth(c.p, m, sp.flame) * (0.45 + 0.55 * Math.hypot(c.out.x, c.out.z)) : c.size;
      const g = style === 'cards' ? cardClump(size, r, cell++, sp.upright) : lumpClump(size, sp.seed * 31 + cell++);
      const outer = outerIn(c.p, m);
      flameAt(c.p, m, sp.flame);
      g.translate(c.p.x, c.p.y, c.p.z);
      parts.push(shadeCrownPart(g, m, body, outer, top, style === 'cards'));
    }
  }
  for (const g of parts) if (!g.getAttribute('uv')) withUv(g);
  return withBendBounds(mergeGeometries(parts.map(ni)));
}

/**
 * What a leafy tree casts in the shadow maps: its masses as twenty-sided balls, a little smaller, on a four-sided trunk
 * that rises to the middle of its lowest mass. The limbs cast nothing, so a trunk that stopped at the drawn one's top
 * (below a pollard's head, an apple tree's crown) cast a low sun's shadow of a crown standing apart from its trunk.
 */
export function leafyShadowGeometry(kind: TreeKind): BufferGeometry {
  const sp = SPECIES[kind];
  const parts = [shadowTrunk(sp.trunk.r0, sp.trunk.r1, Math.min(...sp.masses.map((m) => m.c[1])))];
  // The clumps stand out past the masses, so a shadow ball a little larger than its mass still fits inside the crown.
  for (const m of sp.masses) parts.push(flameShape(shadowBall(m.r[0] * 1.12, m.r[1] * 1.05, m.r[2] * 1.12, ...m.c), m, sp.flame));
  return withBendBounds(withUv(mergeGeometries(parts)));
}

/** The share of a bare winter crown's texels that cast a shadow. */
export const BARE_SHADOW = 0.3;
/** The size of the specks of sunlight in a bare crown's shadow, m. */
const SHADOW_CELL_M = 0.25;

/** Interleaved gradient noise (Jimenez 2014): an even, fine dither in [0, 1) from a pixel's coordinate. */
const dither = (p: Node<'vec2'>) => fract(float(52.9829189).mul(fract(dot(floor(p), vec2(0.06711056, 0.00583715)))));

/**
 * For the tree material's `maskShadowNode` in winter: a bare crown keeps BARE_SHADOW of its texels in the shadow
 * maps, so it casts a thin, dappled shadow, not a solid one. The dither follows the sun's rays over the ground, in
 * cells of SHADOW_CELL_M: a map moves with the camera, so one that followed the map's own texels changed in every
 * frame of a flight. Every leaf along one ray gets the same answer, so a crown's front and back don't add up. Only in winter: a discard in every tree's shadow shader would cost the rest
 * of the year for nothing.
 */
export function bareShadowMask(bare: UniformNode<'float', number>): Node<'bool'> {
  const keep = mix(float(1), float(BARE_SHADOW), bare.mul(attribute<'float'>('crown', 'float')));
  // The view of a shadow camera, without its place: metres across the sun's rays, from the world's origin. Wrapped,
  // because the dither's fractions run out of digits far from the origin.
  const cell = floor(cameraViewMatrix.mul(vec4(positionWorld, 0)).xy.div(SHADOW_CELL_M));
  return dither(cell.sub(floor(cell.div(1024)).mul(1024))).lessThan(keep);
}

/** The tree material, with its winter look: crowns see-through twigs (alpha-to-coverage, no sorting). */
export interface TreeMaterial {
  material: MeshStandardNodeMaterial;
  setSeason(s: Season): void;
}

/** Where the sun is (a unit vector toward it) and its light, for the glow of leaves lit from behind. One for every tree material. */
const sunToward = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
const sunLight = uniform(new Color(0, 0, 0)).setGroup(renderGroup);

/**
 * How much of the sun's light a leafy crown passes on toward an eye looking at the sun through it. The glow is the
 * leaf's own colour with most of its blue and some of its green gone (light through a leaf is a deeper, warmer
 * yellow-green than light off it), so however bright the sun it stays as saturated as the leaf and never turns pale.
 */
export const LEAF_GLOW = 0.05;
/**
 * Where on a crown the glow is: `middle` of LEAF_GLOW where the crown faces the eye, rising by `edge` times the fourth
 * power of how far it has turned away, toward its outline. Light gets through the thin edge of a crown, not its thick
 * middle, so a crown against a low sun is dark with a thin, warm rim.
 */
export const GLOW_EDGE = { middle: 0.1, edge: 6 };

/** Tell the tree materials where the sun is and how bright its light is (linear colour, times `intensity`). Allocates nothing. */
export function setTreeSun(towardSun: Vector3, light: Color, intensity = 1): void {
  sunToward.value.copy(towardSun).normalize();
  sunLight.value.copy(light).multiplyScalar(intensity);
}

/** Single leaves across a card's uv square: 11 to a card of 1.4 to 1.8 m, so leaves of about 13 to 16 cm. */
export const LEAVES_ACROSS = 11;
/** Where the leaf-sized noise is below this there is a hole between leaves. */
export const LEAF_HOLE = 0.35;
/**
 * The share of a card's clump that its leaves cover (the noise above LEAF_HOLE there), as measured
 * (treeShapes.test.ts); the holes between them are sky. A far card, whose leaves are under a pixel, is covered this
 * much, so a crown keeps its density as it draws away. With a threshold of 0.4 the leaves covered 0.585 of a clump and
 * far cards, at 0.74, were a quarter denser than near ones. 0.35 splits the change: far cards 9 % sparser than they
 * were, near ones with a quarter fewer holes.
 */
export const LEAF_COVER = 0.67;

/**
 * The leaf cards' cutout: a ragged, round clump in each unit square of uv, eaten at its edge by two scales of noise
 * (the second is `leaves`, which also breaks its edge into leaves), and inside it single leaves of about 15 cm with
 * sky between them, where `leaves` is low. 1 inside, 0 outside, each edge about a pixel wide (the derivative), which
 * alpha-to-coverage turns into partly covered samples: no hard stair-step to shimmer in motion. Where a leaf
 * shrinks to under about a pixel the leaves give way to their mean cover (LEAF_COVER), so a far card keeps the
 * same share of sky and doesn't sparkle. Solid parts (bark, cores) have uv (0.5, 0.5), the middle of a square, where
 * the mask is 1 (treeVariety.dom.test.ts): there the clump is whole, and `leaves`, at 5.5 (0.5 times LEAVES_ACROSS, the
 * middle of a noise cell, not a lattice point), is 0.53, above the holes' threshold; uv doesn't change across a solid
 * part, so its derivatives are 0 and both edges are hard, at 1.
 * Two noise lookups a pixel: `leaves` (leafNoise) is the card's one leaf-sized noise, shared with its shading.
 */
export function leafMask(p: Node<'vec2'>, leaves: Node<'float'>): Node<'float'> {
  const f = fract(p).sub(0.5).mul(2);
  const d2 = dot(f, f);
  const n = n2(p.mul(4.3)).mul(0.6).add(leaves.mul(0.4));
  const v = float(0.92)
    .sub(d2)
    .sub(n.sub(0.5).mul(1.1))
    .sub(leaves.sub(0.5).mul(d2.mul(0.5).add(0.25)));
  const clump = saturate(
    v
      .div(max(fwidth(v), 1e-4))
      .mul(0.6)
      .add(0.5),
  );
  // Single leaves: where the leaf-sized noise is low there is a hole.
  const lv = leaves.sub(LEAF_HOLE);
  const leaf = saturate(
    lv
      .div(max(fwidth(lv), 1e-4))
      .mul(0.6)
      .add(0.5),
  );
  // Leaves per pixel: from a leaf of two pixels down to one the leaves give way to their mean cover.
  const small = smoothstep(0.5, 1.0, length(fwidth(p)).mul(LEAVES_ACROSS));
  return clump.mul(mix(leaf, float(LEAF_COVER), small));
}

/**
 * The leaf-sized noise of a card (LEAVES_ACROSS to a card), shared by its cutout's edge, its holes and its shading: a
 * leaf is lighter in its middle and darker toward the sky around it.
 */
const leafNoise = () => n2(uv().mul(LEAVES_ACROSS));

/**
 * How much of a leaf card is drawn as it turns from the eye: whole down to about 66 degrees off face-on, nothing
 * past about 83, so no card is ever seen edge-on as a flat plate. From the card's own face (its screen-space
 * derivatives), since its normal is the crown's. And nothing within `gone` meters of the eye, all of it from `clear`
 * meters: a camera inside a crown (replay, photo mode) saw single cards as dark shapes across the whole picture.
 */
export const CARD_FADE = { edgeOn: 0.12, whole: 0.4, gone: 2, clear: 6 };

/** A tree's own lean, height and bulges, from where it stands: no two trees of a batch have the same outline. */
export const TREE_VARIETY = { lean: 0.05, height: 0.1, bulge: 0.7 };

/**
 * Column `offset` (0, 4, 8 or 12) of the instance matrix of the instanced mesh being drawn, bound for each mesh as three
 * binds the matrix itself (its ReferenceAttributeNode): a column over the same buffer, so no vertex buffer is added.
 */
const ColumnBase = BufferAttributeNode as unknown as new (
  value: null,
  type: string,
  stride: number,
  offset: number,
) => BufferAttributeNode<'vec4'>;

class InstanceMatrixColumn extends ColumnBase {
  private static readonly columns = new WeakMap<BufferAttribute, InterleavedBufferAttribute[]>();

  constructor(private readonly column: number) {
    super(null, 'vec4', 16, column);
  }

  override getObjectAttribute(object: Object3D): InterleavedBufferAttribute | null {
    const m = (object as InstancedMesh).instanceMatrix;
    if (!m) return null;
    let cols = InstanceMatrixColumn.columns.get(m);
    if (!cols) InstanceMatrixColumn.columns.set(m, (cols = []));
    // An InterleavedBufferAttribute over the matrix attribute itself, as three makes its own columns.
    return (cols[this.column] ??= new InterleavedBufferAttribute(m as unknown as InterleavedBuffer, 4, this.column));
  }

  override setup(builder: NodeBuilder): undefined {
    this.attribute = this.getObjectAttribute(builder.object);
  }
}

/** A column of the instance matrix being drawn (`fallback` for a mesh that isn't instanced). */
function instanceColumn(builder: NodeBuilder, column: number, fallback: Node<'vec3'>): Node<'vec3'> {
  const instanced = (builder.object as InstancedMesh).isInstancedMesh === true;
  return instanced ? (nodeObject(new InstanceMatrixColumn(column)) as unknown as Node<'vec4'>).xyz : fallback;
}

/** A tree's seed from where it stands (`at`, in its mesh): its place in the world, to the metre (see `treeVariety`). */
function placeSeed(at: Node<'vec3'>): Node<'uint'> {
  const place = modelWorldMatrix.mul(vec4(at, 1)).xyz;
  return uint(int(floor(place.x)))
    .mul(uint(73856093))
    .bitXor(uint(int(floor(place.z))).mul(uint(19349663)));
}

/**
 * Each tree bent a little its own way, in the vertex shader, all in the tree's own size (at scale 1): leaning up to
 * TREE_VARIETY.lean of its height squared over 10 m (half a metre at the top of an oak), taller or shorter by up to
 * `height` of its height, and its crown pushed out or in by up to `bulge` metres out from its trunk, by two crossed waves its seed shifts, so the clumps that stand out
 * differ from tree to tree; less within 2.2 m of the trunk, so a poplar stays narrow. The base stays put.
 *
 * Seeded by where the tree stands (`placeSeed`), not by its number in its batch: a far block is built again whenever
 * one of its cells comes, goes or changes shape, which renumbers the trees after it, and a tree that changed its number
 * changed its shape. Its place is the same in every batch, near or far, and in the shadow maps, which draw with this
 * position node. Lean and height have seeds of their own, so a tall tree doesn't also lean the most.
 */
function treeVariety(): Node<'vec3'> {
  return Fn((builder: NodeBuilder) => {
    // Where the tree stands in its mesh (the foot of its trunk), and its own up, as long as its height scale.
    const at = instanceColumn(builder, 12, vec3(0));
    const up = instanceColumn(builder, 4, vec3(0, 1, 0));
    const size = length(up);
    const s = placeSeed(at);
    const a = hash(s);
    const b = hash(s.add(uint(7919)));
    const c = hash(s.add(uint(104729)));
    const d = hash(s.add(uint(1299709)));
    const y = positionGeometry.y;
    const turn = a.mul(Math.PI * 2);
    // In the tree's own size: a tree placed at half scale leans and bulges half as far, and its height changes by
    // the same share of its own (along its up, before its scale, not added in metres after it).
    const lean = vec3(cos(turn), 0, sin(turn)).mul(d.mul(TREE_VARIETY.lean).mul(y).mul(y).div(10).mul(size));
    const tall = up.mul(
      b
        .sub(0.5)
        .mul(2 * TREE_VARIETY.height)
        .mul(y),
    );
    const crown = attribute<'float'>('crown', 'float');
    // Out from the trunk's axis, level: every copy of a corner of a crown (flat-shaded far and shadow shapes have one
    // for each face, each with the face's normal) moves the same way, so the bend opens no gap between faces.
    const out = positionLocal.sub(at);
    const away = vec3(out.x, 0, out.z).div(max(length(out.xz), 1e-3));
    const bulge = away.mul(
      sin(dot(positionGeometry, vec3(0.26, 0.35, 0.2)).add(c.mul(6.283)))
        .mul(sin(dot(positionGeometry, vec3(-0.3, 0.16, 0.28)).add(a.mul(6.283))))
        .mul(TREE_VARIETY.bulge)
        // Less near the trunk: a narrow crown (a poplar's, 1.5 m out) bulges a third as far as an oak's sides, or its
        // flame swelled and pinched along its height like a stack of balls.
        .mul(smoothstep(0.5, 2.2, length(positionGeometry.xz)))
        .mul(crown)
        .mul(size),
    );
    return positionLocal.add(lean).add(tall).add(bulge);
  })();
}

/** The farthest `treeVariety` moves a point at height `y` of a shape at scale 1, m: its lean, height change and bulge. */
function bendReach(y: number): number {
  return (TREE_VARIETY.lean * y * y) / 10 + TREE_VARIETY.height * y + TREE_VARIETY.bulge;
}

/**
 * Widen a leafy material's shape's bounding sphere by the farthest its bend moves a point (at its top), so that three,
 * which culls a mesh by the sphere before the vertex shader bends it, never leaves out a tree bent into the view. Its
 * instanced meshes' bounds grow from it (SceneryBatches' `boundsOf`, three's `InstancedMesh.computeBoundingSphere`),
 * scaled with the instance as the bend is.
 */
function withBendBounds(g: BufferGeometry): BufferGeometry {
  g.computeBoundingBox();
  g.computeBoundingSphere();
  g.boundingSphere!.radius += bendReach(g.boundingBox!.max.y);
  return g;
}

/** The tree material of High and Ultra: leaves keep their faint 4% reflection but lose the bright sheen at a grazing angle. */
class LeafyTreeMaterial extends MeshStandardNodeMaterial {
  override setupSpecular(): void {
    // Bark as usual; on leaves the reflection does not rise toward white at a grazing angle, which a low sun showed as pale patches.
    const leaf = attribute<'float'>('crown', 'float');
    specularColor.assign(vec3(0.04));
    specularColorBlended.assign(specularColor);
    specularF90.assign(mix(float(1), float(0.04), leaf));
  }
}

/**
 * Vertex colors, and in winter crowns become a sparse tangle of bare twigs.
 * Alpha 0.38 where the geometry's `crown` attribute is 1, drawn with alpha-to-coverage: the multisampled
 * target keeps about that share of each crown pixel's samples, so canopies are see-through with no
 * transparency sorting. Not blended: the material stays opaque (`transparent` false), and three blends only
 * transparent materials.
 *
 * Without multisampling (presets without anti-aliasing) alpha-to-coverage does nothing, and the alpha would
 * only reach the canvas; so the alpha is 1 there, chosen when the shader is built from the target's sample
 * count, as three's own `shapeCircle` does. Three builds a separate shader for each case (RenderObject's
 * cache key carries `alphaToCoverage && currentSamples > 0`).
 *
 * `leafy` (High and Ultra, whose shapes are `leafyTreeGeometry`): the leaf cards are cut out by `leafMask` and faded
 * as they turn edge-on (CARD_FADE), by coverage where there are samples and by a discard where there
 * are none; they are lit by the crown's normals on both sides, without specular; crowns glow where the eye looks
 * toward the sun through them (LEAF_GLOW); and each tree is bent its own way (TREE_VARIETY). Without it the
 * material is as it was, so Low and Medium pay for none of it.
 *
 * Settled (nodes/settled.ts): trees don't move, and `bare` must be in renderGroup. In winter bare crowns cast a
 * thin, dappled shadow (`bareShadowMask`).
 */
export function treeMaterial(leafy = false): TreeMaterial {
  const bare = uniform(0).setGroup(renderGroup);
  const params = { vertexColors: true, roughness: 0.95, metalness: 0 };
  const material = leafy ? new LeafyTreeMaterial(params) : new MeshStandardNodeMaterial(params);
  material.name = 'trees';
  material.alphaToCoverage = true;
  settle(material);
  const crown = attribute<'float'>('crown', 'float');
  const bareAlpha = mix(float(1), float(0.38), bare.mul(crown));
  const leaves = leafy ? leafNoise() : null;
  // Leaf cards have uv far from (0.5, 0.5); bark and cores sit there.
  const onCard = saturate(dot(uv().sub(0.5), uv().sub(0.5)).mul(1e4));
  material.opacityNode = Fn((builder: NodeBuilder) => {
    const samples = builder.renderer.currentSamples > 0;
    if (!leaves) return samples ? bareAlpha : float(1);
    const facing = abs(dot(normalFlat, positionView.normalize()));
    const fade = smoothstep(CARD_FADE.edgeOn, CARD_FADE.whole, facing).mul(
      smoothstep(CARD_FADE.gone, CARD_FADE.clear, positionView.length()),
    );
    const m = leafMask(uv(), leaves).mul(mix(float(1), fade, onCard));
    if (samples) return m.mul(bareAlpha);
    Discard(m.lessThan(0.5));
    return float(1);
  })();
  if (leaves) {
    if (LEAFY_STYLE === 'cards') {
      // A card is seen from both sides, lit on both by the crown's normal there (not turned over for its back, as three
      // does for a double-sided material). Its shadow stand-in still casts from its back faces, as a one-sided tree does.
      material.side = DoubleSide;
      material.shadowSide = BackSide;
      material.normalNode = normalViewGeometry;
    }
    // Single leaves lighter and darker, so a card is not one flat tone; solid parts (uv 0.5, 0.5) keep theirs.
    const tone = mix(float(1), leaves.mul(0.5).add(0.75), onCard);
    material.colorNode = vec4(tone, tone, tone, 1);
    // Forward scattering: strongest looking straight at the sun, faint 30° from it; only leaves, not bark or twigs,
    // and most at the crown's outline (GLOW_EDGE), where its normal turns from the eye.
    const look = positionWorld.sub(cameraPosition).normalize();
    const rim = float(1).sub(abs(dot(normalViewGeometry, positionView.normalize())));
    const edge = rim.mul(rim).mul(rim).mul(rim).mul(GLOW_EDGE.edge).add(GLOW_EDGE.middle);
    const through = pow(saturate(dot(look, sunToward)), 8).mul(edge);
    material.emissiveNode = diffuseColor.rgb
      .mul(vec3(1, 0.8, 0.25))
      .mul(sunLight)
      .mul(through.mul(crown).mul(float(1).sub(bare)).mul(LEAF_GLOW));
    material.positionNode = treeVariety();
  }
  const mask = bareShadowMask(bare);
  return {
    material,
    setSeason: (s) => {
      const winter = s === 'winter';
      bare.value = winter ? 1 : 0;
      // The winter shadow mask: a new shader, so only when the season turns (between missions, not in flight).
      if ((material.maskShadowNode === mask) === winter) return;
      material.maskShadowNode = winter ? mask : null;
      material.needsUpdate = true;
    },
  };
}

/** Give every vertex uv (0.5, 0.5), the middle of a leaf square, where `leafMask` is 1: solid parts are never cut. */
function withUv(g: BufferGeometry): BufferGeometry {
  g.setAttribute('uv', new Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2).fill(0.5), 2));
  return g;
}
