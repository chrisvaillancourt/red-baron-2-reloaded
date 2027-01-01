/**
 * Tree shapes and the tree material, shared by every layer that draws trees: woods and field trees
 * (trees.ts), trees standing in hedgerows (hedgerows.ts) and fruit trees in gardens and orchards
 * (towns.ts). Each shape stands on y = 0 and is scaled per instance; the instance colour gives the
 * season's leaf tone. Crowns carry a `crown` attribute of 1 (trunks 0), which the material uses in
 * winter to turn them into a see-through tangle of bare twigs.
 */
import { BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, OctahedronGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Fn, attribute, float, mix, renderGroup, uniform } from 'three/tsl';
import { MeshStandardNodeMaterial, type NodeBuilder } from 'three/webgpu';
import { settle } from './nodes/settled';
import type { Season } from './treeCells';

function paint(g: BufferGeometry, c: Color): BufferGeometry {
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(n), 1));
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  return g;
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
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  return g;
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

/** Four overlapping growth masses, with branches visible through crown gaps. */
export function clusteredBroadleafGeometry(): BufferGeometry {
  const parts = [
    paint(new CylinderGeometry(0.18, 0.28, 3.2, 6).translate(0, 1.6, 0), BARK),
    paint(new CylinderGeometry(0.07, 0.15, 3.2, 5).rotateZ(0.55).translate(-0.7, 3.8, 0), BARK),
    paint(new CylinderGeometry(0.06, 0.14, 3.0, 5).rotateZ(-0.6).translate(0.7, 3.7, 0), BARK),
  ];
  const lobes = [
    // radius xyz, centre xyz, jitter seed; keep the existing overall tree scale.
    [2.3, 2.7, 2.2, 0.0, 6.0, 0.0, 11],
    [2.0, 2.2, 1.9, -1.7, 4.7, 0.4, 23],
    [2.0, 2.4, 1.8, 1.6, 5.1, 0.5, 37],
    [2.1, 2.2, 1.9, 0.2, 4.8, -1.5, 53],
  ];
  for (const [sx, sy, sz, x, y, z, seed] of lobes) {
    parts.push(paintCrown(jitterSphere(new IcosahedronGeometry(1, 1), 0.45, seed).scale(sx, sy, sz).translate(x, y, z)));
  }
  return mergeGeometries(parts.map(ni));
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

export function farTreeGeometry(): BufferGeometry {
  const crown = paintCrown(new OctahedronGeometry(1, 0).scale(3.2, 4.2, 3.2).translate(0, 5, 0));
  return ni(crown);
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

/** The tree material, with its winter look: crowns see-through twigs (alpha-to-coverage, no sorting). */
export interface TreeMaterial {
  material: MeshStandardNodeMaterial;
  setSeason(s: Season): void;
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
 * Settled (nodes/settled.ts): trees don't move, and `bare` must be in renderGroup.
 */
export function treeMaterial(): TreeMaterial {
  const bare = uniform(0).setGroup(renderGroup);
  const material = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  material.name = 'trees';
  material.alphaToCoverage = true;
  settle(material);
  material.opacityNode = Fn((builder: NodeBuilder) =>
    builder.renderer.currentSamples > 0 ? mix(float(1), float(0.38), bare.mul(attribute<'float'>('crown', 'float'))) : float(1),
  )();
  return { material, setSeason: (s) => void (bare.value = s === 'winter' ? 1 : 0) };
}
