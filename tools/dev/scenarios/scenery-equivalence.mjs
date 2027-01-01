// Scenery equivalence for refactor-only changes in src/world and in the pure builders the
// workers run (terrain chunks, tree cells, town tiles). world-equivalence records about a
// hundred points in full; this one keeps digests, bit for bit, of some 30,000 samples across the
// sector and of what the builders make at chosen places, so a change in the last bit of one
// height there shows.
//
// Input: { parts?: ['queries', 'network', 'chunks', 'trees', 'towns'] } (default all).
// Each digest covers one row, chunk, cell or tile, so the first differing path names it.
// Coverage (F-115): queries must meet woods, towns, rivers, coast, craters and both sides of
// the line; builders must meet coast, battlefield, woods and towns, and place every kind of
// tree and every kind of building.
import { createHash } from 'node:crypto';
import { requireCoverage } from './coverage.mjs';

const PARTS = ['queries', 'network', 'chunks', 'trees', 'towns'];
const DATES = ['1915-10-01', '1916-09-01', '1917-06-01', '1918-04-10'];
const BOUNDS = { x0: -65_000, x1: 78_000, z0: -90_000, z1: 78_000 };

/** Digest of numbers as raw float64 bits: tells -0 from 0 and catches one-ulp drift. */
const digest = (numbers) => createHash('sha256').update(new Float64Array(numbers)).digest('hex').slice(0, 16);

