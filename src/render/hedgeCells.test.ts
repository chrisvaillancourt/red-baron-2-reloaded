import { describe, expect, it } from 'vitest';
import { AERODROMES } from '../data/aerodromes';
import { fieldAt, newFieldSample, sameField } from '../world/fields';
import { frontOn } from '../world/frontline';
import { aerodromeClearance, forestDensityAt, TOWNS_WORLD } from '../world/landuse';
import { roadNetwork } from '../world/roads';
import { riverQuery } from '../world/terrain';
import { buildHedgeCell, HEDGE_CELL, HEDGE_LEN, MAX_BUSHES, MAX_HEDGE_TREES, planHedgeCell, TREE_SPACING } from './hedgeCells';
import { airfieldKeepOut, planTownTile, TILE } from './townTiles';

const DATE = '1917-06-01';
const cellAt = (x: number, z: number) => [Math.floor(x / HEDGE_CELL), Math.floor(z / HEDGE_CELL)] as const;
// Flanders west of Poperinghe and west of Ypres, the open fields of Artois and of the Somme by Corbie.
const FLANDERS = [cellAt(-3800, -61000), cellAt(-1500, -58800)];
const OPEN = [cellAt(-15000, 2000), cellAt(-19500, 42500)];

describe('hedgerow cells', () => {
  it.each([...FLANDERS, ...OPEN])('cell %i,%i: every stretch stands on a painted field edge, to half a metre', (ix, iz) => {
    const { bushes } = planHedgeCell(ix, iz, DATE);
    const here = newFieldSample();
    const there = newFieldSample();
    for (const b of bushes) {
      fieldAt(b.x, b.z, here);
      // On the edge, or in the middle of the hedged field's painted band.
      expect(Math.abs(here.edge - b.offset), `stretch at ${b.x.toFixed(1)},${b.z.toFixed(1)}`).toBeLessThan(0.5);
      if (b.offset > 0) expect(here.hedge).toBe(true);
      // And another field lies near. The shader's distance to a Voronoi edge can run at a fifth of the
      // metres across it (by corners), so the painted band, and this, is wider there.
      let other = false;
      for (let k = 0; k < 24 && !other; k++) {
        const a = (k / 24) * Math.PI * 2;
        const r = (b.offset + 0.5) * 5;
        other = !sameField(here, fieldAt(b.x + Math.cos(a) * r, b.z + Math.sin(a) * r, there));
      }
      expect(other, `stretch at ${b.x.toFixed(1)},${b.z.toFixed(1)} is not by an edge`).toBe(true);
    }
  });

  it('is dense in Flanders and sparse on the open fields, as the painted pattern is', () => {
    const count = (cells: (readonly [number, number])[]) => cells.reduce((n, [ix, iz]) => n + planHedgeCell(ix, iz, DATE).bushes.length, 0);
    const flanders = count(FLANDERS);
    const open = count(OPEN);
    expect(flanders).toBeGreaterThan(800);
    expect(flanders).toBeGreaterThan(open * 4);
  });

  it('keeps out of towns, woods, aerodromes, the line, roads and rivers', () => {
    const front = frontOn(DATE);
    const cells: (readonly [number, number])[] = [...FLANDERS, ...OPEN];
    // Across a road out of Poperinghe, by the Lys, and the ground the shader leaves unhedged.
    const road = roadNetwork().find((r) => r.from === 'Poperinghe' || r.to === 'Poperinghe')!;
    const mid = road.points[1];
    cells.push(cellAt(mid.x, mid.z));
    for (const [ix, iz] of cells)
      for (const b of planHedgeCell(ix, iz, DATE).bushes) {
        for (const t of TOWNS_WORLD) expect(Math.hypot(t.x - b.x, t.z - b.z)).toBeGreaterThan(t.radius);
        expect(forestDensityAt(b.x, b.z)).toBeLessThan(0.5);
        expect(aerodromeClearance(b.x, b.z)).toBe(1);
        expect(Math.abs(front.signedDistance(b.x, b.z))).toBeGreaterThan(700);
        expect(front.craterIntensity(b.x, b.z)).toBeLessThanOrEqual(0.2);
        const rq = riverQuery(b.x, b.z, 50);
        if (rq.river) expect(rq.distance).toBeGreaterThan(rq.river.width / 2);
        for (const r of roadNetwork())
          for (let i = 0; i < r.points.length - 1; i++) {
            const p = r.points[i],
              q = r.points[i + 1];
            if (
              Math.min(p.x, q.x) > b.x + 20 ||
              Math.max(p.x, q.x) < b.x - 20 ||
              Math.min(p.z, q.z) > b.z + 20 ||
              Math.max(p.z, q.z) < b.z - 20
            )
              continue;
            const l2 = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
            const t = Math.min(1, Math.max(0, ((b.x - p.x) * (q.x - p.x) + (b.z - p.z) * (q.z - p.z)) / l2));
            expect(Math.hypot(p.x + (q.x - p.x) * t - b.x, p.z + (q.z - p.z) * t - b.z)).toBeGreaterThan(r.width / 2);
          }
      }
  });

  it('keeps off the approaches of an aerodrome in use, beyond its field', () => {
    // St-Pol's long strip has approaches that reach past the 900 m the land use keeps clear: nine stretches stood there.
    const boxes = airfieldKeepOut(DATE);
    const a = AERODROMES.find((x) => x.id === 'st-pol')!;
    const mine = boxes.filter((b) => Math.hypot(b.x - a.x, b.z - a.z) < 1);
    expect(mine.length).toBe(2);
    let near = 0;
    const [ix, iz] = cellAt(a.x, a.z);
    for (let i = -3; i <= 3; i++)
      for (let j = -3; j <= 3; j++)
        for (const h of planHedgeCell(ix + i, iz + j, DATE).bushes) {
          near++;
          for (const b of mine) {
            const u = Math.abs((h.x - b.x) * b.ux + (h.z - b.z) * b.uz),
              v = Math.abs((h.x - b.x) * b.vx + (h.z - b.z) * b.vz);
            expect(u < b.hu && v < b.hv, `hedge at ${h.x.toFixed(0)},${h.z.toFixed(0)}`).toBe(false);
          }
        }
    expect(near).toBeGreaterThan(50);
  });

  it('builds nothing on the front, in a town centre or on an aerodrome', () => {
    const ypres = TOWNS_WORLD.find((t) => t.name === 'Ypres')!;
    // The point of the 1917 line nearest Ypres.
    const line = [...frontOn(DATE).line.points].sort(
      (a, b) => Math.hypot(a.x - ypres.x, a.z - ypres.z) - Math.hypot(b.x - ypres.x, b.z - ypres.z),
    )[0];
    const arras = TOWNS_WORLD.find((t) => t.name === 'Arras')!;
    const aero = AERODROMES[0];
    for (const [x, z] of [
      [line.x, line.z],
      [arras.x, arras.z],
      [aero.x, aero.z],
    ])
      expect(planHedgeCell(...cellAt(x, z), DATE).bushes).toHaveLength(0);
  });

  it('stays within the limits on instances per cell', () => {
    for (const [ix, iz] of [...FLANDERS, ...OPEN]) {
      const cell = buildHedgeCell(ix, iz, DATE, 'summer');
      expect(cell.kinds[0].n).toBeLessThanOrEqual(MAX_BUSHES);
      expect(cell.kinds[1].n + cell.kinds[2].n).toBeLessThanOrEqual(MAX_HEDGE_TREES);
      expect(cell.kinds[0].m.length).toBe(cell.kinds[0].n * 16);
      expect(cell.kinds[0].c.length).toBe(cell.kinds[0].n * 3);
    }
  });

  it('is the same every time, and the seasons change only the colours', () => {
    const [ix, iz] = FLANDERS[0];
    const a = buildHedgeCell(ix, iz, DATE, 'summer');
    const b = buildHedgeCell(ix, iz, DATE, 'summer');
    const w = buildHedgeCell(ix, iz, DATE, 'winter');
    for (let k = 0; k < a.kinds.length; k++) {
      expect(b.kinds[k].m).toEqual(a.kinds[k].m);
      expect(b.kinds[k].c).toEqual(a.kinds[k].c);
      expect(w.kinds[k].m).toEqual(a.kinds[k].m);
    }
    expect(w.kinds[0].c).not.toEqual(a.kinds[0].c);
  });

  it('runs as one hedge: each stretch overlaps the next along the line, with only the gaps and gates between', () => {
    for (const [ix, iz] of FLANDERS) {
      const { bushes } = planHedgeCell(ix, iz, DATE);
      let joined = 0;
      for (const b of bushes) {
        // Another stretch near enough along the line that the two overlap.
        const ax = Math.sin(b.rot),
          az = Math.cos(b.rot);
        const near = bushes.some((o) => {
          if (o === b) return false;
          const dx = o.x - b.x,
            dz = o.z - b.z;
          const along = Math.abs(dx * ax + dz * az),
            across = Math.abs(dx * az - dz * ax);
          return along < (b.len + o.len) / 2 - 0.3 && across < 1.5;
        });
        if (near) joined++;
      }
      expect(joined / bushes.length).toBeGreaterThan(0.85);
      for (const b of bushes) expect(b.len).toBeGreaterThanOrEqual(HEDGE_LEN[0]);
    }
  });

  it("keeps off the tracks from lone farms to the roads, and the farms' own orchard hedges off the roads", () => {
    // Around Poperinghe, where the review found stretches across farm tracks, and on the Ancre, where a farm's
    // orchard hedge reached 4.5 m into a road.
    const seg = (ax: number, az: number, bx: number, bz: number, x: number, z: number) => {
      const l2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l2));
      return Math.hypot(ax + (bx - ax) * t - x, az + (bz - az) * t - z);
    };
    let tracks = 0,
      nearTracks = 0;
    const cells = new Map<string, ReturnType<typeof planHedgeCell>>();
    for (const [x, z] of [
      [-6504, -60606],
      [-6268, -62427],
      [-7441.5, 30859.3],
    ] as const) {
      const p = planTownTile((Math.floor(x / TILE) + 0.5) * TILE, (Math.floor(z / TILE) + 0.5) * TILE, DATE, 14_000);
      for (const s of p.streets.filter((s) => !s.network && !s.paved && s.width === 3)) {
        tracks++;
        for (let i = 0; i < s.pts.length - 1; i++) {
          const a = s.pts[i],
            b = s.pts[i + 1];
          for (const [ix, iz] of [cellAt(a.x, a.z), cellAt(b.x, b.z)]) {
            const k = `${ix},${iz}`;
            if (!cells.has(k)) cells.set(k, planHedgeCell(ix, iz, DATE));
            for (const h of cells.get(k)!.bushes) {
              const dx = (Math.sin(h.rot) * h.len) / 2,
                dz = (Math.cos(h.rot) * h.len) / 2;
              // The nearest point of the stretch's centre line to the track's segment, found by sampling the stretch.
              let d = Infinity;
              for (let t = -1; t <= 1; t += 0.25) d = Math.min(d, seg(a.x, a.z, b.x, b.z, h.x + dx * t, h.z + dz * t));
              if (d < 30) nearTracks++;
              expect(d, `stretch at ${h.x.toFixed(1)},${h.z.toFixed(1)} on a farm track`).toBeGreaterThan(s.width / 2 + 0.5);
            }
          }
        }
      }
      // A lone farm's orchard hedge, like any garden hedge, stays off the network's roads.
      for (const g of p.hedges)
        for (const r of roadNetwork())
          for (let i = 0; i < r.points.length - 1; i++) {
            const a = r.points[i],
              b = r.points[i + 1];
            if (
              Math.min(a.x, b.x) > g.x + 60 ||
              Math.max(a.x, b.x) < g.x - 60 ||
              Math.min(a.z, b.z) > g.z + 60 ||
              Math.max(a.z, b.z) < g.z - 60
            )
              continue;
            const dx = (Math.sin(g.rot) * g.len) / 2,
              dz = (Math.cos(g.rot) * g.len) / 2;
            for (let t = -1; t <= 1; t += 0.125)
              expect(
                seg(a.x, a.z, b.x, b.z, g.x + dx * t, g.z + dz * t),
                `garden hedge at ${g.x.toFixed(1)},${g.z.toFixed(1)}`,
              ).toBeGreaterThan(r.width / 2);
          }
    }
    expect(tracks).toBeGreaterThan(5);
    expect(nearTracks).toBeGreaterThan(20);
  });

  it('lays no stretch twice where two cells meet', () => {
    const [ix, iz] = FLANDERS[0];
    const here = planHedgeCell(ix, iz, DATE).bushes;
    for (const [jx, jz] of [
      [ix + 1, iz],
      [ix, iz + 1],
    ]) {
      const there = planHedgeCell(jx, jz, DATE).bushes;
      const seam = there.filter((b) => here.some((a) => Math.hypot(a.x - b.x, a.z - b.z) < 0.01));
      expect(seam, `cells ${ix},${iz} and ${jx},${jz}`).toHaveLength(0);
    }
  });

  it('keeps trees in a hedge apart', () => {
    for (const [ix, iz] of FLANDERS) {
      const { trees } = planHedgeCell(ix, iz, DATE);
      for (let i = 0; i < trees.length; i++)
        for (let j = i + 1; j < trees.length; j++)
          expect(Math.hypot(trees[i].x - trees[j].x, trees[i].z - trees[j].z)).toBeGreaterThanOrEqual(TREE_SPACING);
    }
  });
});
