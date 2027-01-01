/**
 * The terrain shader's field layout, on the processor: for a point, its furlong (district), its field,
 * the distance to the field's edge, whether it is pasture and whether its edges carry a hedge. It is a
 * line-for-line port of `FIELD_GLSL` (`src/render/terrain/fieldPattern.ts`) in 32-bit arithmetic, so
 * that hedgerows placed from it stand on the painted lines. Change the two together:
 * `src/render/terrain/fieldPattern.dom.test.ts` draws the shader's values in headless Chrome and fails
 * when they drift apart, and `tools/dev/fields-vs-shader.mjs` does the same on the real graphics card.
 *
 * Everything that decides a furlong or a field comes from integer hashes (`Math.imul` here, `uint` in
 * the shader), so those agree bit for bit on any card; the strips turn about the furlong's own corner,
 * so what a card may round differently (noise, distances, division) moves a line by
 * millimeters, not meters.
 *
 * Pure and Node-safe.
 */

const F = Math.fround;

const fract = (x: number) => F(x - Math.floor(x));
const add = (a: number, b: number) => F(a + b);
const mul = (a: number, b: number) => F(a * b);
const sub = (a: number, b: number) => F(a - b);
const mix = (a: number, b: number, t: number) => add(mul(a, sub(1, t)), mul(b, t));

/** GLSL `fmix32`: a 32-bit integer mix (lowbias32). Returns an unsigned 32-bit integer. */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** GLSL `fhash3` of three 32-bit integers (signed or not: only the bits count). */
export function fhash3(a: number, b: number, c: number): number {
  return fmix32(Math.imul(a, 0x9e3779b1) ^ fmix32(Math.imul(b, 0x85ebca77) ^ fmix32((c + 0x165667b1) | 0)));
}

/** GLSL `fhf`: 24 bits of a hash as a float in [0, 1), exactly. */
export const fhf = (h: number) => (h >>> 8) / 16777216;

/** GLSL `fnoise`: value noise on the integer lattice. */
function fnoise(px: number, py: number, salt: number): number {
  const ix = Math.floor(px),
    iy = Math.floor(py);
  const fx = sub(px, ix),
    fy = sub(py, iy);
  const ux = mul(mul(fx, fx), sub(3, mul(2, fx))),
    uy = mul(mul(fy, fy), sub(3, mul(2, fy)));
  const a = fhf(fhash3(ix, iy, salt)),
    b = fhf(fhash3(ix + 1, iy, salt)),
    c = fhf(fhash3(ix, iy + 1, salt)),
    d = fhf(fhash3(ix + 1, iy + 1, salt));
  return mix(mix(a, b, ux), mix(c, d, ux), uy);
}

/**
 * GLSL `fturn`: a direction from a hash, as cosine and sine, without calling either, because graphics cards may be
 * off by 1 part in 2,000 in those.
 */
function fturn(h: number): [number, number] {
  const t = mul(fhf(h), F(0.41421357)),
    t2 = mul(t, t);
  const k = F(1 / add(1, t2));
  let x = mul(sub(1, t2), k),
    y = mul(mul(2, t), k);
  if (h & 1) [x, y] = [y, x];
  return [h & 2 ? -x : x, h & 4 ? -y : y];
}

interface Voronoi {
  f1: number;
  f2: number;
  cx: number;
  cy: number;
}

/** GLSL `fvoronoi`: F1, F2 and the nearest site's lattice cell. */
function fvoronoi(x: number, y: number, salt: number, out: Voronoi): Voronoi {
  const nx = Math.floor(x),
    ny = Math.floor(y);
  const fx = sub(x, nx),
    fy = sub(y, ny);
  let F1 = 8,
    F2 = 8,
    cx = nx,
    cy = ny;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const h = fhash3(nx + i, ny + j, salt);
      const rx = sub(add(i, fhf(h)), fx),
        ry = sub(add(j, fhf(fmix32(h))), fy);
      const d = add(mul(rx, rx), mul(ry, ry));
      if (d < F1) {
        F2 = F1;
        F1 = d;
        cx = nx + i;
        cy = ny + j;
      } else if (d < F2) F2 = d;
    }
  out.f1 = F(Math.sqrt(F1));
  out.f2 = F(Math.sqrt(F2));
  out.cx = cx;
  out.cy = cy;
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

