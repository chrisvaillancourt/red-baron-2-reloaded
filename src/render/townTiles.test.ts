import { describe, expect, it } from 'vitest';
import { forestDensityAt, TOWNS_WORLD, townDensityAt } from '../world/landuse';
import { coastDistance, riverQuery, terrainHeightAt } from '../world/terrain';
import { AERODROMES } from '../data/aerodromes';
import { buildTreeCell, CELL as TREE_CELL, KIND_POPLAR } from './treeCells';
import {
  airfieldKeepOut,
  boxOf,
  buildTownTile,
  farmTracks,
  planTownTile,
  segmentBoxDistance,
  squareQuads,
  TILE,
  type Building,
  type Street,
  type TownPlan,
} from './townTiles';

const DATE = '1917-06-01';
const tileOf = (x: number, z: number) => [(Math.floor(x / TILE) + 0.5) * TILE, (Math.floor(z / TILE) + 0.5) * TILE] as const;
const town = (name: string) => TOWNS_WORLD.find((t) => t.name === name)!;

// A village on the roads of Artois, Arras, Poperinghe in Flanders, a ruined village near the 1917 front, one by the Somme.
const PLACES = ['Avesnes-le-Comte', 'Arras', 'Poperinghe', 'Monchy-le-Preux', 'Corbie'];
const plans = new Map<string, TownPlan>();
const planFor = (name: string) => {
  let p = plans.get(name);
  if (!p) {
    const t = town(name);
    plans.set(name, (p = planTownTile(...tileOf(t.x, t.z), DATE, 14_000)));
  }
  return p;
};

/** The corners of a building's footprint, worked out here from its turn (local x to (cos, −sin), local z to (sin, cos)). */
function corners(b: Building): [number, number][] {
  const ux = Math.cos(b.rot),
    uz = -Math.sin(b.rot),
    vx = Math.sin(b.rot),
    vz = Math.cos(b.rot);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([a, c]) => [b.x + (ux * a * b.w) / 2 + (vx * c * b.d) / 2, b.z + (uz * a * b.w) / 2 + (vz * c * b.d) / 2]);
}

/** Whether a point lies inside a building's footprint, shrunk by `inset` metres. */
function inside(b: Building, x: number, z: number, inset = 0): boolean {
  const dx = x - b.x,
    dz = z - b.z;
  const u = dx * Math.cos(b.rot) - dz * Math.sin(b.rot);
  const v = dx * Math.sin(b.rot) + dz * Math.cos(b.rot);
  return Math.abs(u) < b.w / 2 - inset && Math.abs(v) < b.d / 2 - inset;
}

/** Distance from a point to a building's footprint (0 inside). */
function distToBox(b: Building, x: number, z: number): number {
  const dx = x - b.x,
    dz = z - b.z;
  const u = dx * Math.cos(b.rot) - dz * Math.sin(b.rot);
  const v = dx * Math.sin(b.rot) + dz * Math.cos(b.rot);
  return Math.hypot(Math.max(0, Math.abs(u) - b.w / 2), Math.max(0, Math.abs(v) - b.d / 2));
}

function nearestOn(s: Street, x: number, z: number): { x: number; z: number; d: number } {
  let best = { x: 0, z: 0, d: Infinity };
  for (let i = 0; i < s.pts.length - 1; i++) {
    const a = s.pts[i],
      b = s.pts[i + 1];
    const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2 || 1;
    const t = Math.min(1, Math.max(0, ((x - a.x) * (b.x - a.x) + (z - a.z) * (b.z - a.z)) / l2));
    const px = a.x + (b.x - a.x) * t,
      pz = a.z + (b.z - a.z) * t;
    const d = Math.hypot(px - x, pz - z);
    if (d < best.d) best = { x: px, z: pz, d };
  }
  return best;
}

