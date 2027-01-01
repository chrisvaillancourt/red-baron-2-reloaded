/**
 * The ground pattern in TSL (visuals plan step 2): a port of FRAG_PARS and FRAG_COLOR in terrainMaterial.ts.
 *
 * One function, apart from the lighting. Given a place on the map (world x, z), the land-use values the chunk
 * builder puts on each vertex (`aLand`, `aFront`), how much ground a pixel covers there (metres) and the feature
 * mask sampled over that footprint, `groundPattern` returns the colour, the relief (pseudo-height in metres,
 * `tBump` in the GLSL) and the wetness (`tWater`). Nothing here uses screen derivatives: the caller passes the
 * footprint, so step 3 can call the same function to paint textures. The grain of the small tiling texture
 * stays live in the material (`groundGrain`), as step 3 plans.
 *
 * The hash and noise functions are the GLSL ones, so fields and craters stay where they are. The field layout
 * (`fieldLayout`) hashes with integers, so that every card draws the same fields. The primitives are
 * real shader functions (`setLayout`); the pattern's sections are TypeScript functions that emit their code into
 * the caller's shader function.
 */
import { Color, Vector3 } from 'three';
import type { Node } from 'three/webgpu';
import {
  Continue,
  Fn,
  If,
  Loop,
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  int,
  length,
  max,
  min,
  mix,
  mod,
  renderGroup,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  step,
  uint,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { CROP_KINDS, type TerrainPalette } from './terrainMaterial';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;
type V4 = Node<'vec4'>;
type Num = F | number;

// ---------------------------------------------------------------------------------------------------------
// Uniforms: palette, switches. One typed object per material.

type PaletteKey = Exclude<keyof TerrainPalette, 'fields' | 'kinds'>;
const PALETTE_KEYS: PaletteKey[] = [
  'pasture',
  'forest',
  'forestDark',
  'hedge',
  'townGround',
  'mud',
  'chalk',
  'road',
  'water',
  'sand',
  'deadWood',
];

export interface GroundUniforms {
  /** The six crop colours, linear RGB. */
  fields: Vector3[];
  fieldsNode: Node<'vec3'> & { element(i: Node<'int'> | number): V3 };
  colors: Record<PaletteKey, { value: Vector3; node: V3 }>;
  /** 1 = draw the trench network. */
  trenches: { value: number; node: F };
  /** 0 = low quality (no micro-detail). */
  detail: { value: number; node: F };
  /**
   * Fixed when the shader is built: Medium and up draw each crop its own way, snow, frost and wet ground (visuals
   * plan step 6); Low keeps the plainer pattern and its cost.
   */
  rich: boolean;
  /** The crop kind of each of the six colours (an index of CROP_KINDS). */
  kinds: number[];
  kindsNode: Node<'float'> & { element(i: Node<'int'> | number): F };
  /** The day's ground (groundState.ts) and the sun, for snow thinning on slopes toward it. */
  state: { snow: SNode; thaw: SNode; frost: SNode; wet: SNode; sodden: SNode; sun: { value: Vector3 } & V3 };
  setPalette(p: TerrainPalette): void;
}

type SNode = { value: number } & F;
const stateUniform = (): SNode => uniform(0).setGroup(renderGroup);

const tmpColor = new Color();
/** A palette colour as the linear RGB three's WebGL renderer uploads for a Color uniform. */
function linear(v: Vector3, hex: string): void {
  tmpColor.set(hex);
  v.set(tmpColor.r, tmpColor.g, tmpColor.b);
}

export function createGroundUniforms(detail = 1, rich = false): GroundUniforms {
  const fields = Array.from({ length: 6 }, () => new Vector3());
  const kinds = [0, 0, 1, 3, 1, 2];
  const colors = {} as GroundUniforms['colors'];
  for (const k of PALETTE_KEYS) {
    const v = new Vector3();
    colors[k] = { value: v, node: uniform(v).setGroup(renderGroup) }; // renderGroup: read by a settled material
  }
  const trenches = uniform(1).setGroup(renderGroup);
  const det = uniform(detail).setGroup(renderGroup);
  const u: GroundUniforms = {
    fields,
    fieldsNode: uniformArray(fields, 'vec3').setGroup(renderGroup) as unknown as GroundUniforms['fieldsNode'],
    colors,
    rich,
    kinds,
    kindsNode: uniformArray(kinds, 'float').setGroup(renderGroup) as unknown as GroundUniforms['kindsNode'],
    state: {
      snow: stateUniform(),
      thaw: stateUniform(),
      frost: stateUniform(),
      wet: stateUniform(),
      sodden: stateUniform(),
      sun: uniform(new Vector3(0, 1, 0)).setGroup(renderGroup),
    },
    trenches: {
      get value() {
        return trenches.value;
      },
      set value(v: number) {
        trenches.value = v;
      },
      node: trenches,
    },
    detail: {
      get value() {
        return det.value;
      },
      set value(v: number) {
        det.value = v;
      },
      node: det,
    },
    setPalette(p) {
      p.fields.forEach((c, i) => linear(fields[i], c));
      if (p.kinds) p.kinds.forEach((k, i) => (kinds[i] = CROP_KINDS.indexOf(k)));
      for (const k of PALETTE_KEYS) linear(colors[k].value, p[k]);
    },
  };
  return u;
}

// ---------------------------------------------------------------------------------------------------------
// Hash, noise and distance primitives (FRAG_PARS), the same arithmetic as the GLSL.

export const th22 = Fn(([p]: [V2]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.xx.add(p3.yz).mul(p3.zy));
}).setLayout({ name: 'th22', type: 'vec2', inputs: [{ name: 'p', type: 'vec2' }] });

