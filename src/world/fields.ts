/**
 * The terrain shader's field layout, on the processor: for a point, its furlong (district), its field,
 * the distance to the field's edge, whether it is pasture and whether its edges carry a hedge. It is a
 * line-for-line port of the furlong block in `FRAG_COLOR` (`src/render/terrain/terrainMaterial.ts`),
 * with the same hash functions in 32-bit arithmetic (`Math.fround` after every operation, and fused
 * multiply-adds where the graphics card fuses them), so that hedgerows placed from it stand on the
 * painted lines. Change the two together; `tools/dev/fields-vs-shader.mjs` draws the shader's values
 * and compares.
 *
 * Measured on the dev Mac (ANGLE on Metal), 2027-01-01: in Flanders' irregular fields every value
 * matches, and the distance to the edge to within 1 cm. On the open strips of Artois and the Somme the
 * furlongs match and the edges mostly do (all within 1 cm in two of three regions, 94% near edges in the
 * third), but some strips' own hashes differ in their last bits, so a strip's hedge and pasture flags
 * disagree with the painted ones at 3–17% of points. Which operations the card fuses there wasn't found.
 *
 * Pure and Node-safe.
 */

const F = Math.fround;
const C1031 = F(0.1031);
const C1030 = F(0.103);
const C0973 = F(0.0973);
const C3333 = F(33.33);

const fract = (x: number) => F(x - Math.floor(x));
const add = (a: number, b: number) => F(a + b);
const mul = (a: number, b: number) => F(a * b);
const sub = (a: number, b: number) => F(a - b);
/** A fused multiply-add, a · b + c rounded once, as the graphics card computes dot products. */
const fma = (a: number, b: number, c: number) => F(a * b + c);
/** GLSL `dot(p3, p3.yzx + 33.33)` as the graphics card works it out: the first product, then two fused steps. */
const dot3 = (a: number, b: number, c: number) => fma(c, add(a, C3333), fma(b, add(c, C3333), mul(a, add(b, C3333))));

/** GLSL `th12`. */
export function th12(px: number, py: number): number {
  const a = fract(mul(px, C1031)),
    b = fract(mul(py, C1031)),
    c = fract(mul(px, C1031));
  // p3 += dot(p3, p3.yzx + 33.33)
  const d = dot3(a, b, c);
  const x = add(a, d),
    y = add(b, d),
    z = add(c, d);
  return fract(mul(add(x, y), z));
}

/** GLSL `th22`, into `out`. */
function th22(px: number, py: number, out: [number, number]): void {
  const a = fract(mul(px, C1031)),
    b = fract(mul(py, C1030)),
    c = fract(mul(px, C0973));
  const d = dot3(a, b, c);
  const x = add(a, d),
    y = add(b, d),
    z = add(c, d);
  // fract((p3.xx + p3.yz) * p3.zy)
  out[0] = fract(mul(add(x, y), z));
  out[1] = fract(mul(add(x, z), y));
}

const mix = (a: number, b: number, t: number) => add(mul(a, sub(1, t)), mul(b, t));

/** GLSL `tnoise`. */
export function tnoise(px: number, py: number): number {
  const ix = Math.floor(px),
    iy = Math.floor(py);
  const fx = sub(px, ix),
    fy = sub(py, iy);
  const ux = mul(mul(fx, fx), sub(3, mul(2, fx))),
    uy = mul(mul(fy, fy), sub(3, mul(2, fy)));
  return mix(mix(th12(ix, iy), th12(ix + 1, iy), ux), mix(th12(ix, iy + 1), th12(ix + 1, iy + 1), ux), uy);
}

/** GLSL `tvoronoi`: F1, F2, the two hashes of the nearest site, and that site's cell. */
interface Voronoi {
  f1: number;
  f2: number;
  h1: number;
  h2: number;
  cx: number;
  cy: number;
}

const o2: [number, number] = [0, 0];
function tvoronoi(x: number, y: number, out: Voronoi): Voronoi {
  const nx = Math.floor(x),
    ny = Math.floor(y);
  const fx = sub(x, nx),
    fy = sub(y, ny);
  let F1 = 8,
    F2 = 8,
    idx = nx,
    idy = ny;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      th22(nx + i, ny + j, o2);
      const rx = sub(add(i, o2[0]), fx),
        ry = sub(add(j, o2[1]), fy);
      const d = fma(ry, ry, mul(rx, rx));
      if (d < F1) {
        F2 = F1;
        F1 = d;
        idx = nx + i;
        idy = ny + j;
      } else if (d < F2) F2 = d;
    }
  out.f1 = F(Math.sqrt(F1));
  out.f2 = F(Math.sqrt(F2));
  out.h1 = th12(idx, idy);
  out.h2 = th12(add(idx, F(71.3)), add(idy, F(71.3)));
  out.cx = idx;
  out.cy = idy;
  return out;
}