describe('town tiles', () => {
  it.each(PLACES)('%s: no two buildings overlap', (name) => {
    const hs = planFor(name).houses;
    expect(hs.length).toBeGreaterThan(20);
    // Shrunk by 5 cm, so buildings that share a wall don't count.
    for (let i = 0; i < hs.length; i++)
      for (let j = i + 1; j < hs.length; j++) {
        const a = hs[i],
          b = hs[j];
        if (Math.hypot(a.x - b.x, a.z - b.z) > Math.hypot(a.w, a.d) / 2 + Math.hypot(b.w, b.d) / 2) continue;
        const hit =
          corners(a).some(([x, z]) => inside(b, x, z, 0.05)) ||
          corners(b).some(([x, z]) => inside(a, x, z, 0.05)) ||
          inside(a, b.x, b.z) ||
          inside(b, a.x, a.z);
        expect(hit, `${name}: building ${i} and ${j}`).toBe(false);
      }
  });

  it.each(PLACES)('%s: no building stands on a street or in the water', (name) => {
    const p = planFor(name);
    for (const s of p.streets) {
      if (s.width === 0) continue;
      for (let i = 0; i < s.pts.length - 1; i++) {
        const a = s.pts[i],
          b = s.pts[i + 1];
        const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.5);
        for (let k = 0; k <= n; k++) {
          const x = a.x + ((b.x - a.x) * k) / n,
            z = a.z + ((b.z - a.z) * k) / n;
          for (const h of p.houses) {
            if (Math.abs(h.x - x) > 40 || Math.abs(h.z - z) > 40) continue;
            // expect() only on a miss: called for every pair, it made this test slow.
            const d = distToBox(h, x, z);
            if (d < s.width / 2 - 0.05)
              expect(d, `${name}: street at ${x.toFixed(0)},${z.toFixed(0)}`).toBeGreaterThanOrEqual(s.width / 2 - 0.05);
          }
        }
      }
    }
    for (const h of p.houses)
      for (const [x, z] of [[h.x, h.z] as [number, number], ...corners(h)]) {
        const rq = riverQuery(x, z, 200);
        if (rq.river) expect(rq.distance, `${name}: building in the ${rq.river.name}`).toBeGreaterThan(rq.river.width / 2);
      }
  });

  it.each(PLACES)('%s: every street house fronts its street, mostly with the ridge along it', (name) => {
    const p = planFor(name);
    const street = p.houses.filter((h) => h.street !== undefined);
    // Within the place, nearly every house stands on a street; farms in the fields needn't.
    const t = town(name);
    const inPlace = p.houses.filter((h) => Math.hypot(h.x - t.x, h.z - t.z) < t.radius * 0.8 && !h.plain);
    expect(inPlace.filter((h) => h.street !== undefined).length).toBeGreaterThan(inPlace.length * 0.9);
    let parallel = 0;
    for (const h of street) {
      const s = p.streets[h.street!];
      const f = h.front!;
      // The front is one of the building's own axes.
      const alongX = Math.abs(f.x * Math.cos(h.rot) - f.z * Math.sin(h.rot));
      const alongZ = Math.abs(f.x * Math.sin(h.rot) + f.z * Math.cos(h.rot));
      expect(Math.max(alongX, alongZ)).toBeCloseTo(1, 5);
      // The street lies that way, a setback beyond the wall.
      const q = nearestOn(s, h.x, h.z);
      const dot = ((q.x - h.x) * f.x + (q.z - h.z) * f.z) / q.d;
      expect(dot, `${name}: house at ${h.x.toFixed(0)},${h.z.toFixed(0)}`).toBeGreaterThan(0.9);
      const half = alongX > 0.5 ? h.w / 2 : h.d / 2;
      expect(q.d - s.width / 2 - half).toBeLessThan(6);
      if (alongX > 0.5) parallel++; // the ridge (local z) runs along the street
    }
    expect(parallel / street.length).toBeGreaterThan(0.7);
  });

  it('gives every place a church, and only one', { timeout: 60_000 }, () => {
    const tiles = new Map<string, [number, number]>();
    for (const t of TOWNS_WORLD) {
      const [cx, cz] = tileOf(t.x, t.z);
      tiles.set(`${cx},${cz}`, [cx, cz]);
    }
    const seen = new Map<string, number>();
    for (const [cx, cz] of tiles.values())
      for (const c of planTownTile(cx, cz, DATE, 9000).churches) seen.set(c.town, (seen.get(c.town) ?? 0) + 1);
    for (const t of TOWNS_WORLD) expect(seen.get(t.name), t.name).toBe(1);
  });

  it('lays a town out as a grid of blocks around its main square, with paved streets drawn', () => {
    const p = planFor('Arras');
    expect(p.squares.length).toBe(1);
    const paved = p.streets.filter((s) => s.paved && s.width > 0);
    expect(paved.length).toBeGreaterThan(8);
    const t = town('Arras');
    const data = buildTownTile(...tileOf(t.x, t.z), DATE, 14_000);
    expect(data.lanes.n).toBeGreaterThan(200);
    // The houses nearest the centre stand shoulder to shoulder.
    const core = p.houses.filter((h) => Math.hypot(h.x - t.x, h.z - t.z) < 250);
    expect(core.length).toBeGreaterThan(150);
  });

  it('builds courtyard farms with plain barns, and gardens with hedges and fruit trees', () => {
    const t = town('Avesnes-le-Comte');
    const data = buildTownTile(...tileOf(t.x, t.z), DATE, 14_000);
    expect(data.barns.n).toBeGreaterThan(10);
    expect(data.hedges.n).toBeGreaterThan(20);
    expect(data.gardenTrees.n).toBeGreaterThan(20);
    expect(planFor('Avesnes-le-Comte').houses.some((h) => h.plain && h.street === undefined)).toBe(true);
  });

  it('is the same every time', () => {
    const t = town('Poperinghe');
    const a = buildTownTile(...tileOf(t.x, t.z), DATE, 14_000);
    const b = buildTownTile(...tileOf(t.x, t.z), DATE, 14_000);
    for (const k of Object.keys(a) as (keyof typeof a)[]) {
      expect(b[k].n).toBe(a[k].n);
      expect(b[k].m).toEqual(a[k].m);
      expect(b[k].c).toEqual(a[k].c);
    }
  });

  it('ruins the buildings of a village on the front, and leaves its gardens churned', () => {
    const t = town('Monchy-le-Preux');
    const data = buildTownTile(...tileOf(t.x, t.z), DATE, 14_000);
    const near = (m: Float32Array, n: number) => {
      let k = 0;
      for (let i = 0; i < n; i++) if (Math.hypot(m[i * 16 + 12] - t.x, m[i * 16 + 14] - t.z) < t.radius) k++;
      return k;
    };
    expect(near(data.ruins.m, data.ruins.n)).toBeGreaterThan(5 * near(data.walls.m, data.walls.n));
    expect(near(data.hedges.m, data.hedges.n)).toBeLessThan(planFor('Monchy-le-Preux').hedges.length * 0.5);
    // Its ground is shell-cratered, as the terrain shows it: no garden plots, hedges or fruit trees on it.
    expect(planFor('Monchy-le-Preux').plots.length).toBeGreaterThan(50);
    expect(near(data.plots.m, data.plots.n)).toBe(0);
    expect(near(data.hedges.m, data.hedges.n) + near(data.gardenTrees.m, data.gardenTrees.n)).toBe(0);
  });

  it("closes the old town's blocks with houses along all four sides", () => {
    for (const name of ['Arras', 'Poperinghe']) {
      const p = planFor(name);
      // A road of the network that runs through a block leaves it open: those are left out here.
      const insideQuad = (q: { x: number; z: number }[], x: number, z: number) => {
        let inside = false;
        for (let i = 0, j = 3; i < 4; j = i++)
          if (q[i].z > z !== q[j].z > z && x < ((q[j].x - q[i].x) * (z - q[i].z)) / (q[j].z - q[i].z) + q[i].x) inside = !inside;
        return inside;
      };
      const crossed = (b: (typeof p.blocks)[number]) =>
        p.streets.some(
          (s) =>
            s.network &&
            s.pts.some((a, i) => {
              const e = s.pts[i + 1];
              if (!e) return false;
              for (let t = 0; t <= 1; t += 0.1) if (insideQuad(b.corners, a.x + (e.x - a.x) * t, a.z + (e.z - a.z) * t)) return true;
              return false;
            }),
        );
      const inner = p.blocks.filter((b) => b.far < 0.7 && !crossed(b));
      expect(inner.length, name).toBeGreaterThan(10);
      let closed = 0;
      for (const b of inner) {
        let sides = 0;
        for (let k = 0; k < 4; k++) {
          const a = b.corners[k],
            e = b.corners[(k + 1) % 4];
          // How much of the side is built up: points a little inside its street's edge, from one
          // cross street to the other, that stand in a house, the corner houses of the sides beside it included.
          const w = p.streets[b.streets[k]].width;
          const cx = (b.corners[0].x + b.corners[1].x + b.corners[2].x + b.corners[3].x) / 4,
            cz = (b.corners[0].z + b.corners[1].z + b.corners[2].z + b.corners[3].z) / 4;
          const mx = (a.x + e.x) / 2,
            mz = (a.z + e.z) / 2;
          const ml = Math.hypot(cx - mx, cz - mz);
          const nx = (cx - mx) / ml,
            nz = (cz - mz) / ml;
          let built = 0,
            n = 0;
          for (let t = 0.15; t <= 0.85; t += 0.05) {
            const x = a.x + (e.x - a.x) * t + nx * (w / 2 + 2.5),
              z = a.z + (e.z - a.z) * t + nz * (w / 2 + 2.5);
            n++;
            if (p.houses.some((h) => Math.abs(h.x - x) < 30 && Math.abs(h.z - z) < 30 && distToBox(h, x, z) < 0.6)) built++;
          }
          if (built / n > 0.6) sides++;
        }
        if (sides === 4) closed++;
      }
      // A church or the town hall stands in a few blocks, side lanes and the river cut some.
      expect(closed / inner.length, name).toBeGreaterThan(0.6);
    }
  });

  it('keeps the number of houses near what a town had before its blocks', () => {
    // Before the villages were built around their streets: Arras 1,952 buildings, Poperinghe 1,900.
    for (const [name, before] of [
      ['Arras', 1952],
      ['Poperinghe', 1900],
    ] as const) {
      const n = planFor(name).houses.length;
      expect(n, name).toBeGreaterThan(before * 0.75);
      expect(n, name).toBeLessThan(before * 1.3);
    }
  });

  it('fills the painted ground of a place: no bare disc', () => {
    for (const name of ['Arras', 'Avesnes-le-Comte']) {
      const p = planFor(name);
      const t = town(name);
      const covered = (x: number, z: number) =>
        p.plots.some((q) => {
          const dx = x - q.x,
            dz = z - q.z;
          const u = dx * Math.cos(q.rot) - dz * Math.sin(q.rot);
          const v = dx * Math.sin(q.rot) + dz * Math.cos(q.rot);
          return Math.abs(u) < q.w / 2 + 1 && Math.abs(v) < q.d / 2 + 1;
        }) ||
        p.houses.some((h) => distToBox(h, x, z) < 1.5) ||
        p.squares.some((q) => Math.hypot(q.x - x, q.z - z) < Math.max(q.w, q.d) / 2) ||
        p.churches.some((c) => Math.hypot(c.x - x, c.z - z) < 25 * c.s) ||
        p.streets.some((s) => s.width > 0 && nearestOn(s, x, z).d < s.width / 2 + 2.5);
      let n = 0,
        bare = 0;
      for (let x = t.x - t.radius; x < t.x + t.radius; x += 23)
        for (let z = t.z - t.radius; z < t.z + t.radius; z += 23) {
          if (townDensityAt(x, z) < 0.4 || riverQuery(x, z, 100).distance < 40) continue;
          n++;
          if (!covered(x, z)) bare++;
        }
      expect(n, name).toBeGreaterThan(30);
      // Some bare ground between the gardens is meant: a disc of it is not.
      expect(bare / n, name).toBeLessThan(0.3);
    }
  });

  it('lays out the gardens in long strips, not in squares', () => {
    for (const name of ['Arras', 'Poperinghe']) {
      const p = planFor(name);
      const t = town(name);
      const inner = p.plots.filter((q) => q.kind !== 'path' && Math.hypot(q.x - t.x, q.z - t.z) < t.radius * 0.8);
      expect(inner.length, name).toBeGreaterThan(200);
      const long = inner.filter((q) => Math.max(q.w, q.d) / Math.min(q.w, q.d) >= 2);
      expect(long.length / inner.length, name).toBeGreaterThan(0.6);
    }
  });

  it('lays garden paths where they were checked, off the streets and roads', () => {
    // Two of the places where the review found paths 2.5 m onto a road, and Arras.
    const arras = town('Arras');
    for (const [x, z] of [
      [1400.8, -61632.5],
      [19105.1, -65658.5],
      [arras.x, arras.z],
    ] as const) {
      const p = planTownTile(...tileOf(x, z), DATE, 14_000);
      const paths = p.plots.filter((q) => q.kind === 'path');
      expect(paths.length).toBeGreaterThan(5);
      for (const q of paths) {
        const b = boxOf(q.x, q.z, q.rot, q.w, q.d);
        for (const s of p.streets)
          for (let i = 0; i < s.pts.length - 1; i++)
            expect(
              segmentBoxDistance(b, s.pts[i].x, s.pts[i].z, s.pts[i + 1].x, s.pts[i + 1].z),
              `path at ${q.x.toFixed(1)},${q.z.toFixed(1)}`,
            ).toBeGreaterThanOrEqual(s.width / 2);
      }
    }
  });

  it('keeps the gardens and their hedges out of the water, corners and ends too', () => {
    // Three of the places where the review found plots and garden hedges reaching into a river.
    const wet = (x: number, z: number) => {
      const q = riverQuery(x, z, 300);
      return coastDistance(x, z) < 0 || (q.river !== null && q.distance < q.river.width / 2);
    };
    for (const [x, z] of [
      [65270.8, -83314.0],
      [32610.2, -58863.9],
      [42359.1, -33798.8],
    ] as const) {
      const p = planTownTile(...tileOf(x, z), '1915-05-01', 14_000);
      expect(p.plots.length).toBeGreaterThan(100);
      for (const q of p.plots) {
        const b = boxOf(q.x, q.z, q.rot, q.w, q.d);
        for (const [a, c] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ])
          expect(
            wet(q.x + b.ux * a * b.hu + b.vx * c * b.hv, q.z + b.uz * a * b.hu + b.vz * c * b.hv),
            `plot at ${q.x.toFixed(1)},${q.z.toFixed(1)}`,
          ).toBe(false);
      }
      for (const g of p.hedges)
        for (const e of [-0.5, 0.5])
          expect(
            wet(g.x + Math.sin(g.rot) * g.len * e, g.z + Math.cos(g.rot) * g.len * e),
            `hedge at ${g.x.toFixed(1)},${g.z.toFixed(1)}`,
          ).toBe(false);
    }
  });

  it('lays every garden strip on the ground, on slopes too', () => {
    // Where the review found strips 1.4 m up off a slope and 0.3 m under a rise, and Poperinghe.
    const pop = town('Poperinghe');
    for (const [x, z] of [
      [-85458.1, -46586.6],
      [-66452.5, -73174.3],
      [pop.x, pop.z],
    ] as const) {
      const d = buildTownTile(...tileOf(x, z), '1915-05-01', 14_000).plots;
      expect(d.n).toBeGreaterThan(100);
      let above = 0,
        below = 0;
      for (let i = 0; i < d.n; i++) {
        const m = d.m.subarray(i * 16, i * 16 + 16);
        // The quad is the unit square in local x and z: check the ground at 45 points on it.
        for (let a = -0.5; a <= 0.5; a += 0.25)
          for (let c = -0.5; c <= 0.5; c += 0.125) {
            const wx = m[12] + m[0] * a + m[8] * c,
              wy = m[13] + m[1] * a + m[9] * c,
              wz = m[14] + m[2] * a + m[10] * c;
            const g = terrainHeightAt(wx, wz);
            above = Math.max(above, wy - g);
            below = Math.max(below, g - wy);
          }
      }
      expect(above, `above the ground near ${x}, ${z}`).toBeLessThan(0.3);
      expect(below, `under the ground near ${x}, ${z}`).toBeLessThan(0.2);
    }
  });
  it('leaves the landing grounds, camps and approaches of the aerodromes in use clear', () => {
    // Where the review found a house 18 m in front of Jasta 10's aircraft at Douai, a garden hedge 16 m ahead at
    // Bailleul, and a farm on Harlebeke's landing ground.
    for (const [id, date] of [
      ['douai', '1917-06-01'],
      ['bailleul', '1917-07-01'],
      ['harlebeke', '1917-06-01'],
      // Its village square lies on the field, where the church went when it fitted nowhere else.
      ['bertincourt', '1916-10-01'],
    ] as const) {
      const a = AERODROMES.find((x) => x.id === id)!;
      const boxes = airfieldKeepOut(date).filter((b) => Math.hypot(b.x - a.x, b.z - a.z) < 1);
      expect(boxes.length).toBe(2);
      const inside = (x: number, z: number) =>
        boxes.some((b) => {
          const u = (x - b.x) * b.ux + (z - b.z) * b.uz,
            v = (x - b.x) * b.vx + (z - b.z) * b.vz;
          return Math.abs(u) < b.hu && Math.abs(v) < b.hv;
        });
      const p = planTownTile(...tileOf(a.x, a.z), date, 14_000);
      const things: [string, number, number][] = [
        ...p.houses.flatMap((h) => corners(h).map(([x, z]) => ['house', x, z] as [string, number, number])),
        ...p.plots.map((q) => ['plot', q.x, q.z] as [string, number, number]),
        ...p.churches.map((q) => ['church', q.x, q.z] as [string, number, number]),
        ...p.squares.map((q) => ['square', q.x, q.z] as [string, number, number]),
        ...p.hedges.flatMap((g) =>
          [-0.5, 0.5].map(
            (e) => ['hedge', g.x + Math.sin(g.rot) * g.len * e, g.z + Math.cos(g.rot) * g.len * e] as [string, number, number],
          ),
        ),
        ...p.trees.map((t) => ['tree', t.x, t.z] as [string, number, number]),
        ...p.streets
          .filter((s) => !s.network && s.width > 0)
          .flatMap((s) => s.pts.map((q) => ['lane', q.x, q.z] as [string, number, number])),
      ];
      expect(things.length).toBeGreaterThan(50);
      for (const [what, x, z] of things) expect(inside(x, z), `${what} at ${x.toFixed(0)},${z.toFixed(0)} on ${id}`).toBe(false);
    }
  });
  it('keeps houses, gardens and churches out of woods', () => {
    // The road south of Poperinghe runs through a wood, where trees stood in the new houses.
    let near = 0;
    for (const t of TOWNS_WORLD.filter((w) => w.name === 'Poperinghe' || Math.hypot(w.x, w.z) < 30_000)) {
      const p = planTownTile(...tileOf(t.x, t.z), '1917-06-01', 14_000);
      for (const [what, x, z] of [
        ...p.houses.flatMap((h) => corners(h).map(([x, z]) => ['house', x, z] as [string, number, number])),
        ...p.churches.map((q) => ['church', q.x, q.z] as [string, number, number]),
        ...p.plots.map((q) => ['plot', q.x, q.z] as [string, number, number]),
        ...p.hedges.map((g) => ['hedge', g.x, g.z] as [string, number, number]),
        ...p.trees.map((g) => ['fruit tree', g.x, g.z] as [string, number, number]),
        ...p.streets
          .filter((q) => !q.network && q.width > 0)
          .flatMap((q) => q.pts.map((v) => ['lane', v.x, v.z] as [string, number, number])),
      ]) {
        const wood = forestDensityAt(x, z);
        if (wood > 0) near++;
        // Trees start at 0.44 (treeCells.ts). A lane may end at the trees.
        expect(wood, `${what} at ${x.toFixed(0)},${z.toFixed(0)} by ${t.name}`).toBeLessThan(what === 'lane' ? 0.7 : 0.44);
      }
    }
    expect(near).toBeGreaterThan(0); // some stand at a wood's edge, so the sample does meet woods
  });
  it('stands buildings and garden hedges on slopes without floating', () => {
    // A farm west of Bourlon, where the review found a house 1.8 m and a barn 2.6 m up off the slope, and a 44 m
    // garden hedge hanging 4 m in the air with its far end buried; Boulogne, the steepest place; and Poperinghe.
    const pop = town('Poperinghe'),
      boulogne = town('Boulogne');
    for (const [x, z] of [
      [19380, 14297],
      [pop.x, pop.z],
      [boulogne.x, boulogne.z],
    ] as const) {
      const p = planTownTile(...tileOf(x, z), '1917-06-01', 14_000);
      expect(p.houses.length).toBeGreaterThan(50);
      for (const h of p.houses) {
        const g = corners(h).map(([cx, cz]) => terrainHeightAt(cx, cz));
        // Sunk to its lowest corner, and none stands where the ground drops by more than 2.5 m across it.
        expect(h.y - Math.min(...g), `house at ${h.x.toFixed(0)},${h.z.toFixed(0)}`).toBeLessThan(0.01);
        expect(Math.max(...g) - Math.min(...g)).toBeLessThanOrEqual(2.5);
      }
      const d = buildTownTile(...tileOf(x, z), '1917-06-01', 14_000).hedges;
      expect(d.n).toBeGreaterThan(20);
      let worst = -Infinity;
      for (let i = 0; i < d.n; i++) {
        const m = d.m.subarray(i * 16, i * 16 + 16);
        // The hedge's foot runs along its local z, from one end to the other.
        for (let t = -0.5; t <= 0.5; t += 0.125) {
          const fx = m[12] + m[8] * t,
            fy = m[13] + m[9] * t,
            fz = m[14] + m[10] * t;
          worst = Math.max(worst, fy - terrainHeightAt(fx, fz));
        }
      }
      expect(worst, `a garden hedge's foot above the ground near ${x}, ${z}`).toBeLessThan(0);
    }
  });
  it('lays market squares on the ground, on slopes too', () => {
    // Amiens, Ypres and Lens, where squares laid in strips up to 102 m wide stood 1.35 m up at one side and were buried at the other.
    for (const name of ['Amiens', 'Ypres', 'Lens']) {
      const p = planFor(name);
      expect(p.squares.length).toBeGreaterThan(0);
      const quads = squareQuads(p.squares);
      let worst = 0,
        area = 0;
      for (const [x, z, w, d, y, sx, sz, rot] of quads) {
        area += w * d;
        for (const a of [-0.5, 0, 0.5])
          for (const c of [-0.5, 0, 0.5]) {
            const gx = x + Math.cos(rot) * a * w + Math.sin(rot) * c * d,
              gz = z - Math.sin(rot) * a * w + Math.cos(rot) * c * d;
            worst = Math.max(worst, Math.abs(y + sx * a + sz * c - terrainHeightAt(gx, gz)));
          }
      }
      expect(worst, name).toBeLessThan(0.3);
      expect(area, name).toBeGreaterThan(0.98 * p.squares.reduce((s, q) => s + q.w * q.d, 0));
    }
  });
  it('grows no roadside poplar through a house', { timeout: 60_000 }, () => {
    // Arras, where the review found a poplar at (-2221, 1296) 6 m above a house's ridge, and Avesnes-le-Comte.
    let poplars = 0;
    for (const name of ['Arras', 'Avesnes-le-Comte']) {
      const t = town(name);
      const p = planFor(name);
      // Out to where the roads leave the place, and the roadside trees begin again.
      const R = t.radius * 1.6;
      for (let ix = Math.floor((t.x - R) / TREE_CELL); ix * TREE_CELL < t.x + R; ix++)
        for (let iz = Math.floor((t.z - R) / TREE_CELL); iz * TREE_CELL < t.z + R; iz++) {
          const k = buildTreeCell(ix, iz, DATE, 'summer', 1).kinds[KIND_POPLAR];
          for (let i = 0; i < k.n; i++) {
            const x = k.m[i * 16 + 12],
              z = k.m[i * 16 + 14];
            poplars++;
            for (const h of p.houses) expect(inside(h, x, z, 0.5), `poplar at ${x.toFixed(0)},${z.toFixed(0)}`).toBe(false);
          }
        }
    }
    expect(poplars).toBeGreaterThan(20);
  });
  it('runs no farm track into a place, whichever tile the place belongs to', () => {
    // Bray-sur-Somme lies across a seam: a track of the next tile ran through one of its houses.
    const bray = town('Bray-sur-Somme');
    let near = 0;
    for (const t of TOWNS_WORLD) {
      const r = t.radius * 1.2;
      for (const track of farmTracks(t.x - 2500, t.z - 2500, t.x + 2500, t.z + 2500)) {
        // All but the road end: a track may meet its road beside the last houses.
        for (const q of track.slice(0, -1)) expect(Math.hypot(q.x - t.x, q.z - t.z), `a track at ${t.name}`).toBeGreaterThan(r);
        near++;
      }
    }
    expect(near).toBeGreaterThan(50);
    expect(bray).toBeDefined();
  });
  it('runs no farm track through a house of the next tile', () => {
    // By Montdidier, where the review found a track from one tile through a house of the tile to its west, and
    // by Poperinghe.
    let tracks = 0;
    for (const [[ax, az], [bx, bz]] of [
      [
        [-12_000, 76_000],
        [-20_000, 76_000],
      ],
      [
        [-4_000, -60_000],
        [4_000, -60_000],
      ],
    ]) {
      const a = planTownTile(ax, az, DATE, 14_000),
        b = planTownTile(bx, bz, DATE, 14_000);
      for (const [p, q] of [
        [a, b],
        [b, a],
      ])
        for (const s of p.streets.filter((s) => !s.network && !s.paved && s.width === 3)) {
          tracks++;
          for (const h of q.houses)
            for (let i = 0; i < s.pts.length - 1; i++)
              expect(
                segmentBoxDistance(boxOf(h.x, h.z, h.rot, h.w, h.d), s.pts[i].x, s.pts[i].z, s.pts[i + 1].x, s.pts[i + 1].z),
                `track by the house at ${h.x.toFixed(0)},${h.z.toFixed(0)}`,
              ).toBeGreaterThan(s.width / 2);
        }
    }
    expect(tracks).toBeGreaterThan(3);
  });
});