export const th12 = Fn(([p]: [V2]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({ name: 'th12', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

export const tnoise = Fn(([p]: [V2]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3).sub(f.mul(2)));
  return mix(mix(th12(i), th12(i.add(vec2(1, 0))), u.x), mix(th12(i.add(vec2(0, 1))), th12(i.add(vec2(1, 1))), u.x), u.y);
}).setLayout({ name: 'tnoise', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

export const tfbm = Fn(([p0]: [V2]) => {
  const p = vec2(p0).toVar();
  const s = float(0).toVar();
  const a = float(0.5).toVar();
  Loop(4, () => {
    s.addAssign(a.mul(tnoise(p)));
    p.assign(p.mul(2.03).add(17.1));
    a.mulAssign(0.5);
  });
  return s;
}).setLayout({ name: 'tfbm', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** mat2(0.8, -0.6, 0.6, 0.8) * p, GLSL's column-major product written out. */
const rot = (p: V2): V2 => vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.x.mul(-0.6).add(p.y.mul(0.8)));

// Blob noise for thresholded patches: octaves rotated against each other so smoothstep() of it gives ragged
// blobs, not the lattice-aligned squares a single value-noise octave produces.
export const tblob = Fn(([p]: [V2]) => {
  const q = rot(p).toVar();
  const n = tnoise(q)
    .mul(0.65)
    .add(tnoise(rot(q).mul(2.13).add(5.3)).mul(0.35));
  // Re-stretch: summed octaves have less spread than a single one.
  return n.sub(0.5).mul(1.3).add(0.5);
}).setLayout({ name: 'tblob', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** The 3×3 cells around a point, -1..1 on each axis. */
const CELL_RANGE = { start: -1, end: 1, condition: '<=' } as const;

// Voronoi: x = F1, y = F2 (distances), z = cell hash, w = second hash
export const tvoronoi = Fn(([x]: [V2]) => {
  const n = floor(x).toVar();
  const f = fract(x).toVar();
  const F1 = float(8).toVar();
  const F2 = float(8).toVar();
  const id = vec2(n).toVar();
  // Outer loop (TSL's i) is the GLSL's j, inner (TSL's j) its i, so cells are visited in the same order.
  Loop(CELL_RANGE, CELL_RANGE, ({ i, j }: { i: Node<'int'>; j: Node<'int'> }) => {
    const g = vec2(float(j), float(i)).toVar();
    const o = th22(n.add(g));
    const r = g.add(o).sub(f).toVar();
    const d = dot(r, r).toVar();
    If(d.lessThan(F1), () => {
      F2.assign(F1);
      F1.assign(d);
      id.assign(n.add(g));
    }).ElseIf(d.lessThan(F2), () => {
      F2.assign(d);
    });
  });
  return vec4(sqrt(F1), sqrt(F2), th12(id), th12(id.add(71.3)));
}).setLayout({ name: 'tvoronoi', type: 'vec4', inputs: [{ name: 'x', type: 'vec2' }] });

// ---------------------------------------------------------------------------------------------------------
// The field layout (furlongs, fields, edges, pasture, hedges). src/world/fields.ts repeats it on the processor,
// to place hedgerows on the painted lines. Everything that decides
// a furlong or a field comes from 32-bit integer hashes, which every card computes bit for bit, and strips
// turn about their furlong's own corner, so what a card may round differently moves a line by millimetres.

type U = Node<'uint'>;

/** GLSL `fmix32` (lowbias32). */
export const fmix32 = Fn(([h0]: [U]) => {
  const h = uint(h0).toVar();
  h.assign(h.bitXor(h.shiftRight(uint(16))));
  h.assign(h.mul(uint(0x7feb352d)));
  h.assign(h.bitXor(h.shiftRight(uint(15))));
  h.assign(h.mul(uint(0x846ca68b)));
  h.assign(h.bitXor(h.shiftRight(uint(16))));
  return h;
}).setLayout({ name: 'fmix32', type: 'uint', inputs: [{ name: 'h', type: 'uint' }] });

/** GLSL `fhash3`. */
export const fhash3 = Fn(([a, b, c]: [U, U, U]) =>
  fmix32(a.mul(uint(0x9e3779b1)).bitXor(fmix32(b.mul(uint(0x85ebca77)).bitXor(fmix32(c.add(uint(0x165667b1))))))),
).setLayout({
  name: 'fhash3',
  type: 'uint',
  inputs: [
    { name: 'a', type: 'uint' },
    { name: 'b', type: 'uint' },
    { name: 'c', type: 'uint' },
  ],
});

/** GLSL `fhf`: 24 bits of a hash as a float in [0, 1), exactly. */
export const fhf = Fn(([h]: [U]) => float(h.shiftRight(uint(8))).mul(1 / 16777216)).setLayout({
  name: 'fhf',
  type: 'float',
  inputs: [{ name: 'h', type: 'uint' }],
});

/** A float that holds an integer, as the uint of its bits (GLSL `uint(int(x))`). */
const ubits = (x: F): U => uint(int(x));

/** GLSL `fnoise`: value noise on the integer lattice. */
export const fnoise = Fn(([p, salt]: [V2, U]) => {
  const i = floor(p).toVar();
  const f = p.sub(i).toVar();
  const u = f.mul(f).mul(vec2(3).sub(f.mul(2)));
  const x = ubits(i.x).toVar();
  const y = ubits(i.y).toVar();
  const a = fhf(fhash3(x, y, salt));
  const b = fhf(fhash3(x.add(uint(1)), y, salt));
  const c = fhf(fhash3(x, y.add(uint(1)), salt));
  const d = fhf(fhash3(x.add(uint(1)), y.add(uint(1)), salt));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}).setLayout({
  name: 'fnoise',
  type: 'float',
  inputs: [
    { name: 'p', type: 'vec2' },
    { name: 'salt', type: 'uint' },
  ],
});

/** GLSL `fvoronoi`: x = F1, y = F2 (distances), zw = the nearest site's lattice cell. */
export const fvoronoi = Fn(([x, salt]: [V2, U]) => {
  const n = floor(x).toVar();
  const f = x.sub(n).toVar();
  const F1 = float(8).toVar();
  const F2 = float(8).toVar();
  const cell = vec2(n).toVar();
  // Outer loop (TSL's i) is the GLSL's j, inner (TSL's j) its i, so cells are visited in the same order.
  Loop(CELL_RANGE, CELL_RANGE, ({ i, j }: { i: Node<'int'>; j: Node<'int'> }) => {
    const g = vec2(float(j), float(i)).toVar();
    const c = n.add(g).toVar();
    const h = fhash3(ubits(c.x), ubits(c.y), salt).toVar();
    const r = g
      .add(vec2(fhf(h), fhf(fmix32(h))))
      .sub(f)
      .toVar();
    const d = dot(r, r).toVar();
    If(d.lessThan(F1), () => {
      F2.assign(F1);
      F1.assign(d);
      cell.assign(c);
    }).ElseIf(d.lessThan(F2), () => {
      F2.assign(d);
    });
  });
  return vec4(sqrt(F1), sqrt(F2), cell);
}).setLayout({
  name: 'fvoronoi',
  type: 'vec4',
  inputs: [
    { name: 'x', type: 'vec2' },
    { name: 'salt', type: 'uint' },
  ],
});

/**
 * A direction from a hash: (1 - t², 2t) / (1 + t²) is the cosine and sine of twice the arctangent of t, here up to
 * 45 degrees, and three bits choose the eighth of the circle. Not cos() and sin(): a card may be off by 1 part in
 * 2,000 in those, which is half a meter at the far side of a furlong.
 */
const fturn = Fn(([h]: [U]) => {
  const t = fhf(h).mul(0.41421357).toVar();
  const t2 = t.mul(t).toVar();
  const d = vec2(float(1).sub(t2), t.mul(2))
    .mul(float(1).div(t2.add(1)))
    .toVar();
  const bit = (n: number) => h.bitAnd(uint(n)).notEqual(uint(0));
  const turned = select(bit(1), d.yx, d).toVar();
  return turned.mul(vec2(select(bit(2), float(-1), float(1)), select(bit(4), float(-1), float(1))));
}).setLayout({ name: 'fturn', type: 'vec2', inputs: [{ name: 'h', type: 'uint' }] });

export interface FieldInfo {
  /** The furlong's hash, 0..1. */
  did: F;
  /** The field's hash, 0..1. */
  fid: F;
  /** Distance to the field's edge (or the furlong's, if nearer), m. */
  edge: F;
  /** Distance to the ends of the field's rows, where the plow turned (all its edges in Flanders), m. */
  ends: F;
  /** Strip width and length (openfield), m. */
  size: V2;
  /** The point in the furlong's own frame (x across its strips), m. */
  q: V2;
  irregular: Node<'bool'>;
  pasture: Node<'bool'>;
  /** Whether the field's edges carry a hedge. */
  hedge: Node<'bool'>;
}

/** The field at a place: emits its code into the caller's shader function. */
export function fieldLayout(p: V2, flanders: F): FieldInfo {
  // --- furlongs (districts): one orientation and strip width each
  const p26 = p.mul(1 / 2600).toVar();
  const dwarp = vec2(fnoise(p26, uint(1)), fnoise(p26, uint(2)))
    .sub(0.5)
    .mul(0.7);
  const dv = fvoronoi(p.mul(1 / 1100).add(dwarp), uint(3)).toVar();
  const cx = ubits(dv.z).toVar();
  const cy = ubits(dv.w).toVar();
  const dh = fhash3(cx, cy, uint(4)).toVar();
  const did = fhf(dh).toVar();
  const dEdge = dv.y.sub(dv.x).mul(1100).mul(0.5);
  const cs = fturn(dh).toVar();
  // Turn about the furlong's own corner, so that a card's rounding stays small.
  const ps = p.sub(dv.zw.mul(1100)).toVar();
  const q = vec2(cs.x.mul(ps.x).sub(cs.y.mul(ps.y)), cs.y.mul(ps.x).add(cs.x.mul(ps.y))).toVar();
  const irregular = fhf(fhash3(cx, cy, uint(7)))
    .lessThan(flanders.mul(0.85).add(0.04))
    .toVar();
  const edge = float(0).toVar();
  const ends = float(0).toVar();
  const size = vec2(140).toVar();
  const fa = uint(0).toVar();
  const fb = uint(0).toVar();
  If(irregular, () => {
    // Flanders: small irregular hedged fields and meadows.
    const p90 = p.mul(1 / 90).toVar();
    const fw2 = vec2(fnoise(p90, uint(5)), fnoise(p90, uint(6)))
      .sub(0.5)
      .mul(0.35);
    const fv = fvoronoi(p.mul(1 / 140).add(fw2), uint(8)).toVar();
    edge.assign(fv.y.sub(fv.x).mul(140).mul(0.5));
    fa.assign(ubits(fv.z));
    fb.assign(ubits(fv.w));
  }).Else(() => {
    // Artois / Picardy openfield: long parallel strips.
    const colW = mix(float(40), float(125), fhf(fhash3(cx, cy, uint(9)))).toVar();
    const col = floor(q.x.div(colW)).toVar();
    fa.assign(ubits(col));
    const colH = fhf(fhash3(dh, fa, uint(10))).toVar();
    const len = mix(float(170), float(480), colH).toVar();
    const yy = q.y.add(colH.mul(len)).toVar();
    const row = floor(yy.div(len));
    fb.assign(ubits(row));
    const fx = fract(q.x.div(colW)).toVar();
    const fy = fract(yy.div(len)).toVar();
    edge.assign(min(min(fx, float(1).sub(fx)).mul(colW), min(fy, float(1).sub(fy)).mul(len)));
    ends.assign(min(fy, float(1).sub(fy)).mul(len));
    size.assign(vec2(colW, len));
  });
  edge.assign(min(edge, dEdge));
  ends.assign(select(irregular, edge, min(ends, dEdge)));
  const fh = fhash3(dh, fa, fb.add(select(irregular, uint(0x51ed27), uint(0)))).toVar();
  return {
    did,
    fid: fhf(fh).toVar(),
    edge,
    ends,
    size,
    q,
    irregular,
    pasture: fhf(fhash3(fh, uint(17), uint(0)))
      .lessThan(flanders.mul(0.45).add(0.18))
      .toVar(),
    hedge: fhf(fhash3(fh, uint(13), uint(0)))
      .lessThanEqual(flanders.mul(0.55).add(0.08))
      .toVar(),
  };
}

// Crater field at a given cell size: (bowl darkness, rim, water, height m). Height is continuous.
export const craters = Fn(([p, cell, density, flanders]: [V2, F, F, F]) => {
  const q = p.div(cell).toVar();
  // Warp so bowls are ragged, not compass-drawn circles.
  q.addAssign(
    vec2(tnoise(q.mul(2.3).add(1.7)), tnoise(q.mul(2.3).add(8.1)))
      .sub(0.5)
      .mul(0.28),
  );
  const n = floor(q).toVar();
  const f = fract(q).toVar();
  const bowl = float(0).toVar();
  const rim = float(0).toVar();
  const wat = float(0).toVar();
  const h = float(0).toVar();
  // Outer loop (TSL's i) is the GLSL's j, inner (TSL's j) its i, so cells are visited in the same order.
  Loop(CELL_RANGE, CELL_RANGE, ({ i, j }: { i: Node<'int'>; j: Node<'int'> }) => {
    const g = vec2(float(j), float(i)).toVar();
    const id = n.add(g).toVar();
    const e = th12(id.mul(1.37).add(3.1));
    If(e.greaterThan(density), () => {
      Continue();
    });
    const o = th22(id);
    const r = th12(id.add(9.7)).mul(0.22).add(0.22).toVar();
    const d = length(g.add(o).sub(f)).div(r).toVar();
    If(d.lessThan(1.7), () => {
      bowl.assign(max(bowl, float(1).sub(smoothstep(0, 1, d))));
      // exp(-pow((d - 1) / 0.24, 2)), written as a square: pow() of a negative base is undefined in both languages.
      const t = d.sub(1).div(0.24);
      const rv = exp(t.mul(t).negate()).toVar();
      rim.assign(max(rim, rv));
      const hh = select(d.lessThan(1), float(1).sub(d.mul(d)).negate(), float(0)).add(rv.mul(0.28));
      // Depth ~0.3x radius for shell holes; big bowls stay comparatively shallow.
      h.addAssign(
        hh
          .mul(r)
          .mul(cell)
          .mul(select(cell.greaterThan(30), float(0.16), float(0.3))),
      );
      If(th12(id.add(5.3)).lessThan(flanders.mul(0.42).add(0.08)).and(d.lessThan(0.55)), () => {
        wat.assign(max(wat, float(1).sub(smoothstep(0.35, 0.55, d))));
      });
    });
  });
  return vec4(bowl, rim, wat, h);
}).setLayout({
  name: 'craters',
  type: 'vec4',
  inputs: [
    { name: 'p', type: 'vec2' },
    { name: 'cell', type: 'float' },
    { name: 'density', type: 'float' },
    { name: 'flanders', type: 'float' },
  ],
});

export const triWave = Fn(([x]: [F]) => abs(fract(x).sub(0.5)).mul(2)).setLayout({
  name: 'triWave',
  type: 'float',
  inputs: [{ name: 'x', type: 'float' }],
});

// Box-filtered coverage of the band |x| < h for a pixel footprint w (metres). Energy-conserving: as w grows past
// 2h the band gets fainter, never wider, so thin features thin out with distance instead of smearing into ribbons.
export const bandCov = Fn(([dd, h, w]: [F, F, F]) => {
  const hw = w.mul(0.5);
  return clamp(dd.add(h), hw.negate(), hw)
    .sub(clamp(dd.sub(h), hw.negate(), hw))
    .div(w);
}).setLayout({
  name: 'bandCov',
  type: 'float',
  inputs: [
    { name: 'dd', type: 'float' },
    { name: 'h', type: 'float' },
    { name: 'w', type: 'float' },
  ],
});

// Distance to a crenellated trench trace around v = 0: fire bays alternating at v = +-a, joined by traverses
// every half period P.
export const crenelDist = Fn(([u, v, P, a]: [F, F, F, F]) => {
  const fu = mod(u, P).toVar();
  const hp = P.mul(0.5);
  const dBay = abs(v.sub(select(fu.lessThan(hp), a, a.negate())));
  const du = min(min(fu, P.sub(fu)), abs(fu.sub(hp)));
  const dTrav = length(vec2(du, max(abs(v).sub(a), 0)));
  return min(dBay, dTrav);
}).setLayout({
  name: 'crenelDist',
  type: 'float',
  inputs: [
    { name: 'u', type: 'float' },
    { name: 'v', type: 'float' },
    { name: 'P', type: 'float' },
    { name: 'a', type: 'float' },
  ],
});

// Coverage of the ring h0 < |x| < h1 (spoil banks either side of a trench).
export const ringCov = (dd: F, h0: Num, h1: Num, w: F): F => bandCov(dd, h1, w).sub(bandCov(dd, h0, w));

// ---------------------------------------------------------------------------------------------------------
// The pattern, section by section.

export interface GroundInput {
  /** World x, z (metres). */
  p: V2;
  /** aLand: forest, town, crater, beach. */
  land: V4;
  /** aFront: signed distance to the front (m), battle freshness 0..1. */
  front: V2;
  /** Ground covered by one pixel (metres), already floored by the caller. */
  px: F;
  /** The feature mask at p (R water coverage, G roads, B aerodrome grass), filtered over the footprint. */
  mask: V4;
  /** The terrain's normal (world), for snow on slopes toward the sun (rich only). */
  normal?: V3;
}

export interface GroundOutput {
  color: V3;
  /** Pseudo-height for the bump normal (metres). */
  bump: F;
  /** Wetness: 0 dry, 1 open water. */
  water: F;
}

/** The working state every section reads and writes. */
interface Ctx {
  u: GroundUniforms;
  c: GroundUniforms['colors'];
  p: V2;
  px: F;
  forest: F;
  town: F;
  crater: F;
  beach: F;
  vFront: F;
  vFresh: F;
  flanders: F;
  warBase: V3;
  micro: F;
  col: V3;
  bump: F;
  water: F;
  /** Set by the sections as the GLSL sets them. */
  tw: F;
  churn: F;
  churnRaw: F;
  // Rich only (visuals step 6), written by the sections for the season's pass:
  /** How much of the crop's texture shows through thin snow or rime, 0..1. */
  exposed: F;
  /** Furrow and rut bottoms, where water stands. */
  trough: F;
  /** Bare soil share (plow 1, grass about 0.15), which darkens when wet. */
  soil: F;
  /** Near a hedged edge: the hedge's foot and its lee stay dark under snow. */
  hedgeNear: F;
  /** The trench cuts' ink, which snow doesn't fill. */
  trenchInk: F;
  /** Wood cover. */
  fw: F;
  /** When a thaw takes a field's snow, 0 first .. 1 last: dark plowed soil first, pasture last, each field its own. */
  melt: F;
}

const col3 = (ctx: Ctx, k: PaletteKey): V3 => ctx.c[k].node;
const field = (ctx: Ctx, i: number): V3 => ctx.u.fieldsNode.element(i);

/** Crop fields and pasture: furlongs of strips (Artois, Picardy) or small hedged fields (Flanders), with margins. */
function fields(ctx: Ctx): void {
  const { p, px, flanders, micro, crater, forest, town } = ctx;
  const pasture = col3(ctx, 'pasture');
  // --- furlongs and fields (fieldLayout; src/world/fields.ts repeats it for the hedgerows)
  const fi = fieldLayout(p, flanders);
  const { did, fid, edge, q, irregular } = fi;
  const rowCoord = select(irregular, q.y, q.x).toVar();
  const pastureChance = flanders.mul(0.45).add(0.18).toVar();
  const isPasture = fi.pasture;
  const fieldCol = vec3(0).toVar();
  If(isPasture, () => {
    fieldCol.assign(pasture);
  }).Else(() => {
    fieldCol.assign(ctx.u.fieldsNode.element(int(fid.mul(5.999))));
  });
  fieldCol.mulAssign(
    th12(vec2(fid.mul(91), 3))
      .mul(0.12)
      .add(0.94),
  );
  // Pull crops toward the local average: real patchwork is lower contrast than a quilt.
  const avgCrop = field(ctx, 0)
    .add(field(ctx, 1))
    .add(field(ctx, 2))
    .add(field(ctx, 3))
    .add(field(ctx, 4))
    .add(field(ctx, 5))
    .div(6)
    .toVar();
  fieldCol.assign(mix(fieldCol, mix(avgCrop, pasture, 0.3), 0.42));
  // Distant fields average out (reduces shimmer).
  const distCol = mix(avgCrop, pasture, pastureChance).mul(did.mul(0.16).add(0.92));
  fieldCol.assign(mix(fieldCol, distCol, smoothstep(25, 140, px).mul(0.75)));
  // Crop rows / furrows (fade out when sub-pixel).
  const rowFreq = float(1)
    .div(fract(fid.mul(7)).mul(1.5).add(2.2))
    .toVar();
  const rowAA = clamp(float(1).sub(px.mul(rowFreq).mul(2)), 0, 1).toVar();
  const rowWave = sin(rowCoord.mul(rowFreq).mul(6.2832)).mul(0.5).add(0.5).toVar();
  If(isPasture.not(), () => {
    fieldCol.mulAssign(float(1).sub(rowAA.mul(rowWave).mul(0.13)));
    // Ridge-and-furrow relief, lit by the sun (the bump normal). None where shellfire has churned the field
    // (crater cover) or in woods and towns.
    const tillK = float(1).sub(smoothstep(0.1, 0.35, max(crater, max(forest, town))));
    ctx.bump.addAssign(rowWave.sub(0.5).mul(0.16).mul(rowAA).mul(tillK));
    // Uneven growth streaks along the rows (rows run along rowAlong).
    const rowAlong = select(irregular, q.x, q.y);
    const streakK = clamp(float(1).sub(px.div(6)), 0, 1).toVar();
    If(streakK.greaterThan(0), () => {
      fieldCol.mulAssign(
        tnoise(vec2(rowCoord.div(3.5), rowAlong.div(55)).add(fid.mul(31)))
          .sub(0.5)
          .mul(0.2)
          .mul(streakK)
          .add(1),
      );
    });
  }).ElseIf(micro.greaterThan(0), () => {
    // Tussocky grass: lumpy relief and clumps of darker and paler blades.
    const tus = tfbm(p.div(1.1).add(3)).toVar();
    ctx.bump.addAssign(
      tus
        .sub(0.5)
        .mul(0.09)
        .mul(micro)
        .mul(float(1).sub(smoothstep(0.1, 0.35, crater))),
    );
    fieldCol.mulAssign(tus.sub(0.5).mul(0.22).mul(micro).add(1));
  });
  // Broad soil moisture variation crosses parcel boundaries; stronger local growth variation breaks up flat
  // fills without erasing the field layout.
  fieldCol.mulAssign(
    tnoise(p.div(900))
      .mul(0.65)
      .add(tnoise(p.div(370)).mul(0.35))
      .mul(0.36)
      .add(0.82),
  );
  fieldCol.mulAssign(
    tnoise(p.div(45).add(fid.mul(13)))
      .sub(0.5)
      .mul(0.36)
      .mul(clamp(float(1).sub(px.div(40)), 0, 1))
      .add(1),
  );
  fieldCol.mulAssign(
    tnoise(p.div(14))
      .sub(0.5)
      .mul(0.24)
      .mul(clamp(float(1).sub(px.div(6)), 0, 1))
      .add(1),
  );
  fieldCol.mulAssign(tnoise(p.div(1.7)).sub(0.5).mul(0.16).mul(micro).add(1));
  ctx.col.assign(fieldCol);

  // Field margins: grassy verges everywhere, hedgerows on some (mostly Flanders).
  const edgeAA = max(px.mul(0.75), 0.4).toVar();
  const vergeW = 1.6;
  const verge = float(1)
    .sub(smoothstep(edgeAA.negate().add(vergeW), edgeAA.add(vergeW), edge))
    .mul(min(1, float(vergeW).div(edgeAA)));
  ctx.col.assign(mix(ctx.col, pasture.mul(0.92), verge.mul(0.6)));
  const hedgeW = 2.8;
  const hedgeCov = float(1)
    .sub(smoothstep(edgeAA.negate().add(hedgeW), edgeAA.add(hedgeW), edge))
    .mul(min(1, float(hedgeW).div(edgeAA)));
  const hasHedge = select(fi.hedge, float(1), float(0));
  ctx.col.assign(
    mix(
      ctx.col,
      col3(ctx, 'hedge'),
      hedgeCov
        .mul(hasHedge)
        .mul(0.9)
        .mul(float(1).sub(smoothstep(0.2, 0.5, crater))),
    ),
  );
}

// ---------------------------------------------------------------------------------------------------------
// Medium and up (visuals plan step 6): each crop drawn its own way, snow, frost and wet ground. Every feature is
// box-filtered or faded by the footprint, so that from above it turns into its mean rather than shimmering.

/** 1 below a footprint of a metres, 0 beyond b. */
const fade = (px: F, a: number, b: number): F => float(1).sub(smoothstep(a, b, px));

/**
 * Box-filtered coverage of lines of half-width hw every P metres (at x = 0 mod P), turning into their mean 2hw/P
 * once a pixel spans most of a period.
 */
const stripes = (x: F, P: Num, hw: Num, px: F): F => {
  const Pf = typeof P === 'number' ? float(P) : P;
  const d = float(0.5)
    .sub(abs(fract(x.div(Pf)).sub(0.5)))
    .mul(Pf);
  return mix(
    bandCov(d, typeof hw === 'number' ? float(hw) : hw, max(px, 0.02)),
    (typeof hw === 'number' ? float(hw) : hw).mul(2).div(Pf),
    smoothstep(Pf.mul(0.3), Pf.mul(0.9), px),
  );
};

/** A ridge profile, 0 in the furrow to 1 on the crown, turning into 0.5 once a pixel spans a period. */
const ridges = (x: F, P: Num, px: F): F => {
  const Pf = typeof P === 'number' ? float(P) : P;
  const t = triWave(x.div(Pf));
  return mix(t.mul(t).mul(float(3).sub(t.mul(2))), float(0.5), smoothstep(Pf.mul(0.25), Pf.mul(0.7), px));
};

/** Crop fields and pasture, each kind with its own texture: the rich version of fields(). */
function fieldsRich(ctx: Ctx): void {
  const { p, px, flanders, micro, crater, forest, town } = ctx;
  const pasture = col3(ctx, 'pasture');
  const mud = col3(ctx, 'mud');
  const chalk = col3(ctx, 'chalk');
  const S = ctx.u.state;
  const fi = fieldLayout(p, flanders);
  const { did, fid, edge, q, irregular } = fi;
  const pastureChance = flanders.mul(0.45).add(0.18).toVar();
  const isPasture = fi.pasture;
  const idx = int(fid.mul(5.999)).toVar();
  const kind = ctx.u.kindsNode.element(idx).toVar();
  const fieldCol = vec3(0).toVar();
  If(isPasture, () => {
    fieldCol.assign(pasture);
  }).Else(() => {
    fieldCol.assign(ctx.u.fieldsNode.element(idx));
  });
  fieldCol.mulAssign(
    th12(vec2(fid.mul(91), 3))
      .mul(0.12)
      .add(0.94),
  );
  const avgCrop = field(ctx, 0)
    .add(field(ctx, 1))
    .add(field(ctx, 2))
    .add(field(ctx, 3))
    .add(field(ctx, 4))
    .add(field(ctx, 5))
    .div(6)
    .toVar();
  fieldCol.assign(mix(fieldCol, mix(avgCrop, pasture, 0.3), 0.36));
  const distCol = mix(avgCrop, pasture, pastureChance).mul(did.mul(0.16).add(0.92));
  fieldCol.assign(mix(fieldCol, distCol, smoothstep(40, 180, px).mul(0.7)));

  // The headland: where the plow and the drill turned, the rows run across the field's end.
  const headW = tnoise(p.div(23).add(fid.mul(17)))
    .mul(3)
    .add(5)
    .toVar();
  const head = fi.ends.lessThan(headW).and(isPasture.not()).toVar();
  const across0 = select(irregular, q.y, q.x);
  const along0 = select(irregular, q.x, q.y);
  const a = select(head, along0, across0).toVar();
  const b = select(head, across0, along0).toVar();
  const tillK = float(1)
    .sub(smoothstep(0.1, 0.35, max(crater, max(forest, town))))
    .toVar();
  const h1 = fract(fid.mul(13.7)).toVar();
  const h2 = fract(fid.mul(29.3)).toVar();

  If(isPasture, () => {
    ctx.exposed.assign(0.2);
    ctx.soil.assign(0.12);
    If(micro.greaterThan(0), () => {
      const tus = tfbm(p.div(1.1).add(3)).toVar();
      ctx.bump.addAssign(
        tus
          .sub(0.5)
          .mul(0.09)
          .mul(micro)
          .mul(float(1).sub(smoothstep(0.1, 0.35, crater))),
      );
      fieldCol.mulAssign(tus.sub(0.5).mul(0.22).mul(micro).add(1));
    });
    If(px.lessThan(24), () => {
      // Grazed unevenly: darker tufts of rushes and nettles, paler bitten patches, and the paths the cattle tread
      // along the hedges, to the gate and the water.
      const graze = tnoise(p.div(6.5).add(fid.mul(9)))
        .sub(0.5)
        .mul(0.2)
        .mul(fade(px, 8, 24));
      const tuft = smoothstep(0.7, 0.86, tnoise(p.div(1.6).add(9))).mul(fade(px, 1.2, 3));
      const clump = smoothstep(0.7, 0.84, tblob(p.div(5).add(fid.mul(41)))).mul(fade(px, 3, 8));
      fieldCol.mulAssign(graze.add(1).sub(tuft.mul(0.22)).sub(clump.mul(0.14)));
      const v = tvoronoi(p.div(36).add(fid.mul(7))).toVar();
      const dPath = abs(
        v.y
          .sub(v.x)
          .mul(18)
          .add(tnoise(p.div(5)).sub(0.5).mul(1.6)),
      );
      const path = bandCov(dPath, float(0.4), max(px, 0.05))
        .mul(step(0.5, fract(v.z.mul(7.3))))
        .mul(fade(px, 6, 24))
        .toVar();
      fieldCol.assign(mix(fieldCol, mix(fieldCol, mud.mul(1.25), 0.55), path.mul(0.8)));
      ctx.trough.assign(path.mul(0.6));
      ctx.soil.assign(max(ctx.soil, path));
    });
  })
    .ElseIf(kind.lessThan(0.5), () => {
      // Grain: the lines of the drill's bouts and the binder's wheels, a sheen of wind over the ears, lodged patches.
      ctx.exposed.assign(0.25);
      ctx.soil.assign(0.2);
      const tP = mix(float(14), float(22), h1);
      const tl = stripes(a.add(0.75), tP, 0.35, px).add(stripes(a.sub(0.75), tP, 0.35, px));
      fieldCol.mulAssign(float(1).sub(tl.mul(0.16)));
      ctx.trough.assign(tl.mul(0.5));
      const drill = ridges(a, 0.18, px);
      fieldCol.mulAssign(drill.sub(0.5).mul(0.1).add(1));
      If(px.lessThan(40), () => {
        // Sheen: bands across the westerly wind, bent by gusts; a larger swell within the field.
        const pw = vec2(p.x.mul(0.94).add(p.y.mul(0.34)), p.y.mul(0.94).sub(p.x.mul(0.34)));
        const bend = tnoise(p.div(55).add(fid.mul(3))).mul(4);
        const sheen = tnoise(vec2(pw.x.div(10).add(bend), pw.y.div(30)))
          .sub(0.5)
          .mul(0.34)
          .mul(fade(px, 3, 12))
          .add(
            tnoise(p.div(46).add(fid.mul(7)))
              .sub(0.5)
              .mul(0.18)
              .mul(fade(px, 18, 40)),
          );
        const lodged = smoothstep(0.66, 0.82, tblob(p.div(17).add(fid.mul(23)))).mul(fade(px, 10, 30));
        // Lit bands go golden (less blue), so the sheen reads as ripe ears, not as grey.
        fieldCol.mulAssign(
          vec3(sheen, sheen, min(sheen, sheen.mul(0.4)))
            .add(1)
            .sub(lodged.mul(0.16)),
        );
      });
      ctx.bump.addAssign(drill.sub(0.5).mul(0.03).mul(tillK));
    })
    .ElseIf(kind.lessThan(1.5), () => {
      // Roots (beet, potatoes, mangolds): green rows over dark soil, with gaps.
      ctx.exposed.assign(0.55);
      ctx.soil.assign(0.5);
      const rP = mix(float(0.55), float(0.72), h1);
      const soilRow = stripes(a, rP, rP.mul(0.2), px).toVar();
      const gaps = smoothstep(0.58, 0.8, tnoise(vec2(a.div(1.5), b.div(7)).add(fid.mul(19)))).mul(fade(px, 4, 14));
      const soilCol = mud.mul(1.15);
      fieldCol.assign(mix(fieldCol, soilCol, min(soilRow.add(gaps.mul(0.5)), 1).mul(0.6)));
      const rr = ridges(a.add(rP.mul(0.5)), rP, px);
      ctx.bump.addAssign(rr.sub(0.5).mul(0.1).mul(tillK));
      ctx.trough.assign(soilRow);
      // Uneven drilling in bands along the rows, and yellowing and thinner patches at 10–30 m.
      fieldCol.mulAssign(
        tnoise(vec2(a.div(4.5), b.div(40)).add(fid.mul(11)))
          .sub(0.5)
          .mul(0.24)
          .mul(fade(px, 6, 20))
          .add(1),
      );
      fieldCol.mulAssign(
        tnoise(p.div(13).add(fid.mul(5)))
          .sub(0.5)
          .mul(0.18)
          .mul(fade(px, 12, 30))
          .add(1),
      );
    })
    .ElseIf(kind.lessThan(2.5), () => {
      // Hay: mown and raked into swaths, or built into haycocks in rows.
      ctx.exposed.assign(0.3);
      ctx.soil.assign(0.2);
      const cut = mix(fieldCol, chalk, 0.18).mul(1.1);
      const swathCol = mix(fieldCol, pasture, 0.3).mul(0.86);
      const cocks = h2.greaterThan(0.55);
      const hP = mix(float(3.6), float(5), h1);
      const sw = stripes(a, hP, 0.6, px)
        .mul(select(cocks, float(0.25), float(1)))
        .toVar();
      fieldCol.assign(mix(cut, swathCol, sw));
      ctx.bump.addAssign(sw.mul(0.12).mul(fade(px, 1, 3)));
      If(cocks.and(px.lessThan(3)), () => {
        const g = vec2(a, b).div(9).toVar();
        const cell = floor(g);
        const o = th22(cell.add(fid.mul(113)))
          .mul(0.4)
          .add(0.3);
        const d = length(fract(g).sub(o)).mul(9);
        const cock = float(1)
          .sub(smoothstep(0.7, px.mul(0.5).add(1.05), d))
          .mul(fade(px, 1.2, 3))
          .toVar();
        fieldCol.assign(mix(fieldCol, swathCol.mul(0.9), cock));
        ctx.bump.addAssign(cock.mul(0.8));
      });
    })
    .ElseIf(kind.lessThan(3.5), () => {
      // Plow: the furrow slices, lands of 9–16 m between dead furrows, clods, and chalk and flints turned up in Artois.
      ctx.exposed.assign(0.7);
      ctx.soil.assign(1);
      const landP = mix(float(9), float(16), h1);
      const dead = stripes(a, landP, 0.35, px).toVar();
      const crown = ridges(a.add(landP.mul(0.5)), landP, px);
      const slice = ridges(a, 0.3, px).toVar();
      fieldCol.mulAssign(float(1).sub(dead.mul(0.4)).mul(crown.sub(0.5).mul(0.16).add(1)).mul(slice.sub(0.5).mul(0.24).add(1)));
      ctx.bump.addAssign(slice.sub(0.5).mul(0.08).sub(dead.mul(0.16)).add(crown.sub(0.5).mul(0.1)).mul(tillK));
      If(px.lessThan(0.9), () => {
        const cl = tnoise(p.div(0.42).add(fid.mul(3)))
          .sub(0.5)
          .mul(fade(px, 0.35, 0.9));
        fieldCol.mulAssign(cl.mul(0.3).add(1));
        ctx.bump.addAssign(cl.mul(0.06));
      });
      // Chalk shows on the crowns of the lands, as faint streaks along the plowing, in Artois only (north of the
      // Somme's loam, south of Flanders' clay): warm off-white, never a grey patch.
      const artois = smoothstep(50.18, 50.3, float(50.3).sub(p.y.div(111200))).mul(float(1).sub(flanders));
      const flint = smoothstep(0.62, 0.95, crown)
        .mul(smoothstep(0.45, 0.75, tblob(p.div(60).add(2))))
        .mul(artois)
        .mul(0.16);
      fieldCol.assign(mix(fieldCol, chalk.mul(vec3(1.08, 1.02, 0.9)), flint));
      ctx.trough.assign(max(dead, float(1).sub(slice).mul(0.6)));
      ctx.exposed.assign(slice.mul(0.5).add(crown.mul(0.5)).mul(float(1).sub(dead)));
    })
    .Else(() => {
      // Stubble: pale straw in the reaper's passes, with weeds coming through.
      ctx.exposed.assign(0.45);
      ctx.soil.assign(0.55);
      const passes = stripes(a, 1.4, 0.3, px);
      fieldCol.mulAssign(passes.mul(0.1).add(0.96));
      fieldCol.mulAssign(ridges(a, 0.18, px).sub(0.5).mul(0.12).add(1));
      const weeds = smoothstep(0.58, 0.8, tnoise(p.div(11).add(fid.mul(27)))).mul(fade(px, 10, 28));
      fieldCol.assign(mix(fieldCol, pasture.mul(0.95), weeds.mul(0.3)));
    });
  // Headlands are trodden by the teams: a little greener and weedier in crops, darker on plow.
  fieldCol.assign(
    mix(
      fieldCol,
      mix(fieldCol, pasture.mul(0.9), select(kind.greaterThan(2.5), float(0.08), float(0.2))),
      select(head, float(1), float(0)),
    ),
  );
  // Soil moisture across parcels, and growth within each field at 20–100 m.
  fieldCol.mulAssign(
    tnoise(p.div(900))
      .mul(0.65)
      .add(tnoise(p.div(370)).mul(0.35))
      .mul(0.36)
      .add(0.82),
  );
  fieldCol.mulAssign(
    tnoise(p.div(45).add(fid.mul(13)))
      .sub(0.5)
      .mul(0.3)
      .mul(fade(px, 25, 60))
      .add(
        tnoise(p.div(90).add(fid.mul(5)))
          .sub(0.5)
          .mul(0.14),
      )
      .add(1),
  );
  fieldCol.mulAssign(
    tnoise(p.div(14))
      .sub(0.5)
      .mul(0.2)
      .mul(fade(px, 3, 8))
      .add(1),
  );
  fieldCol.mulAssign(tnoise(p.div(1.7)).sub(0.5).mul(0.16).mul(micro).add(1));
  // Damp hollows: darker, and holding water when the ground is sodden.
  const hollowN = tblob(p.div(170).add(11)).toVar();
  const hollow = smoothstep(0.58, 0.8, hollowN);
  fieldCol.mulAssign(float(1).sub(hollow.mul(S.wet.mul(0.14).add(0.06))));
  const pond = smoothstep(0.8, 0.88, hollowN.add(tnoise(p.div(12)).sub(0.5).mul(0.06))).mul(smoothstep(0.6, 0.95, S.sodden));
  fieldCol.assign(mix(fieldCol, mix(mud.mul(0.5), col3(ctx, 'water').mul(1.2), 0.6), pond.mul(0.85)));
  ctx.water.assign(max(ctx.water, pond.mul(0.8)));
  ctx.col.assign(fieldCol);
  ctx.melt.assign(
    clamp(
      fract(fid.mul(53.1))
        .mul(0.45)
        .add(0.35)
        .sub(ctx.soil.mul(0.3))
        .add(select(isPasture, float(0.15), float(0))),
      0.02,
      0.98,
    ),
  );

  // Margins: a ragged verge where the crop thins out, grassy, and hedges on some edges.
  const edgeAA = max(px.mul(0.75), 0.4).toVar();
  const ragged = edge.add(
    tnoise(p.div(6.5).add(3))
      .sub(0.5)
      .mul(3)
      .mul(fade(px, 3, 8)),
  );
  const thin = float(1)
    .sub(smoothstep(0.8, 3.8, ragged))
    .mul(fade(px, 6, 20));
  ctx.col.assign(mix(ctx.col, mix(ctx.col, pasture.mul(0.9), 0.5), thin.mul(0.45)));
  const vergeW = 1.6;
  const verge = float(1)
    .sub(smoothstep(edgeAA.negate().add(vergeW), edgeAA.add(vergeW), edge))
    .mul(min(1, float(vergeW).div(edgeAA)));
  ctx.col.assign(mix(ctx.col, pasture.mul(0.92), verge.mul(0.6)));
  const hedgeW = 2.8;
  const hedgeCov = float(1)
    .sub(smoothstep(edgeAA.negate().add(hedgeW), edgeAA.add(hedgeW), edge))
    .mul(min(1, float(hedgeW).div(edgeAA)));
  const hasHedge = select(fi.hedge, float(1), float(0));
  ctx.col.assign(
    mix(
      ctx.col,
      col3(ctx, 'hedge'),
      hedgeCov
        .mul(hasHedge)
        .mul(0.9)
        .mul(float(1).sub(smoothstep(0.2, 0.5, crater))),
    ),
  );
  // The hedge's foot and its lee: snow lies thin and the ground shows dark there.
  const lee = tnoise(p.div(9).add(4)).mul(3).add(3.5);
  ctx.hedgeNear.assign(
    float(1)
      .sub(smoothstep(lee.sub(1.5), lee.add(edgeAA), edge))
      .mul(hasHedge),
  );
}

/** The day's ground over everything drawn so far: wet soil and water, hoar frost, snow. */
function seasonGround(ctx: Ctx, m: V4, n: V3 | undefined): void {
  const { p, px } = ctx;
  const S = ctx.u.state;
  const road = smoothstep(0.4, 0.85, m.y).toVar();
  const aero = smoothstep(0.3, 0.7, m.z).toVar();
  const river = smoothstep(0.3, 0.7, m.x).toVar();
  const soil = max(max(ctx.soil, ctx.churnRaw), max(road, ctx.tw.mul(0.5))).toVar();
  const fresh = clamp(ctx.vFresh.div(max(ctx.crater, 0.05)), 0, 1).toVar();

  // --- wet: darker soil, water in the furrows, puddles on the roads, the trench belt flooding.
  ctx.col.mulAssign(float(1).sub(S.wet.mul(soil.mul(0.24).add(0.08))));
  ctx.water.assign(max(ctx.water, ctx.trough.mul(smoothstep(0.45, 0.95, S.wet)).mul(0.45)));
  // Puddles and pools are under a pixel beyond a 40 m footprint: skipped there, where the ground is computed.
  If(S.wet.greaterThan(0.3).and(px.lessThan(40)), () => {
    const pud = smoothstep(0.62, 0.76, tblob(p.div(5.5).add(4)))
      .mul(road)
      .mul(smoothstep(0.35, 0.8, S.wet))
      .toVar();
    ctx.col.assign(mix(ctx.col, ctx.col.mul(0.55), pud));
    ctx.water.assign(max(ctx.water, pud.mul(0.7)));
    const fl = smoothstep(
      S.sodden.mul(-0.12).add(0.78),
      S.sodden.mul(-0.12).add(0.86),
      tblob(p.div(14).add(6)).add(tnoise(p.div(7)).sub(0.5).mul(0.05)),
    )
      .mul(ctx.churnRaw)
      .mul(smoothstep(0.5, 0.95, S.sodden))
      .toVar();
    ctx.col.assign(mix(ctx.col, mix(ctx.warBase.mul(0.4), col3(ctx, 'water').mul(1.2), 0.45), fl.mul(0.85)));
    ctx.water.assign(max(ctx.water, fl.mul(0.8)));
  });

  // --- hoar frost: grass and crops whiten, plow ridges rime.
  const rime = vec3(0.46, 0.5, 0.54);
  const fk = S.frost
    .mul(float(1).sub(ctx.tw))
    .mul(float(1).sub(clamp(ctx.water.mul(2), 0, 1)))
    .mul(float(1).sub(ctx.fw.mul(0.5)))
    .mul(float(1).sub(road.mul(0.6)));
  ctx.col.assign(mix(ctx.col, rime, fk.mul(ctx.exposed.mul(0.25).add(0.2))));

  // --- snow
  If(S.snow.greaterThan(0.001), () => {
    const sn = S.snow;
    const th = S.thaw;
    const fineK = fade(px, 4, 12);
    const thK = smoothstep(0, 0.12, th).toVar();
    // A thaw takes the snow field by field (ctx.melt), dark plowed soil first and pasture last; it lingers in the
    // furrows, along the hedges and on slopes away from the sun, so from above it thins to streaks that follow the
    // fields. Every term is a filtered mean already, so far off a field fades evenly instead of sparkling.
    let linger: F = ctx.trough.mul(0.22).add(ctx.hedgeNear.mul(0.3));
    if (n) linger = linger.add(smoothstep(0.02, 0.14, n.z.negate()).mul(0.2));
    const within = tnoise(p.div(24).add(ctx.melt.mul(31)))
      .sub(0.5)
      .mul(0.12)
      .mul(fade(px, 8, 30));
    const keep = ctx.melt.mul(0.85).add(linger).add(within);
    const thawed = smoothstep(th.sub(0.06), th.add(0.06), keep);
    // Fresh snow lies whole, scoured thinner in broad streaks by the wind.
    const cover = mix(float(1), thawed, thK).toVar();
    cover.mulAssign(float(1).sub(smoothstep(0.55, 0.85, tblob(p.div(230).add(vec2(p.y.div(900), 0)))).mul(0.22)));
    if (n) {
      // Thinner on slopes toward the sun.
      const sunH = vec2(S.sun.x, S.sun.z);
      const sl = dot(n.xz, sunH.div(max(length(sunH), 1e-3)));
      cover.mulAssign(float(1).sub(smoothstep(0.02, 0.14, sl).mul(th.mul(0.55).add(0.35))));
    }
    // Even a full cover leaves the plow's ridges and the stubble a little grey; thin or thawing snow shows more.
    const show = clamp(float(1).sub(sn).mul(0.5).add(th.mul(0.4)).add(0.5), 0, 1);
    cover.mulAssign(float(1).sub(ctx.exposed.mul(show).mul(0.9)));
    // The hedge's foot shows a little under a whole cover (a thaw keeps snow there: linger above).
    cover.mulAssign(float(1).sub(ctx.hedgeNear.mul(float(1).sub(thK).mul(0.3))));
    cover.mulAssign(float(1).sub(ctx.trenchInk.mul(0.85)));
    cover.mulAssign(float(1).sub(ctx.fw.mul(0.6)));
    cover.mulAssign(float(1).sub(river));
    cover.mulAssign(float(1).sub(clamp(ctx.water.mul(1.4), 0, 1).mul(0.8)));
    cover.mulAssign(float(1).sub(road.mul(0.2)).sub(ctx.churn.mul(fresh).mul(0.45)));
    const dirty = max(max(road.mul(0.75), aero.mul(0.3)), max(ctx.tw.mul(0.4), ctx.churnRaw.mul(fresh.mul(0.35).add(0.35))));
    const snowCol = vec3(0.6, 0.62, 0.655)
      .mul(
        tnoise(p.div(3.3))
          .sub(0.5)
          .mul(0.07)
          .mul(fineK)
          .add(tnoise(p.div(140).add(8)).sub(0.5).mul(0.06))
          .add(1),
      )
      .toVar();
    const sc = mix(mix(snowCol, snowCol.mul(0.86), th), mix(snowCol, ctx.warBase.mul(0.85), 0.6), dirty);
    const k = cover.mul(smoothstep(0, 0.35, sn)).toVar();
    ctx.col.assign(mix(ctx.col, sc, k));
    ctx.bump.mulAssign(float(1).sub(k.mul(0.7)));
    ctx.water.mulAssign(float(1).sub(k));
  });
}

/** Woods: canopy tone at stand, clump and crown scales, each fading to its mean when it is under a pixel. */
function woods(ctx: Ctx): void {
  const { p, px, forest, crater } = ctx;
  const fw = smoothstep(
    0.46,
    0.56,
    forest.add(tnoise(p.div(40)).sub(0.5).mul(0.12)).add(
      tnoise(p.div(260))
        .sub(0.5)
        .mul(0.35)
        .mul(smoothstep(20, 120, px)),
    ),
  ).toVar();
  If(fw.greaterThan(0.002), () => {
    // Canopy tone varies at every scale that survives the pixel footprint, so a wood seen from altitude is
    // mottled mid-green, never a flat ink blot: stands (~200 m), clumps (~15 m, fading to their mean) and lit crowns.
    const stand = tnoise(p.div(230).add(3))
      .mul(0.6)
      .add(tnoise(p.div(75).add(11)).mul(0.4))
      .toVar();
    const clumpN = float(0.5).toVar();
    If(px.lessThan(40), () => {
      clumpN.assign(tfbm(p.div(14).add(7)));
    });
    const clump = mix(clumpN, float(0.5), smoothstep(8, 40, px));
    const canopy = mix(
      col3(ctx, 'forestDark'),
      col3(ctx, 'forest'),
      clamp(clump.sub(0.5).mul(1.6).add(0.5).add(stand.sub(0.5).mul(0.9)), 0, 1),
    ).toVar();
    canopy.mulAssign(stand.mul(0.32).add(0.84));
    // Individual crowns: lit tops, shadowed gaps; mean ~1 so distance keeps the tone.
    const crownK = clamp(float(1).sub(px.div(3)), 0, 1).toVar();
    If(crownK.greaterThan(0), () => {
      const cv = tvoronoi(p.div(5.5).add(21));
      canopy.mulAssign(
        mix(
          float(1),
          float(1)
            .sub(smoothstep(0.15, 0.8, cv.x))
            .mul(0.55)
            .add(0.7),
          crownK,
        ),
      );
    });
    // War-shattered woods become grey-brown stumps and mud.
    canopy.assign(mix(canopy, mix(ctx.warBase, col3(ctx, 'deadWood'), 0.55), smoothstep(0.4, 0.75, crater)));
    ctx.col.assign(mix(ctx.col, canopy, fw));
    if (ctx.u.rich) ctx.fw.assign(fw);
  });
}

/** Towns: built-up ground (streets, yards, gardens). */
function towns(ctx: Ctx): void {
  const { p, town } = ctx;
  ctx.tw.assign(smoothstep(0.2, 0.55, town.add(tnoise(p.div(60)).sub(0.5).mul(0.3))));
  const townCol = mix(col3(ctx, 'townGround'), col3(ctx, 'pasture').mul(0.85), step(0.62, tnoise(p.div(22))).mul(0.6)).mul(
    tnoise(p.div(7)).mul(0.2).add(0.9),
  );
  ctx.col.assign(mix(ctx.col, townCol, ctx.tw));
}

/**
 * The war zone: neglected rear fields, churned ground and craters. vFresh: 1 = ground fought over now (raw mud);
 * it decays as weeds and grass reclaim abandoned battlefields, which stay pocked with overgrown craters.
 */
function warGround(ctx: Ctx): void {
  const { p, px, crater, flanders, warBase, micro } = ctx;
  const mud0 = col3(ctx, 'mud');
  const chalk = col3(ctx, 'chalk');
  const pasture = col3(ctx, 'pasture');
  const fresh = clamp(ctx.vFresh.div(max(crater, 0.05)), 0, 1).toVar();
  // Large-scale mottling (km scale) so the war zone never reads as flat paving from altitude.
  const mot = tnoise(p.div(1500).add(4))
    .mul(0.55)
    .add(tnoise(p.div(480).add(9)).mul(0.3))
    .add(tnoise(p.div(160)).mul(0.15))
    .toVar();
  ctx.col.assign(
    mix(
      ctx.col,
      mix(pasture, mud0, 0.45).mul(tnoise(p.div(50)).mul(0.2).add(0.9)),
      smoothstep(0.1, 0.4, crater)
        .mul(0.45)
        .mul(mix(float(0.6), float(1), fresh)),
    ),
  );
  ctx.churnRaw.assign(smoothstep(0.34, 0.85, crater.add(mot.sub(0.5).mul(0.18))));
  ctx.churn.assign(ctx.churnRaw.mul(smoothstep(0.08, 0.5, fresh)));
  const { churn, churnRaw } = ctx;
  If(churnRaw.greaterThan(0.002), () => {
    // Fine grain fades out before it can alias into "gravel" at altitude.
    const grain = mix(tfbm(p.div(22)), float(0.5), smoothstep(3, 9, px)).toVar();
    const mud = warBase.mul(mot.mul(0.22).add(0.76).add(grain.mul(0.26))).toVar();
    // Upcast chalk (Artois/Somme) in streaks and splashes; standing water and dark wet mud in Flanders.
    const chalkN = tblob(p.div(55).add(3))
      .mul(0.5)
      .add(tnoise(p.div(260).add(1.7)).mul(0.5))
      .toVar();
    // Chalk spoil is thickest along the trench systems; elsewhere only faint patches.
    const nearLine = float(1)
      .sub(smoothstep(500, 2200, abs(ctx.vFront)))
      .mul(0.65)
      .add(0.35);
    mud.assign(
      mix(
        mud,
        chalk.mul(grain.mul(0.1).add(0.92)),
        float(1)
          .sub(flanders)
          .mul(smoothstep(0.6, 0.85, chalkN))
          .mul(0.45)
          .mul(nearLine),
      ),
    );
    mud.assign(
      mix(
        mud,
        warBase.mul(0.62),
        flanders
          .mul(0.7)
          .add(0.3)
          .mul(smoothstep(0.55, 0.8, tblob(p.div(140).add(5))))
          .mul(0.3),
      ),
    );
    // Mid-scale wet/dry mottling and scattered debris (timber, wire, kit) close up.
    mud.mulAssign(
      tnoise(p.div(28).add(6))
        .mul(0.2)
        .mul(clamp(float(1).sub(px.div(5)), 0, 1))
        .add(0.9),
    );
    mud.mulAssign(
      float(1).sub(
        step(0.955, th12(floor(p.div(1.4))))
          .mul(0.35)
          .mul(micro),
      ),
    );
    // Regrowth: coarse grass, thistle and poppies over old shell-holes.
    const weeds = mix(pasture.mul(0.85), mud0.mul(1.3), tnoise(p.div(90).add(2)).mul(0.3).add(0.48))
      .mul(mot.mul(0.26).add(0.84))
      .toVar();
    weeds.assign(
      mix(
        weeds,
        chalk.mul(0.9),
        float(1)
          .sub(flanders)
          .mul(smoothstep(0.66, 0.86, chalkN))
          .mul(0.35),
      ),
    );
    ctx.col.assign(mix(ctx.col, mix(weeds, mud, smoothstep(0.1, 0.6, fresh)), churnRaw));
  });
  If(crater.greaterThan(0.12).and(px.greaterThan(14)), () => {
    // Far: big craters and shell-hole clusters still texture the ground.
    const cd = smoothstep(0.18, 0.8, crater);
    const c3 = vec4(0).toVar();
    If(px.lessThan(45), () => {
      c3.assign(craters(p.add(77), float(55), cd.mul(0.4), flanders));
    });
    const cluster = smoothstep(0.45, 0.8, tnoise(p.div(110).add(13))).mul(churnRaw);
    ctx.col.mulAssign(float(1).sub(crater.mul(0.07)).sub(c3.x.mul(0.16).mul(churnRaw)).sub(cluster.mul(0.08)));
    ctx.water.assign(max(ctx.water, churn.mul(0.35).mul(flanders)));
  }).ElseIf(crater.greaterThan(0.12), () => {
    const df = clamp(float(1).sub(px.div(2.2)), 0, 1);
    const cd = smoothstep(0.18, 0.8, crater).toVar();
    const c1 = vec4(0).toVar();
    const c2 = vec4(0).toVar();
    If(px.lessThan(3), () => {
      c1.assign(craters(p, float(8), cd.mul(0.95), flanders));
    });
    If(px.lessThan(7), () => {
      c2.assign(craters(p.add(311), float(21), cd.mul(0.75), flanders));
    });
    const c3 = craters(p.add(77), float(55), cd.mul(0.4), flanders).toVar();
    const bowl = max(max(c1.x, c2.x), c3.x);
    const rimL = max(max(c1.y, c2.y), c3.y);
    // Standing water only in freshly churned ground; regrown shell-holes drain and grass over.
    const wat = max(max(c1.z, c2.z.mul(0.8)), c3.z.mul(0.6))
      .mul(smoothstep(0.35, 0.7, crater))
      .mul(
        ctx.u.rich
          ? max(smoothstep(0.2, 0.7, fresh), ctx.u.state.sodden.mul(0.7)).mul(ctx.u.state.sodden.add(0.5).min(1.3))
          : smoothstep(0.2, 0.7, fresh),
      );
    const cf = mix(float(0.15), float(1), clamp(float(1).sub(px.div(8)), 0, 1)).toVar();
    ctx.col.mulAssign(float(1).sub(bowl.mul(max(churn, churnRaw.mul(0.6)).mul(0.16).add(0.06)).mul(cf)));
    ctx.col.assign(mix(ctx.col, mix(chalk, warBase.mul(1.2), flanders), rimL.mul(0.18).mul(cf).mul(churn)));
    const wk = wat.mul(clamp(float(1).sub(px.div(4)), 0, 1)).toVar();
    // Murky shell-hole water: silty brown-grey, reflective but not a mirror.
    ctx.col.assign(mix(ctx.col, mix(warBase.mul(0.42), col3(ctx, 'water').mul(1.25), 0.4), wk.mul(0.92)));
    ctx.water.assign(max(ctx.water, wk.mul(0.55)));
    // Average darkening where craters are sub-pixel.
    ctx.col.mulAssign(float(1).sub(crater.mul(0.1).mul(float(1).sub(cf))));
    ctx.bump.addAssign(c1.w.add(c2.w).add(c3.w).mul(df).mul(churn.mul(0.9).add(0.1)));
    // Wet mud glints where craters are sub-pixel (Flanders).
    ctx.water.assign(max(ctx.water, churn.mul(0.35).mul(flanders).mul(float(1).sub(cf))));
  });
}

/**
 * Trenches, read like a period reconnaissance photograph: thin dark cuts edged by pale spoil, drawn with
 * box-filtered coverage (bandCov) so they thin with distance rather than widening into ink. See DECISIONS
 * "Trenches drawn as energy-conserving lines".
 */
function trenches(ctx: Ctx, along: F): void {
  const { p, px, flanders, warBase } = ctx;
  If(ctx.u.trenches.node.greaterThan(0.5).and(abs(ctx.vFront).lessThan(1400)).and(px.lessThan(40)), () => {
    const d = ctx.vFront.toVar();
    // Filter footprint across the line; a touch wider than px keeps it stable.
    const w = max(px.mul(0.8), 0.25).toVar();
    // Fire and support trenches are crenellated (bays and traverses); the reserve line zig-zags. Once a bay is
    // only a few pixels long the pattern averages out: fade it and widen the cut by the path-length ratio so its
    // ink is conserved.
    const zk = float(1)
      .sub(smoothstep(1.5, 3.5, px))
      .toVar();
    const zig = triWave(along.div(16)).sub(0.5).mul(7).mul(zk).toVar();
    const tr = float(0).toVar();
    const spoil = float(0).toVar();
    // Fire, support and reserve trenches on each side (unrolled: the loop counters pick constants).
    for (let s = 0; s < 2; s++) {
      const sg = s === 0 ? 1 : -1;
      for (let k = 0; k < 3; k++) {
        const off = k === 0 ? 110 : k === 1 ? 290 : 640;
        const wob = tnoise(vec2(along.div(120), k + s * 3))
          .sub(0.5)
          .mul(30);
        const v = d.sub(wob.add(off).mul(sg)).toVar();
        // Nothing of this trench reaches further than ~11 m plus the filter.
        If(abs(v).lessThanEqual(w.add(11)), () => {
          const dd = float(0).toVar();
          const lenK = float(0).toVar();
          if (k < 2) {
            const P = k === 0 ? 14 : 11;
            // Irregular bays: warp the run so bays and traverses vary in length, as dug.
            const u = along.add((s * 5 + k) * 3.7).toVar();
            If(zk.greaterThan(0), () => {
              u.addAssign(
                tnoise(vec2(u.div(17), k * 7 + s))
                  .sub(0.5)
                  .mul(6)
                  .add(
                    tnoise(vec2(u.div(53), k * 7 + s + 3))
                      .sub(0.5)
                      .mul(8),
                  ),
              );
            });
            const a = zk.mul(k === 0 ? 2.6 : 1.8);
            dd.assign(crenelDist(u, v, float(P), a));
            lenK.assign(
              float(1)
                .sub(zk)
                .mul(k === 0 ? 0.75 : 0.65)
                .add(1),
            );
          } else {
            dd.assign(abs(v.add(zig.mul(0.6))));
            lenK.assign(mix(float(1.15), float(1), zk));
          }
          const hw = lenK.mul(k === 0 ? 1.1 : 0.9).toVar();
          tr.assign(max(tr, bandCov(dd, hw, w)));
          spoil.assign(max(spoil, ringCov(dd, hw, hw.add(lenK.mul(k === 0 ? 3.4 : 2.6)), w)));
        });
      }
    }
    // Communication trenches wander back from the line; not every lane has one.
    const lane = along
      .div(380)
      .add(
        tnoise(vec2(d.div(260), 3))
          .sub(0.5)
          .mul(0.3),
      )
      .toVar();
    const laneId = floor(lane).toVar();
    const ct = fract(lane).sub(0.5).mul(380).toVar(); // signed: trench centre at fract 0.5
    const ck = float(1).sub(smoothstep(1.5, 4, px));
    ct.assign(abs(ct.sub(sin(d.div(12).add(laneId)).mul(2.5).mul(ck))));
    const inComm = step(115, abs(d))
      .mul(step(abs(d), 660))
      .mul(step(0.3, th12(vec2(laneId, sign(d).add(4)))))
      .toVar();
    tr.assign(max(tr, bandCov(ct, float(0.8), w).mul(inComm)));
    spoil.assign(max(spoil, ringCov(ct, 0.8, 2.8, w).mul(inComm)));
    spoil.assign(max(spoil.sub(tr), 0));
    // Heaped spoil is lumpy up close (mean ~0.9 so distance keeps the tone).
    const lumpK = clamp(float(1).sub(px.div(2.5)), 0, 1).toVar();
    If(spoil.greaterThan(0).and(lumpK.greaterThan(0)), () => {
      spoil.mulAssign(mix(float(0.9), tnoise(p.div(3.5).add(8)).mul(0.7).add(0.55), lumpK));
    }).Else(() => {
      spoil.mulAssign(0.9);
    });
    // Barbed-wire belts ahead of each fire trench: individual pickets up close, a faint grey haze band from altitude.
    const nearK = clamp(float(1).sub(px.div(1.5)), 0, 1).toVar();
    const wire = float(0).toVar();
    const wireFar = float(0).toVar();
    for (let s = 0; s < 2; s++) {
      const sg = s === 0 ? 1 : -1;
      const wd = abs(d.sub(sg * 85).add(zig.mul(0.3))).toVar();
      wire.assign(max(wire, float(1).sub(smoothstep(4, 7, wd))));
      wireFar.assign(max(wireFar, bandCov(wd, float(5), w)));
    }
    If(wire.greaterThan(0).and(nearK.greaterThan(0)), () => {
      wire.mulAssign(step(0.45, tnoise(p.div(2.2))));
    });
    // Everything fades out together before the px cutoff (no pop).
    const farFade = float(1)
      .sub(smoothstep(28, 40, px))
      .toVar();
    const chalk = col3(ctx, 'chalk');
    // Spoil: fresh chalk in Artois and the Somme; dun sandbag and mud breastworks in Flanders.
    const spoilCol = mix(chalk.mul(1.12), mix(warBase, chalk, 0.3).mul(1.1), flanders);
    // The cut: shadowed earth, dark but not ink.
    const cutCol = warBase.mul(0.36);
    // No-man's-land between the fire trenches: churned, brown-grey and pocked. Ragged edges and heavy mottling so
    // it reads as ground, not a paved strip.
    If(abs(d).lessThan(140), () => {
      const nml = float(1).sub(smoothstep(50, 105, abs(d).add(tnoise(p.div(90).add(2)).sub(0.5).mul(60))));
      // A tint over the crater shading already in col (keeps the pocking).
      const mk = clamp(float(1).sub(px.div(6)), 0, 1).toVar();
      const fine = float(0).toVar();
      If(mk.greaterThan(0), () => {
        fine.assign(tnoise(p.div(13).add(1)).mul(0.4).mul(mk));
      });
      const nmlMot = tnoise(p.div(38).add(5)).mul(0.6).add(fine).add(float(1).sub(mk).mul(0.2));
      const nmlCol = mix(ctx.col, vec3(dot(ctx.col, vec3(0.3, 0.55, 0.15))), 0.15)
        .mul(nmlMot.mul(0.42).add(0.74))
        .toVar();
      If(lumpK.greaterThan(0), () => {
        nmlCol.mulAssign(tnoise(p.div(5)).sub(0.5).mul(0.3).mul(lumpK).add(1));
      });
      ctx.col.assign(mix(ctx.col, nmlCol, nml.mul(0.8).mul(farFade)));
    });
    ctx.col.assign(mix(ctx.col, spoilCol, spoil.mul(0.75).mul(farFade)));
    ctx.col.assign(mix(ctx.col, cutCol, tr.mul(0.92).mul(farFade)));
    if (ctx.u.rich) ctx.trenchInk.assign(tr.mul(farFade));
    ctx.col.assign(mix(ctx.col, vec3(dot(warBase, vec3(0.33)).mul(0.55)), wireFar.mul(0.18).mul(float(1).sub(nearK)).mul(farFade)));
    ctx.col.assign(mix(ctx.col, warBase.mul(0.45), wire.mul(0.5).mul(nearK)));
    ctx.bump.addAssign(
      tr
        .mul(-1.4)
        .add(spoil.mul(0.3))
        .mul(clamp(float(1).sub(px.div(2)), 0, 1)),
    );
  });
}

/** Mask features: water (R), roads (G), aerodrome grass (B); then beaches. */
function waterAndRoads(ctx: Ctx, m: V4): void {
  const { p, px, flanders } = ctx;
  // Near the camera, road ribbons take over; the mask road fades in with distance.
  const road = smoothstep(0.4, 0.85, m.y)
    .mul(float(1).sub(ctx.tw.mul(0.6)))
    .mul(smoothstep(1.2, 3, px));
  const roadCol = mix(col3(ctx, 'road'), col3(ctx, 'road').mul(0.78), flanders);
  ctx.col.assign(mix(ctx.col, mix(ctx.col, roadCol, 0.5), road.mul(float(1).sub(ctx.churn.mul(0.6)))));
  const aero = smoothstep(0.3, 0.7, m.z);
  const mown = col3(ctx, 'pasture').mul(
    sin(dot(p, vec2(0.34, 0.94)).mul(0.25))
      .mul(0.07)
      .mul(clamp(float(1).sub(px.div(3)), 0, 1))
      .add(1.06),
  );
  ctx.col.assign(mix(ctx.col, mown, aero));
  // R is water *coverage* (see featureMask.ts): blend, don't threshold. Ribbons draw rivers at true width near
  // the camera, so the mask fades in with distance.
  const wat = clamp(m.x, 0, 1)
    .mul(smoothstep(0.9, 3.5, px))
    .toVar();
  ctx.col.assign(mix(ctx.col, ctx.col.mul(0.8), smoothstep(0, 0.3, wat).mul(0.5))); // damp banks and reeds
  ctx.col.assign(mix(ctx.col, col3(ctx, 'water'), wat));
  ctx.water.assign(max(ctx.water, wat));
  // --- beaches
  ctx.col.assign(mix(ctx.col, col3(ctx, 'sand').mul(tnoise(p.div(8)).mul(0.1).add(0.95)), smoothstep(0.3, 0.8, ctx.beach)));
}

/**
 * Colour, relief and wetness of the ground at one place. Emits its code into the calling shader function (call it
 * inside an Fn); the returned nodes are variables of that function.
 */
export function groundPattern(u: GroundUniforms, i: GroundInput): GroundOutput {
  const p = i.p.toVar();
  const px = i.px.toVar();
  const land = i.land.toVar();
  const front = i.front.toVar();
  const lat = float(50.3).sub(p.y.div(111200));
  const flanders = smoothstep(50.52, 50.64, lat).toVar();
  const c = u.colors;
  const mud = c.mud.node;
  const chalk = c.chalk.node;
  const warBase = mix(mix(mud, chalk, 0.32).mul(vec3(1.05, 1.0, 0.92)), mix(mud, chalk, 0.26).mul(vec3(1.12, 1.08, 1.0)), flanders).toVar();
  const ctx: Ctx = {
    u,
    c,
    p,
    px,
    forest: land.x,
    town: land.y,
    crater: land.z,
    beach: land.w,
    vFront: front.x,
    vFresh: front.y,
    flanders,
    warBase,
    micro: u.detail.node.mul(clamp(float(1).sub(px.div(1.2)), 0, 1)).toVar(),
    col: vec3(0).toVar(),
    bump: float(0).toVar(),
    water: float(0).toVar(),
    tw: float(0).toVar(),
    churn: float(0).toVar(),
    churnRaw: float(0).toVar(),
    exposed: float(0).toVar(),
    trough: float(0).toVar(),
    soil: float(0.15).toVar(),
    hedgeNear: float(0).toVar(),
    trenchInk: float(0).toVar(),
    fw: float(0).toVar(),
    melt: float(0.5).toVar(),
  };
  if (u.rich) fieldsRich(ctx);
  else fields(ctx);
  woods(ctx);
  towns(ctx);
  warGround(ctx);
  trenches(ctx, p.y.mul(0.92).add(p.x.mul(0.38)).toVar());
  waterAndRoads(ctx, i.mask);
  if (u.rich) seasonGround(ctx, i.mask, i.normal);
  return { color: ctx.col, bump: ctx.bump, water: ctx.water };
}

/**
 * Ground grain from the mipmapped detail texture (`d1` sampled at p / 2.6, `d2` at p / 21 + 0.31): fades to nothing
 * with distance by itself (mips average to the 0.5 mean), crisp at grazing angles. Applied live, after the pattern.
 */
export function groundGrain(u: GroundUniforms, g: GroundOutput, d1: V4, d2: V4): GroundOutput {
  const gk = float(1)
    .sub(clamp(g.water.mul(1.5), 0, 1))
    .mul(u.detail.node)
    .toVar();
  const dv = d1.x.sub(0.5).mul(0.34).add(d2.y.sub(0.5).mul(0.3));
  return {
    color: g.color.mul(dv.mul(gk).add(1)),
    bump: g.bump.add(d1.x.sub(0.5).mul(0.035).add(d2.y.sub(0.5).mul(0.14)).mul(gk)),
    water: g.water,
  };
}