export interface FieldSample {
  /** The furlong's hash (the shader's `did`), 0..1, and its Voronoi cell. */
  district: number;
  dcx: number;
  dcy: number;
  /** The field's hash (`fid`), 0..1. */
  field: number;
  /** Which field, as two integers unique within the furlong: a Voronoi cell, or a strip's column and row. */
  fa: number;
  fb: number;
  /** Small irregular fields (Flanders) rather than long strips. */
  irregular: boolean;
  /** Distance to the field's edge (or the furlong's, if nearer), m, as the shader estimates it. */
  edge: number;
  pasture: boolean;
  /** Whether the field's edges carry a hedge. */
  hedge: boolean;
  /** 0 in Artois and Picardy to 1 in Flanders. */
  flanders: number;
}

export function newFieldSample(): FieldSample {
  return { district: 0, dcx: 0, dcy: 0, field: 0, fa: 0, fb: 0, irregular: false, edge: 0, pasture: false, hedge: false, flanders: 0 };
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

const dv: Voronoi = { f1: 0, f2: 0, h1: 0, h2: 0, cx: 0, cy: 0 };
const fv: Voronoi = { f1: 0, f2: 0, h1: 0, h2: 0, cx: 0, cy: 0 };

/** The field at world point (x, z), as the terrain shader paints it. */
export function fieldAt(wx: number, wz: number, out: FieldSample = newFieldSample()): FieldSample {
  const px = F(wx),
    py = F(wz);
  const lat = sub(50.3, F(py / F(111200)));
  const flanders = smoothstep(50.52, 50.64, lat);
  // --- furlongs (districts): one orientation and strip width each
  const p26x = F(px / 2600),
    p26y = F(py / 2600);
  const dwx = mul(sub(tnoise(p26x, p26y), 0.5), F(0.7)),
    dwy = mul(sub(tnoise(add(p26x, 9), add(p26y, 9)), 0.5), F(0.7));
  tvoronoi(add(F(px / 1100), dwx), add(F(py / 1100), dwy), dv);
  const did = dv.h1;
  const dEdge = mul(mul(sub(dv.f2, dv.f1), 1100), 0.5);
  const ang = mul(did, F(6.2832));
  const cs = F(Math.cos(ang)),
    sn = F(Math.sin(ang));
  const qx = sub(mul(cs, px), mul(sn, py)),
    qy = add(mul(sn, px), mul(cs, py));
  let fid: number, edge: number, fa: number, fb: number;
  const irregular = th12(did, 7) < F(F(flanders * F(0.85)) + F(0.04));
  if (irregular) {
    const p90x = F(px / 90),
      p90y = F(py / 90);
    const fwx = mul(sub(tnoise(p90x, p90y), 0.5), F(0.35)),
      fwy = mul(sub(tnoise(add(p90x, 5), add(p90y, 5)), 0.5), F(0.35));
    tvoronoi(add(F(px / 140), fwx), add(F(py / 140), fwy), fv);
    fid = fv.h1;
    edge = mul(mul(sub(fv.f2, fv.f1), 140), 0.5);
    fa = fv.cx;
    fb = fv.cy;
  } else {
    const colW = mix(40, 125, dv.h2);
    const col = Math.floor(F(qx / colW));
    const colH = th12(col, mul(did, 113));
    const len = mix(170, 480, colH);
    const yy = add(qy, mul(colH, len));
    const row = Math.floor(F(yy / len));
    // The card fuses the first product and the sum.
    fid = th12(fma(col, F(1.7), mul(did, 31)), add(mul(row, F(2.3)), 0.5));
    const fx = fract(F(qx / colW)),
      fy = fract(F(yy / len));
    edge = Math.min(mul(Math.min(fx, sub(1, fx)), colW), mul(Math.min(fy, sub(1, fy)), len));
    fa = col;
    fb = row;
  }
  edge = Math.min(edge, dEdge);
  const pastureChance = add(F(0.18), mul(F(0.45), F(flanders)));
  out.district = did;
  out.dcx = dv.cx;
  out.dcy = dv.cy;
  out.field = fid;
  out.fa = fa;
  out.fb = fb;
  out.irregular = irregular;
  out.edge = edge;
  out.pasture = th12(mul(fid, 17), did) < pastureChance;
  // step(th12(vec2(fid, did) * 13.0), 0.08 + 0.55 * flanders)
  out.hedge = add(F(0.08), mul(F(0.55), F(flanders))) >= th12(mul(fid, 13), mul(did, 13));
  out.flanders = flanders;
  return out;
}

/** Whether two samples lie in the same field. */
export function sameField(a: FieldSample, b: FieldSample): boolean {
  return a.dcx === b.dcx && a.dcy === b.dcy && a.fa === b.fa && a.fb === b.fb && a.irregular === b.irregular;
}

/** Width of the painted hedge band inside a hedged field, m (`hedgeW` in the shader). */
export const HEDGE_BAND = 2.8;
