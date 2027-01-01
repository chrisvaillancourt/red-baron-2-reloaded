import { describe, expect, it } from 'vitest';
import { Color, InstancedMesh, Vector3, type BufferGeometry, type Material } from 'three';
import { HedgeLayer } from './hedgerows';
import { QUALITY } from './quality';
import { TownLayer } from './towns';
import { TreeLayer } from './trees';
import { measureCrown, widthOf } from './testing/treeGeometry';
import {
  broadleafGeometry,
  farPoplarGeometry,
  farTreeGeometry,
  leafyShadowGeometry,
  leafyTreeGeometry,
  orchardTreeGeometry,
  pollardGeometry,
  poplarGeometry,
  LEAFY_STYLE,
  TRIANGLE_BUDGET,
  TREE_VARIETY,
  LEAF_COVER,
  LEAF_HOLE,
  LEAVES_ACROSS,
  treeMaterial,
} from './treeShapes';

const isTreeMaterial = (m: Material) => m.name === 'trees';

describe('tree shapes', () => {
  it('give every crown the attribute the winter look needs, and trunks none', () => {
    for (const g of [orchardTreeGeometry(), pollardGeometry()]) {
      const crown = g.getAttribute('crown');
      expect(crown.count).toBe(g.getAttribute('position').count);
      const values = new Set(Array.from(crown.array as Float32Array));
      expect([...values].sort()).toEqual([0, 1]);
    }
  });

  it('are drawn in the tree material by every layer with trees: woods, hedgerows and gardens', () => {
    const date = '1917-12-20';
    for (const layer of [new TreeLayer(date, QUALITY.high), new HedgeLayer(date, QUALITY.high), new TownLayer(date, QUALITY.high)])
      expect(layer.litMaterials().some(isTreeMaterial), layer.constructor.name).toBe(true);
    // The hedgerows' tree batches, warmed up before any cell comes, use it.
    const hedges = new HedgeLayer(date, QUALITY.high);
    const treeMeshes: InstancedMesh[] = [];
    hedges.group.traverse((o) => {
      if (o instanceof InstancedMesh && isTreeMaterial(o.material as Material)) treeMeshes.push(o);
    });
    expect(treeMeshes.length).toBeGreaterThanOrEqual(2);
    for (const m of treeMeshes) expect(m.geometry.getAttribute('crown')).toBeDefined();
  });
});

const KINDS = ['broadleaf', 'poplar', 'pollard', 'orchard'] as const;
const STYLES = ['cards', 'clumps'] as const;
/**
 * The simpler shapes of Low and Medium, which the far tree and the shadow stand-ins were made for. The world
 * gives a tree only its place, turn and scale (treeCells.ts, hedgeCells.ts, townTiles.ts), and the sim collides
 * with none, so these are the size a leafy crown must fill.
 */
const SIMPLE = {
  broadleaf: () => broadleafGeometry(true),
  poplar: () => poplarGeometry(true),
  pollard: () => pollardGeometry(),
  orchard: () => orchardTreeGeometry(),
};

