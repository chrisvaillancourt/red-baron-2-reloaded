// CPU cost of simulated flights and of the scenery builders, for performance claims about
// src/sim, src/ai, src/game, src/world and the worker builders:
//   node tools/dev/differential-probe.mjs --baseline <base> --candidate . \
//     --scenario tools/dev/scenarios/sim-bench.mjs --timeout-ms 600000
// Each side reports its own timings, so the probe exits 1 ("different") by design; read the
// figures from both observations. Run on an idle machine, a few times, and swap the sides
// once: differences of a few per cent are noise. `state` is the flight's end state; if it
// differs, the two sides flew different fights and their times don't compare.
//
// Input: { scenes?: [name, ...], runs?: 5 }.
const RUNS = 5;
const SECONDS = 90;
const quick = (extra) => ({
  playerAircraft: 'sopwith_camel',
  enemyAircraft: 'fokker_dvii',
  wingmen: 3,
  wingmanSkill: 'regular',
  enemySkill: 'veteran',
  altitudeM: 2000,
  startPosition: 'head-on',
  timeOfDay: 'midday',
  cloudCover: 0.4,
  date: '1918-06-01',
  ...extra,
});
const FLIGHTS = {
  dogfight: quick({ type: 'dogfight', enemyCount: 8 }),
  bombing: quick({ type: 'bombing', playerAircraft: 'dh4', enemyCount: 6, escortCount: 4 }),
  ground: quick({ type: 'ground-attack', enemyCount: 4, cloudCover: 0.2 }),
};
const SCENERY = ['chunks', 'trees', 'towns'];

export default async function simBench({ load, input }) {
  const scenes = input?.scenes ?? [...Object.keys(FLIGHTS), ...SCENERY];
  const runs = input?.runs ?? RUNS;
  const unknown = scenes.filter((s) => !FLIGHTS[s] && !SCENERY.includes(s));
  if (unknown.length) throw new Error(`unknown scene ${unknown.join(', ')}`);
  const out = { node: process.version };

  /** One warm-up pass, then best and median milliseconds per unit. */
  const time = (units, pass) => {
    const ms = [];
    for (let r = 0; r <= runs; r++) {
      const t0 = performance.now();
      pass();
      if (r) ms.push((performance.now() - t0) / units);
    }
    ms.sort((a, b) => a - b);
    return { best: +ms[0].toFixed(3), median: +ms[ms.length >> 1].toFixed(3) };
  };

  if (scenes.some((s) => FLIGHTS[s])) {
    const { buildQuickMission } = await load('src/campaign/quickMission.ts');
    const { SimCore } = await load('src/game/simCore.ts');
    const { headlessModules } = await load('src/game/autoplay.ts');
    const { DEFAULT_SETTINGS } = await load('src/core/settings.ts');
    for (const name of scenes.filter((s) => FLIGHTS[s])) {
      let state = '';
      const msPerSimSecond = time(SECONDS, () => {
        const core = new SimCore(headlessModules, buildQuickMission(FLIGHTS[name], 7000), () => DEFAULT_SETTINGS.realism, {
          aiPlayer: true,
        });
        for (let i = 0; i < SECONDS * 120; i++) core.step(1 / 120);
        const { x, y, z } = core.world.player.state.position;
        state = `${core.world.aircraft.length} aircraft, player at ${x} ${y} ${z}`;
        core.dispose();
      });
      out[name] = { msPerSimSecond, state };
    }
  }

  if (scenes.some((s) => SCENERY.includes(s))) {
    const { latLonToWorld } = await load('src/core/geo.ts');
    const { craterGridsForDate } = await load('src/world/frontline.ts');
    const { buildChunk } = await load('src/render/terrain/chunkBuilder.ts');
    const { buildTreeCell, CELL } = await load('src/render/treeCells.ts');
    const { buildTownTile, TILE } = await load('src/render/townTiles.ts');
    const date = '1917-06-01';
    craterGridsForDate(date);
    // Ypres, Lens, Amiens, the coast, Lille.
    const places = [
      [50.851, 2.885],
      [50.43, 2.83],
      [49.894, 2.3],
      [51.05, 2.4],
      [50.629, 3.057],
    ].map(([lat, lon]) => latLonToWorld(lat, lon));
    const builders = {
      chunks: ({ x, z }) =>
        [1024, 4096, 16_384].forEach((size, id) =>
          buildChunk({ id, cx: (Math.floor(x / size) + 0.5) * size, cz: (Math.floor(z / size) + 0.5) * size, size, date }),
        ),
      trees: ({ x, z }) => [0, 5, 9].forEach((i) => buildTreeCell(Math.floor(x / CELL) + i, Math.floor(z / CELL), date, 'summer', 1)),
      towns: ({ x, z }) => buildTownTile((Math.floor(x / TILE) + 0.5) * TILE, (Math.floor(z / TILE) + 0.5) * TILE, date, 14_000),
    };
    const each = { chunks: 3, trees: 3, towns: 1 };
    for (const name of scenes.filter((s) => SCENERY.includes(s)))
      out[name] = { msEach: time(places.length * each[name], () => places.forEach(builders[name])) };
  }
  return out;
}