export default async function sceneryEquivalence({ load, input }) {
  const parts = input?.parts ?? PARTS;
  if (!Array.isArray(parts) || !parts.length || parts.some((p) => !PARTS.includes(p)))
    throw new Error(`parts must be some of ${PARTS.join(', ')}`);
  const terrain = await load('src/world/terrain.ts');
  const front = await load('src/world/frontline.ts');
  const land = await load('src/world/landuse.ts');
  const roads = await load('src/world/roads.ts');
  const { latLonToWorld } = await load('src/core/geo.ts');
  const { AERODROMES } = await load('src/data/aerodromes.ts');
  const out = {};
  const scopes = {};

  if (parts.includes('queries')) {
    const STEP = 1777; // Prime metres, so samples don't fall on the cells and grids they test.
    const counts = { samples: 0, wood: 0, town: 0, river: 0, sea: 0, cratered: 0, allied: 0, central: 0 };
    out.queries = DATES.map((date) => {
      const rows = [];
      for (let z = BOUNDS.z0; z <= BOUNDS.z1; z += STEP) {
        const row = [];
        for (let x = BOUNDS.x0; x <= BOUNDS.x1; x += STEP) {
          const n = terrain.terrainNormalAt(x, z);
          const r = terrain.riverQuery(x, z);
          const w = land.landWeights(x, z, date);
          const wood = land.forestDensityAt(x, z);
          const town = land.townDensityAt(x, z);
          const coast = terrain.coastDistance(x, z);
          const crater = front.craterIntensityAt(x, z, date);
          const side = front.sideOfFrontAt(x, z, date);
          row.push(
            terrain.terrainHeightAt(x, z),
            n.x,
            n.y,
            n.z,
            r.distance,
            r.floor,
            r.river?.width ?? -1,
            coast,
            wood,
            town,
            land.aerodromeClearance(x, z),
            front.signedDistanceToFront(x, z, date),
            crater,
            front.battleFreshnessAt(x, z, date),
            ...Object.keys(w)
              .sort()
              .map((k) => +w[k]),
            side === 'allied' ? 1 : 0,
          );
          row.push(...[...land.landUseAt(x, z, date)].map((c) => c.charCodeAt(0)));
          counts.samples++;
          counts.wood += +(wood > 0.25);
          counts.town += +(town > 0.1);
          counts.river += +(r.distance < 500);
          counts.sea += +(coast <= 0);
          counts.cratered += +(crater > 0.2);
          counts[side]++;
        }
        rows.push(digest(row));
      }
      const line = front.frontLineAt(date);
      return { date, line: digest(line.points.flatMap((p) => [p.x, p.z])), rows };
    });
    // Floors here and below are near half the counts of 2026-12-30 or lower (30,780 samples, 124 of them in towns).
    scopes.queries = {
      counts,
      minimums: { samples: 15_000, wood: 3000, town: 60, river: 500, sea: 300, cratered: 1000, allied: 5000, central: 5000 },
    };
  }

  if (parts.includes('network')) {
    const network = roads.roadNetwork();
    const rivers = terrain.riverPolylines();
    const grids = DATES.map((date) => front.craterGridsForDate(date));
    out.network = {
      roads: network.map((r) => digest([+!!r.major, r.width, ...r.points.flatMap((p) => [p.x, p.z])])),
      rivers: rivers.map((r) => ({ name: r.name, digest: digest([r.width, ...r.points.flatMap((p) => [p.x, p.z]), ...r.floor]) })),
      craters: grids.map((g, i) => ({ date: DATES[i], grid: g ? digest(g[0]) : null, fresh: g ? digest(g[1]) : null })),
    };
    scopes.network = {
      counts: { roads: network.length, rivers: rivers.length, grids: grids.filter(Boolean).length },
      minimums: { roads: 50, rivers: 5, grids: 3 },
    };
  }

  // Ypres, Lens, Amiens, the Channel coast, Lille, Albert, Cambrai: front, hills, coast, city, rear.
  const places = [
    [50.851, 2.885],
    [50.43, 2.83],
    [49.894, 2.3],
    [51.05, 2.4],
    [50.629, 3.057],
    [50.0, 2.65],
    [50.176, 3.235],
  ].map(([lat, lon]) => latLonToWorld(lat, lon));

  if (parts.includes('chunks')) {
    const { buildChunk, buildChunkIndices } = await load('src/render/terrain/chunkBuilder.ts');
    const counts = { chunks: 0, beach: 0, battlefield: 0, wood: 0, town: 0 };
    const chunks = [];
    for (const [k, date] of DATES.entries())
      for (const { x, z } of places)
        for (const size of [1024, 4096, 16_384, 65_536]) {
          if (size > 4096 && k % 2) continue;
          const cx = (Math.floor(x / size) + 0.5) * size;
          const cz = (Math.floor(z / size) + 0.5) * size;
          const c = buildChunk({ id: chunks.length, cx, cz, size, date });
          chunks.push({
            at: `${cx},${cz}/${size}`,
            date,
            digest: digest([c.id, c.minY, c.maxY, ...c.positions, ...c.normals, ...c.land, ...c.front]),
          });
          const some = (offset, over) => c.land.some((v, i) => i % 4 === offset && v > over);
          counts.chunks++;
          counts.wood += +some(0, 0.25);
          counts.town += +some(1, 0.1);
          counts.battlefield += +some(2, 0.2);
          counts.beach += +some(3, 0.2);
        }
    out.chunks = { indices: digest(buildChunkIndices()), chunks };
    scopes.chunks = { counts, minimums: { chunks: 50, beach: 5, battlefield: 15, wood: 15, town: 15 } };
  }

  if (parts.includes('trees')) {
    const { buildTreeCell, CELL } = await load('src/render/treeCells.ts');
    const counts = { cells: 0, broad: 0, poplar: 0, stump: 0 };
    const seasons = ['autumn', 'summer', 'spring', 'winter'];
    const cells = [];
    for (const [k, date] of DATES.entries())
      for (const { x, z } of places)
        for (let j = -4; j <= 4; j += 2)
          for (let i = -4; i <= 4; i += 2) {
            const ix = Math.floor(x / CELL) + i * 3;
            const iz = Math.floor(z / CELL) + j * 3;
            const cell = buildTreeCell(ix, iz, date, seasons[k], k % 2 ? 1 : 0.5);
            cells.push({ key: cell.key, date, digest: digest([cell.cx, cell.cz, ...cell.kinds.flatMap((t) => [t.n, ...t.m, ...t.c])]) });
            counts.cells++;
            counts.broad += cell.kinds[0].n;
            counts.poplar += cell.kinds[1].n;
            counts.stump += cell.kinds[2].n;
          }
    out.trees = cells;
    scopes.trees = { counts, minimums: { cells: 500, broad: 50_000, poplar: 1500, stump: 5000 } };
  }

  if (parts.includes('towns')) {
    const { buildTownTile, TILE } = await load('src/render/townTiles.ts');
    const counts = { tiles: 0, walls: 0, ruins: 0, churches: 0, ruinedChurches: 0 };
    const tiles = [];
    const near = [...places, ...AERODROMES.slice(0, 6)];
    for (const [k, date] of DATES.entries())
      for (const { x, z } of near) {
        const cx = (Math.floor(x / TILE) + 0.5) * TILE;
        const cz = (Math.floor(z / TILE) + 0.5) * TILE;
        const tile = buildTownTile(cx, cz, date, k % 2 ? 9000 : 14_000);
        tiles.push({
          at: `${cx},${cz}`,
          date,
          digest: digest(
            Object.keys(tile)
              .sort()
              .flatMap((s) => [tile[s].n, ...tile[s].m, ...(tile[s].c ?? [])]),
          ),
        });
        counts.tiles++;
        for (const s of ['walls', 'ruins', 'churches', 'ruinedChurches']) counts[s] += tile[s].n;
      }
    out.towns = tiles;
    scopes.towns = { counts, minimums: { tiles: 40, walls: 50_000, ruins: 4000, churches: 15, ruinedChurches: 10 } };
  }

  return { schema: 'scenery-equivalence/1', ...out, tally: requireCoverage('scenery-equivalence', scopes) };
}