describe('leafy tree shapes', () => {
  it.each(KINDS)('%s: the crown fills the size of the simpler tree it replaces', (kind) => {
    const want = measureCrown(SIMPLE[kind]());
    // The drawn style; the rejected solid clumps (D-151) are kept only to picture beside it.
    for (const style of [LEAFY_STYLE]) {
      const got = measureCrown(leafyTreeGeometry(kind, style));
      const top = got.box.max.y / want.box.max.y;
      const width = widthOf(got.box) / widthOf(want.box);
      expect(top, `${style} top`).toBeGreaterThan(0.92);
      expect(top, `${style} top`).toBeLessThan(1.15);
      expect(width, `${style} width`).toBeGreaterThan(0.85);
      expect(width, `${style} width`).toBeLessThan(1.3);
      // It starts no higher above the ground than the crown it replaces, give or take a metre.
      expect(got.box.min.y, `${style} bottom`).toBeLessThan(want.box.min.y + 1.2);
    }
  });

  it.each(KINDS)('%s: no shape exceeds its triangle budget', (kind) => {
    for (const style of STYLES)
      expect(leafyTreeGeometry(kind, style).getAttribute('position').count / 3).toBeLessThanOrEqual(TRIANGLE_BUDGET[kind].near);
    expect(leafyShadowGeometry(kind).getAttribute('position').count / 3).toBeLessThanOrEqual(TRIANGLE_BUDGET[kind].shadow);
  });

  it('the far tree agrees with the near broadleaf at the switch in height and width (brightness: treeShapes.dom.test.ts)', () => {
    const far = measureCrown(farTreeGeometry());
    for (const style of STYLES) {
      const near = measureCrown(leafyTreeGeometry('broadleaf', style));
      expect(far.box.max.y / near.box.max.y, style).toBeGreaterThan(0.9);
      expect(far.box.max.y / near.box.max.y, style).toBeLessThan(1.1);
      expect(widthOf(far.box) / widthOf(near.box), style).toBeGreaterThan(0.8);
      expect(widthOf(far.box) / widthOf(near.box), style).toBeLessThan(1.15);
    }
  });

  it.each(KINDS)('%s: the inside and underside of the crown are darker than its sunny top', (kind) => {
    const g = leafyTreeGeometry(kind);
    const p = g.getAttribute('position');
    const col = g.getAttribute('color');
    const crown = g.getAttribute('crown');
    const m = measureCrown(g);
    const mid = (m.box.min.y + m.box.max.y) / 2;
    let lo = 0,
      nLo = 0,
      hi = 0,
      nHi = 0;
    for (let i = 0; i < p.count; i++) {
      if (crown.getX(i) < 0.5) continue;
      if (p.getY(i) < mid) {
        lo += col.getY(i);
        nLo++;
      } else {
        hi += col.getY(i);
        nHi++;
      }
    }
    expect(lo / nLo).toBeLessThan((hi / nHi) * 0.92);
  });

  it.each(KINDS)('%s: in winter every leaf turns to see-through twigs, and the bark stays solid', (kind) => {
    // The winter look (treeMaterial) thins whatever has `crown` 1: every leaf card or lump must have it.
    const g = leafyTreeGeometry(kind);
    const crown = g.getAttribute('crown');
    const uv = g.getAttribute('uv');
    const col = g.getAttribute('color');
    let leaves = 0,
      bark = 0;
    for (let i = 0; i < crown.count; i++) {
      const card = uv.getX(i) !== 0.5 || uv.getY(i) !== 0.5;
      if (card) expect(crown.getX(i), 'a leaf card').toBe(1);
      if (crown.getX(i) === 1) leaves++;
      else {
        bark++;
        // Bark is never cut by the leaf mask.
        expect(card, 'bark with a leaf uv').toBe(false);
        expect(col.getX(i)).toBeCloseTo(new Color('#4a3b2c').r, 4);
      }
    }
    expect(leaves).toBeGreaterThan(bark);
    expect(bark).toBeGreaterThan(0);
  });

  it('cards are cut out by the leaf mask, lumps and cores are solid', () => {
    const uvsOf = (style: 'cards' | 'clumps') => {
      const uv = leafyTreeGeometry('broadleaf', style).getAttribute('uv');
      let cut = 0;
      for (let i = 0; i < uv.count; i++) if (uv.getX(i) !== 0.5 || uv.getY(i) !== 0.5) cut++;
      return cut / uv.count;
    };
    expect(uvsOf('cards')).toBeGreaterThan(0.4);
    expect(uvsOf('clumps')).toBe(0);
  });

  it('are made quickly at load', () => {
    const t0 = performance.now();
    for (const kind of KINDS) {
      leafyTreeGeometry(kind);
      leafyShadowGeometry(kind);
    }
    // A few milliseconds on a laptop; generous, so a busy test machine doesn't fail it.
    expect(performance.now() - t0).toBeLessThan(150);
  });

  it('the High material cuts leaves and glows with the sun behind them; the Low one does neither', () => {
    const leafy = treeMaterial(true).material;
    const plain = treeMaterial(false).material;
    expect(leafy.emissiveNode).not.toBeNull();
    expect(plain.emissiveNode).toBeNull();
    expect(leafy.alphaToCoverage && plain.alphaToCoverage).toBe(true);
  });
});

describe('far trees', () => {
  it('a far poplar is a tall, narrow crown, as the near one is', () => {
    const near = measureCrown(leafyTreeGeometry('poplar'));
    const far = measureCrown(farPoplarGeometry());
    expect(far.box.max.y / near.box.max.y).toBeGreaterThan(0.9);
    expect(far.box.max.y / near.box.max.y).toBeLessThan(1.1);
    expect(widthOf(far.box) / widthOf(near.box)).toBeGreaterThan(0.7);
    expect(widthOf(far.box) / widthOf(near.box)).toBeLessThan(1.15);
    expect(far.triangles).toBeLessThanOrEqual(8);
  });
});

