/**
 * Shapes for hedges and small fruit trees, shared by the town gardens (towns.ts) and the hedgerows
 * (hedgerows.ts). Each is a unit shape standing on y = 0, scaled per instance: a hedge stretch is
 * 1 m thick, 1 m high and 1 m long (local z), so its matrix sets thickness, height and length. Vertex
 * colours darken toward the bottom and inside (cheap self-shadowing); the instance colour gives the tone.
 */
import { BoxGeometry, BufferGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function ni(g: BufferGeometry): BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  if (out.getAttribute('uv')) out.deleteAttribute('uv');
  return out;
}

/** Vertex colours from `lo` at the bottom to `hi` at the top of the geometry's own height range. */
function shadeByHeight(g: BufferGeometry, lo: number, hi: number, tint: [number, number, number] = [1, 1, 1]): BufferGeometry {
  const p = g.getAttribute('position');
  let y0 = Infinity,
    y1 = -Infinity;
  for (let i = 0; i < p.count; i++) {
    y0 = Math.min(y0, p.getY(i));
    y1 = Math.max(y1, p.getY(i));
  }
  const a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const k = lo + (hi - lo) * ((p.getY(i) - y0) / Math.max(1e-3, y1 - y0));
    a[i * 3] = k * tint[0];
    a[i * 3 + 1] = k * tint[1];
    a[i * 3 + 2] = k * tint[2];
  }
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  return g;
}

/** Displace shared vertices outward by a repeatable amount, so lumps don't crack. */
function lumpy(g: BufferGeometry, amount: number, seed: number): BufferGeometry {
  const p = g.getAttribute('position');
  let s = seed;
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const map = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let f = map.get(k);
    if (f === undefined) map.set(k, (f = 1 + (r() - 0.5) * amount));
    p.setXYZ(i, p.getX(i) * f, p.getY(i) * f, p.getZ(i) * f);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * A bushy stretch of hedge, 1 × 1 × 1 m: overlapping lumps along its length, so a row of them reads as a
 * living hedge rather than a wall. About 200 triangles.
 */
export function hedgeGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const lumps = [
    [-0.32, 0.5, 0.0, 0.62, 0.6, 0.42, 3],
    [0.02, 0.56, 0.06, 0.6, 0.66, 0.44, 7],
    [0.34, 0.48, -0.04, 0.6, 0.58, 0.42, 11],
  ];
  for (const [z, y, x, sx, sy, sz, seed] of lumps) {
    const g = lumpy(new IcosahedronGeometry(1, 1).toNonIndexed(), 0.35, seed);
    g.scale(sx * 0.85, sy * 0.85, sz * 1.15).translate(x, y, z);
    parts.push(shadeByHeight(ni(g), 0.55, 1.05));
  }
  const g = mergeGeometries(parts);
  // Sit on the ground and keep to its unit box.
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  g.translate(0, -bb.min.y, 0);
  g.scale(1 / (bb.max.x - bb.min.x), 1 / (bb.max.y - bb.min.y), 1 / (bb.max.z - bb.min.z));
  return g;
}

/** The same stretch from far away: a rounded box, 20 triangles. */
export function farHedgeGeometry(): BufferGeometry {
  const g = ni(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
  // Narrow the top a little, so the silhouette is a mound, not a wall.
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0.9) p.setX(i, p.getX(i) * 0.6);
  g.computeVertexNormals();
  return shadeByHeight(g, 0.6, 1.0);
}

/** A small fruit tree, about 4.5 m tall at scale 1: a short trunk and a round crown. */
export function fruitTreeGeometry(): BufferGeometry {
  const trunk = shadeByHeight(ni(new CylinderGeometry(0.12, 0.18, 1.8, 5).translate(0, 0.9, 0)), 0.5, 0.6, [0.9, 0.75, 0.6]);
  const crown = shadeByHeight(
    ni(lumpy(new IcosahedronGeometry(1, 1).toNonIndexed(), 0.3, 17).scale(2.1, 1.7, 2.1).translate(0, 3.1, 0)),
    0.55,
    1.05,
  );
  return mergeGeometries([trunk, crown]);
}