const dv: Voronoi = { f1: 0, f2: 0, cx: 0, cy: 0 };
const fv: Voronoi = { f1: 0, f2: 0, cx: 0, cy: 0 };
const K2600 = F(1 / 2600),
  K1100 = F(1 / 1100),
  K90 = F(1 / 90),
  K140 = F(1 / 140);

/** The field at world point (x, z), as the terrain shader paints it. */
export function fieldAt(wx: number, wz: number, out: FieldSample = newFieldSample()): FieldSample {
  const px = F(wx),
    py = F(wz);
  const lat = sub(50.3, F(py / F(111200)));
  const flanders = smoothstep(50.52, 50.64, lat);
  // --- furlongs (districts): one orientation and strip width each
  const p26x = mul(px, K2600),
    p26y = mul(py, K2600);
  const dwx = mul(sub(fnoise(p26x, p26y, 1), 0.5), F(0.7)),
    dwy = mul(sub(fnoise(p26x, p26y, 2), 0.5), F(0.7));
  fvoronoi(add(mul(px, K1100), dwx), add(mul(py, K1100), dwy), 3, dv);
  const cx = dv.cx,
    cy = dv.cy;
  const dh = fhash3(cx, cy, 4);
  const did = fhf(dh);
  const dEdge = mul(mul(sub(dv.f2, dv.f1), 1100), 0.5);
  const [cs, sn] = fturn(dh);
  // About the furlong's own corner.
  const sx = sub(px, cx * 1100),
    sy = sub(py, cy * 1100);
  const qx = sub(mul(cs, sx), mul(sn, sy)),
    qy = add(mul(sn, sx), mul(cs, sy));
  const irregular = fhf(fhash3(cx, cy, 7)) < add(mul(F(flanders), F(0.85)), F(0.04));
  let edge: number, fa: number, fb: number;
  if (irregular) {
    const p90x = mul(px, K90),
      p90y = mul(py, K90);
    const fwx = mul(sub(fnoise(p90x, p90y, 5), 0.5), F(0.35)),
      fwy = mul(sub(fnoise(p90x, p90y, 6), 0.5), F(0.35));
    fvoronoi(add(mul(px, K140), fwx), add(mul(py, K140), fwy), 8, fv);
    edge = mul(mul(sub(fv.f2, fv.f1), 140), 0.5);
    fa = fv.cx;
    fb = fv.cy;
  } else {
    const colW = mix(40, 125, fhf(fhash3(cx, cy, 9)));
    const col = Math.floor(F(qx / colW));
    const colH = fhf(fhash3(dh, col, 10));
    const len = mix(170, 480, colH);
    const yy = add(qy, mul(colH, len));
    const row = Math.floor(F(yy / len));
    const fx = fract(F(qx / colW)),
      fy = fract(F(yy / len));
    edge = Math.min(mul(Math.min(fx, sub(1, fx)), colW), mul(Math.min(fy, sub(1, fy)), len));
    fa = col;
    fb = row;
  }
  edge = Math.min(edge, dEdge);
  const fh = fhash3(dh, fa, (fb + (irregular ? 0x51ed27 : 0)) | 0);
  out.district = did;
  out.dcx = cx;
  out.dcy = cy;
  out.field = fhf(fh);
  out.fa = fa;
  out.fb = fb;
  out.irregular = irregular;
  out.edge = edge;
  out.pasture = fhf(fhash3(fh, 17, 0)) < add(F(0.18), mul(F(0.45), F(flanders)));
  out.hedge = fhf(fhash3(fh, 13, 0)) <= add(F(0.08), mul(F(0.55), F(flanders)));
  out.flanders = flanders;
  return out;
}

/** Whether two samples lie in the same field. */
export function sameField(a: FieldSample, b: FieldSample): boolean {
  return a.dcx === b.dcx && a.dcy === b.dcy && a.fa === b.fa && a.fb === b.fb && a.irregular === b.irregular;
}

/** Width of the painted hedge band inside a hedged field, m (`hedgeW` in the shader). */
export const HEDGE_BAND = 2.8;
