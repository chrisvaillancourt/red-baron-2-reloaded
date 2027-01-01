/**
 * Tree shapes and the tree material, shared by every layer that draws trees: woods and field trees
 * (trees.ts), trees standing in hedgerows (hedgerows.ts) and fruit trees in gardens and orchards
 * (towns.ts). Each shape stands on y = 0 and is scaled per instance; the instance colour gives the
 * season's leaf tone. Crowns carry a `crown` attribute of 1 (trunks 0), which the material uses in
 * winter to turn them into a see-through tangle of bare twigs.
 */
import { BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, OctahedronGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Fn, attribute, cameraViewMatrix, dot, float, floor, fract, mix, positionWorld, renderGroup, uniform, vec2, vec4 } from 'three/tsl';
import { MeshStandardNodeMaterial, type Node, type NodeBuilder, type UniformNode } from 'three/webgpu';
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

/**
 * Four overlapping growth masses, with branches visible through crown gaps. `shadow`: the shape it casts in the
 * shadow maps instead, 96 triangles for 384 (twenty-sided lobes, a four-sided trunk, no branches), each lobe a
 * little smaller, so that it stays inside the drawn crown and no sunlit surface lies in its own shadow.
 */
export function clusteredBroadleafGeometry(shadow = false): BufferGeometry {
  const parts = shadow
    ? [paint(new CylinderGeometry(0.16, 0.26, 3.6, 4).translate(0, 1.8, 0), BARK)]
    : [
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
    const k = shadow ? SHADOW_SHRINK : 1;
    const g = shadow ? new IcosahedronGeometry(1, 0) : jitterSphere(new IcosahedronGeometry(1, 1), 0.45, seed);
    parts.push(paintCrown(g.scale(sx * k, sy * k, sz * k).translate(x, y, z)));
  }
  return mergeGeometries(parts.map(ni));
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
 * Settled (nodes/settled.ts): trees don't move, and `bare` must be in renderGroup. In winter bare crowns cast a
 * thin, dappled shadow (`bareShadowMask`).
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
