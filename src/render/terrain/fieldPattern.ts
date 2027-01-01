/**
 * The terrain shader's field layout (furlongs, their fields, the distance to a field's edge, pasture and hedges), as
 * GLSL. `src/world/fields.ts` repeats it on the processor so that hedgerows stand on the painted lines, and
 * `fieldPattern.dom.test.ts` draws this very source in headless Chrome and compares the two: change them together.
 *
 * It is built so that another graphics card draws the same fields. Everything that decides a furlong or a field
 * (its angle, strip width, kind, pasture and hedge) comes from integer hashes, which every card computes bit for bit,
 * and the strips turn about the furlong's own corner, a kilometer or two away, rather than the world origin, up to
 * 100 km away. What a card may still round differently (the warp noise, Voronoi distances, a division) moves a
 * line by millimeters. Sine and cosine are left out: some cards are off by half a meter at a furlong's far side. The old pattern fed float hashes into further hashes and turned strips about
 * the origin, so one changed bit moved a strip by meters, or gave a field another hedge (D-147).
 *
 * A leaf module with no imports: `tools/dev/fields-vs-shader.mjs` loads it under Node.
 */
export const FIELD_GLSL = /* glsl */ `
uint fmix32(uint h) { h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16; return h; }
uint fhash3(uint a, uint b, uint c) { return fmix32(a * 0x9e3779b1u ^ fmix32(b * 0x85ebca77u ^ fmix32(c + 0x165667b1u))); }
// 24 bits of a hash as a float in [0, 1), exactly.
float fhf(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
// Value noise on the integer lattice.
float fnoise(vec2 p, uint salt) {
  vec2 i = floor(p); vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  uint x = uint(int(i.x)), y = uint(int(i.y));
  float a = fhf(fhash3(x, y, salt)), b = fhf(fhash3(x + 1u, y, salt));
  float c = fhf(fhash3(x, y + 1u, salt)), d = fhf(fhash3(x + 1u, y + 1u, salt));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// Voronoi: x = F1, y = F2 (distances); cell = the nearest site's lattice cell.
vec2 fvoronoi(vec2 x, uint salt, out ivec2 cell) {
  vec2 n = floor(x); vec2 f = x - n;
  ivec2 nc = ivec2(n);
  float F1 = 8.0, F2 = 8.0; cell = nc;
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++) {
    ivec2 c = nc + ivec2(i, j);
    uint h = fhash3(uint(c.x), uint(c.y), salt);
    vec2 r = vec2(float(i), float(j)) + vec2(fhf(h), fhf(fmix32(h))) - f;
    float d = dot(r, r);
    if (d < F1) { F2 = F1; F1 = d; cell = c; } else if (d < F2) { F2 = d; }
  }
  return vec2(sqrt(F1), sqrt(F2));
}
// A direction from a hash: (1 - t², 2t) / (1 + t²) is the cosine and sine of twice the arctangent of t, here up to 45
// degrees, and three bits choose the eighth of the circle. Not cos() and sin(): a card may be off by 1 part in
// 2,000 in those, which is half a meter at the far side of a furlong.
vec2 fturn(uint h) {
  float t = fhf(h) * 0.41421357; float t2 = t * t;
  vec2 d = vec2(1.0 - t2, 2.0 * t) * (1.0 / (1.0 + t2));
  if ((h & 1u) != 0u) d = d.yx;
  if ((h & 2u) != 0u) d.x = -d.x;
  if ((h & 4u) != 0u) d.y = -d.y;
  return d;
}
struct FieldInfo {
  float did;      // the furlong's hash, 0..1
  float fid;      // the field's hash, 0..1
  float edge;     // distance to the field's edge (or the furlong's, if nearer), m
  vec2 q;         // the point in the furlong's own frame (x across its strips), m
  bool irregular; // small irregular fields (Flanders) rather than long strips
  bool pasture;
  bool hedge;     // whether the field's edges carry a hedge
};
FieldInfo fieldLayout(vec2 p, float flanders) {
  FieldInfo o;
  // --- furlongs (districts): one orientation and strip width each
  vec2 p26 = p * (1.0 / 2600.0);
  vec2 dwarp = (vec2(fnoise(p26, 1u), fnoise(p26, 2u)) - 0.5) * 0.7;
  ivec2 dc;
  vec2 dv = fvoronoi(p * (1.0 / 1100.0) + dwarp, 3u, dc);
  uint cx = uint(dc.x), cy = uint(dc.y);
  uint dh = fhash3(cx, cy, 4u);
  o.did = fhf(dh);
  float dEdge = (dv.y - dv.x) * 1100.0 * 0.5;
  vec2 cs = fturn(dh);
  // Turn about the furlong's own corner, so that a card's rounding stays small.
  vec2 ps = p - vec2(dc) * 1100.0;
  o.q = vec2(cs.x * ps.x - cs.y * ps.y, cs.y * ps.x + cs.x * ps.y);
  o.irregular = fhf(fhash3(cx, cy, 7u)) < flanders * 0.85 + 0.04;
  uint fa, fb;
  if (o.irregular) {
    // Flanders: small irregular hedged fields and meadows.
    vec2 p90 = p * (1.0 / 90.0);
    vec2 fw2 = (vec2(fnoise(p90, 5u), fnoise(p90, 6u)) - 0.5) * 0.35;
    ivec2 fc;
    vec2 fv = fvoronoi(p * (1.0 / 140.0) + fw2, 8u, fc);
    o.edge = (fv.y - fv.x) * 140.0 * 0.5;
    fa = uint(fc.x); fb = uint(fc.y);
  } else {
    // Artois / Picardy openfield: long parallel strips.
    float colW = mix(40.0, 125.0, fhf(fhash3(cx, cy, 9u)));
    float col = floor(o.q.x / colW);
    fa = uint(int(col));
    float colH = fhf(fhash3(dh, fa, 10u));
    float len = mix(170.0, 480.0, colH);
    float yy = o.q.y + colH * len;
    float row = floor(yy / len);
    fb = uint(int(row));
    float fx = fract(o.q.x / colW), fy = fract(yy / len);
    o.edge = min(min(fx, 1.0 - fx) * colW, min(fy, 1.0 - fy) * len);
  }
  o.edge = min(o.edge, dEdge);
  uint fh = fhash3(dh, fa, fb + (o.irregular ? 0x51ed27u : 0u));
  o.fid = fhf(fh);
  o.pasture = fhf(fhash3(fh, 17u, 0u)) < 0.18 + 0.45 * flanders;
  o.hedge = fhf(fhash3(fh, 13u, 0u)) <= 0.08 + 0.55 * flanders;
  return o;
}
`;
