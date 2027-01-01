import { describe, expect, it } from 'vitest';
import { TOWNS_WORLD } from '../world/landuse';
import { riverQuery } from '../world/terrain';
import { buildTownTile, planTownTile, TILE, type Building, type Street, type TownPlan } from './townTiles';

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
            expect(distToBox(h, x, z), `${name}: street at ${x.toFixed(0)},${z.toFixed(0)}`).toBeGreaterThanOrEqual(s.width / 2 - 0.05);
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
  });
});
