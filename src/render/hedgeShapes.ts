/**
 * Shapes for hedges, shared by the town gardens (towns.ts) and the hedgerows (hedgerows.ts). Each is a
 * unit shape standing on y = 0, scaled per instance: a hedge stretch is 1 m thick, 1 m high and 1 m long
 * (local z), so its matrix sets thickness, height and length. Vertex colours run from a dark foot to a
 * lighter top (cheap self-shadowing); the instance colour gives the tone. Trees come from treeShapes.ts.
 */
import { BufferGeometry, Float32BufferAttribute } from 'three';

/** The stretch's cross-section, foot to foot over a soft, rounded top: (x, y) in the unit box. */
const PROFILE: [number, number][] = [
  [-0.5, 0],
  [-0.5, 0.4],
  [-0.42, 0.72],
  [-0.24, 0.94],
  [0.02, 1],
  [0.26, 0.93],
  [0.43, 0.7],
  [0.5, 0.38],
  [0.5, 0],
];
/** Rings along the stretch (z, and how full each is); the end ones are drawn in, so that overlapping stretches blend into one hedge. */
const RINGS: { z: number; k: number }[] = [
  { z: -0.47, k: 0.55 },
  { z: -0.33, k: 0.95 },
  { z: -0.1, k: 1.04 },
  { z: 0.13, k: 0.9 },
  { z: 0.34, k: 1.02 },
  { z: 0.47, k: 0.55 },
];

/** A fixed pseudo-random number from −1 to 1 for two small integers. */
function jitter(a: number, b: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

/** Vertex colours from `lo` at the foot to `hi` at the top. */
function shadeByHeight(g: BufferGeometry, lo: number, hi: number): BufferGeometry {
  const p = g.getAttribute('position');
  const a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = Math.min(1, Math.max(0, p.getY(i)));
    // Darkest in the shade at the foot, lightening quickly up the sides: a hedge's base is in shadow.
    const k = lo + (hi - lo) * Math.pow(t, 0.7);
    a[i * 3] = k;
    a[i * 3 + 1] = k;
    a[i * 3 + 2] = k * 0.96;
  }
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  return g;
}

/**
 * A stretch of hedge, 1 × 1 × 1 m: one continuous body of bushes, with clumps bulging out of its sides and top and
 * hollows between them, darker, drawn in at its ends so that stretches laid overlapping along a field edge read as
 * one hedge. 96 triangles, indexed.
 */
export function hedgeGeometry(): BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  /** How far each vertex bulges out, −1..1: its shade follows it. */
  const bulge: number[] = [];
  const P = PROFILE.length;
  RINGS.forEach((r, ri) => {
    PROFILE.forEach(([x, y], pi) => {
      // The foot stays on the ground and nearly straight; the clumps grow from there up.
      const up = Math.min(1, y * 1.6);
      const j = jitter(ri + 1, pi + 1);
      const out = 1 + 0.26 * up * j;
      const along = ri === 0 || ri === RINGS.length - 1 ? 0 : 0.055 * up * jitter(pi + 7, ri + 3);
      pos.push(x * r.k * out, y * (r.k * 0.35 + 0.65) * (1 + 0.15 * up * j), r.z + along);
      bulge.push(up * j);
    });
  });
  for (let ri = 0; ri < RINGS.length - 1; ri++)
    for (let pi = 0; pi < P - 1; pi++) {
      const a = ri * P + pi,
        b = a + 1,
        c = a + P,
        d = c + 1;
      // The diagonal alternates, so that the clumps don't line up into ridges.
      if ((ri + pi) % 2) idx.push(a, c, b, b, c, d);
      else idx.push(a, c, d, a, d, b);
    }
  // Rounded ends: a fan from a point pushed out along the stretch.
  for (const [ri, z, flip] of [
    [0, -0.5, true],
    [RINGS.length - 1, 0.5, false],
  ] as const) {
    const centre = pos.length / 3;
    pos.push(0, 0, z); // on the ground, or the end shows a notch between its two feet
    bulge.push(0);
    for (let pi = 0; pi < P - 1; pi++) {
      const a = ri * P + pi,
        b = a + 1;
      if (flip) idx.push(centre, a, b);
      else idx.push(centre, b, a);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  shadeByHeight(g, 0.4, 1.12);
  const col = g.getAttribute('color');
  for (let i = 0; i < col.count; i++) {
    const k = 1 + 0.2 * bulge[i];
    col.setXYZ(i, col.getX(i) * k, col.getY(i) * k, col.getZ(i) * k);
  }
  return g;
}

/** The same stretch from far away: a rounded mound of the same section, 14 triangles. */
export function farHedgeGeometry(): BufferGeometry {
  const prof: [number, number][] = [
    [-0.5, 0],
    [-0.45, 0.65],
    [0, 1],
    [0.45, 0.65],
    [0.5, 0],
  ];
  const pos: number[] = [];
  const idx: number[] = [];
  for (const z of [-0.5, 0.5]) for (const [x, y] of prof) pos.push(x, y, z);
  for (let pi = 0; pi < prof.length - 1; pi++) idx.push(pi, pi + 5, pi + 1, pi + 1, pi + 5, pi + 6);
  // Ends.
  for (const [o, flip] of [
    [0, true],
    [5, false],
  ] as const)
    for (let pi = 1; pi < prof.length - 1; pi++) {
      if (flip) idx.push(o, o + pi, o + pi + 1);
      else idx.push(o, o + pi + 1, o + pi);
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return shadeByHeight(g, 0.5, 1.05);
}

/**
 * What a near stretch casts in the sun's shadow maps in its place: the far mound, drawn in a little so that it stays
 * inside the bushes (no sunlit surface lies in its own shadow). 14 triangles for 96.
 */
export function hedgeShadowGeometry(): BufferGeometry {
  return farHedgeGeometry().scale(0.8, 0.85, 0.94);
}