describe('the bounds of a leafy shape', () => {
  // three leaves a mesh out of a view by its bounding sphere before the vertex shader bends its trees: an orchard tree
  // bent over the edge of the screen vanished there (review, 812eae4).
  const shapes: [string, BufferGeometry][] = [
    ...(['broadleaf', 'poplar', 'pollard', 'orchard'] as const).flatMap((k): [string, BufferGeometry][] => [
      [k, leafyTreeGeometry(k)],
      [`${k} shadow`, leafyShadowGeometry(k)],
    ]),
    ['far oak', farTreeGeometry(true)],
    ['far poplar', farPoplarGeometry()],
  ];
  it.each(shapes)('%s: hold every point as far as its bend may move it', (_, g) => {
    if (!g.boundingSphere) g.computeBoundingSphere();
    const sphere = g.boundingSphere!;
    // Lean, height change and bulge at scale 1 (treeShapes.ts `treeVariety`).
    const reach = (y: number) => (TREE_VARIETY.lean * y * y) / 10 + TREE_VARIETY.height * y + TREE_VARIETY.bulge;
    const p = g.getAttribute('position');
    const v = new Vector3();
    let worst = -Infinity;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      worst = Math.max(worst, v.distanceTo(sphere.center) + reach(v.y) - sphere.radius);
    }
    expect(worst, 'm outside the sphere').toBeLessThanOrEqual(1e-6);
  });
});

describe('a leafy shadow shape', () => {
  it.each(['broadleaf', 'poplar', 'pollard', 'orchard'] as const)(
    '%s: its trunk reaches well into its crown, so a low sun casts them joined',
    (kind) => {
      const g = leafyShadowGeometry(kind);
      const p = g.getAttribute('position');
      const crown = g.getAttribute('crown');
      let trunkTop = -Infinity,
        crownFoot = Infinity;
      for (let i = 0; i < p.count; i++)
        if (crown.getX(i)) crownFoot = Math.min(crownFoot, p.getY(i));
        else trunkTop = Math.max(trunkTop, p.getY(i));
      // Half a metre in: more than the bend's lean moves the crown's foot from the trunk's top.
      expect(trunkTop - crownFoot, `trunk top ${trunkTop.toFixed(2)} m, crown foot ${crownFoot.toFixed(2)} m`).toBeGreaterThan(0.5);
    },
  );
});

describe('a leaf card far off', () => {
  // The noise of the leaf mask (nodes/shared.ts h12 and n2, treeShapes.ts leafMask), here on the CPU.
  const fract = (x: number) => x - Math.floor(x);
  const h12 = (px: number, py: number) => {
    let x = fract(px * 0.1031),
      y = fract(py * 0.1031),
      z = fract(px * 0.1031);
    const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
    x += d;
    y += d;
    z += d;
    return fract((x + y) * z);
  };
  const n2 = (px: number, py: number) => {
    const ix = Math.floor(px),
      iy = Math.floor(py);
    const ux = (px - ix) ** 2 * (3 - 2 * (px - ix)),
      uy = (py - iy) ** 2 * (3 - 2 * (py - iy));
    const a = h12(ix, iy),
      b = h12(ix + 1, iy),
      c = h12(ix, iy + 1),
      d = h12(ix + 1, iy + 1);
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  };

  it('is covered by LEAF_COVER, the share its leaves cover near to, so a crown keeps its density', () => {
    let clump = 0,
      leaves = 0;
    for (let sq = 0; sq < 30; sq++)
      for (let i = 0; i < 400; i++)
        for (let j = 0; j < 400; j++) {
          const px = ((sq * 3) % 40) + (i + 0.5) / 400,
            py = (sq % 7) + (j + 0.5) / 400;
          const fx = (fract(px) - 0.5) * 2,
            fy = (fract(py) - 0.5) * 2;
          const d2 = fx * fx + fy * fy;
          const l = n2(px * LEAVES_ACROSS, py * LEAVES_ACROSS);
          const n = n2(px * 4.3, py * 4.3) * 0.6 + l * 0.4;
          if (0.92 - d2 - (n - 0.5) * 1.1 - (l - 0.5) * (d2 * 0.5 + 0.25) <= 0) continue;
          clump++;
          if (l > LEAF_HOLE) leaves++;
        }
    expect(leaves / clump).toBeGreaterThan(LEAF_COVER - 0.015);
    expect(leaves / clump).toBeLessThan(LEAF_COVER + 0.015);
  });
});
