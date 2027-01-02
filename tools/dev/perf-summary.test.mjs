import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VIEWS } from '../playtest/perf-page.mjs';
import {
  AGAIN,
  blindProbe,
  differs,
  formatLayers,
  judgeCounts,
  judgeFlight,
  judgeLoading,
  layerRows,
  parseOptions,
  parseView,
  partialDrawing,
  quantile,
  summarizeFlight,
  summarizeTimes,
} from '../playtest/perf-summary.mjs';

const MB = 1024 * 1024;
/** 60 Hz frames of 2 ms work, allocating 0.5 MB each. */
const steady = (n) => Array.from({ length: n }, (_, i) => ({ t: i * 16, gap: 16, work: 2, heap: (100 + i * 0.5) * MB, shaders: [] }));
const LIMITS = { longestFrameMs: 20, pausesPerMinute: 2, droppedPerMinute: 2, shaderCompiles: 0, allocMBPerSecond: 60 };

test('finds a pause that a 60 Hz frame interval hides', () => {
  const frames = steady(626);
  frames[300].work = 12; // still inside a 16 ms interval
  const s = summarizeFlight(frames);
  assert.equal(s.longestFrameMs, 12);
  assert.equal(s.pauses.length, 1);
  assert.equal(s.pauses[0].t, 300 * 16);
  assert.deepEqual(s.late, []);
});

test('spreads the time the game spent painting the ground, when it reports one', () => {
  const frames = steady(300);
  assert.equal(summarizeFlight(frames).paintMs, undefined);
  frames.forEach((f, i) => (f.paint = i === 50 ? 2.345 : 0.1));
  assert.deepEqual(summarizeFlight(frames).paintMs, { p50: 0.1, p99: 0.1, max: 2.35 });
});

test('finds a gap whose cause is outside the frame callback', () => {
  const frames = steady(626);
  frames[200].gap = 83;
  const s = summarizeFlight(frames);
  assert.deepEqual(s.late, [{ t: 3200, ms: 83 }]);
  assert.equal(s.pauses.length, 0);
  assert.match(judgeFlight(s, LIMITS, 10).join(), /6 gaps over 25 ms a minute/);
});

test('gives the frame rate as a flight report does: typical, and at the slow end', () => {
  const frames = steady(626);
  for (let i = 0; i < 60; i++) frames[10 * i + 5].gap = 32;
  assert.deepEqual(summarizeFlight(frames).fps, { p50: 62.5, p95: 31.3 });
  const start = steady(3);
  start[0].gap = 0; // the first frame follows nothing, so its gap says nothing
  start[2].gap = 32;
  assert.equal(summarizeFlight(start).fps.p50, 31.3);
});

test('reads a window size and pixel ratio, and refuses what is not one', () => {
  assert.deepEqual(parseView('1512x860', '1.5'), { width: 1512, height: 860, pixelRatio: 1.5 });
  for (const [size, ratio] of [
    ['1512', '1'],
    ['1512x', '1'],
    ['0x860', '1'],
    ['1512x860px', '1'],
    ['1512x860', '0'],
    ['1512x860', 'x'],
    ['1512x860', ''],
  ]) {
    assert.equal(parseView(size, ratio), null, `${size} at ${ratio}`);
  }
});

test('counts allocation from heap growth only, and collections from the drops', () => {
  const frames = steady(626); // 10 s
  for (let i = 400; i < frames.length; i++) frames[i].heap -= 150 * MB;
  const s = summarizeFlight(frames);
  assert.equal(s.collections, 1);
  assert.ok(Math.abs(s.allocMBPerSecond - 31.2) < 0.3, `${s.allocMBPerSecond}`);
});

test('allows for the garbage of extra frames on a faster screen, but not on a slower one', () => {
  const flight = (hz, mbPerFrame) =>
    summarizeFlight(
      Array.from({ length: hz * 10 + 1 }, (_, i) => ({
        t: (i * 1000) / hz,
        gap: 1000 / hz,
        work: 2,
        heap: (100 + i * mbPerFrame) * MB,
        shaders: [],
      })),
    );
  assert.deepEqual(judgeFlight(flight(120, 0.6), LIMITS, 10), []); // 72 MB/s
  assert.match(judgeFlight(flight(120, 0.75), LIMITS, 10).join(), /90 MB\/s allocated, limit 75/);
  assert.match(judgeFlight(flight(30, 2.5), LIMITS, 10).join(), /75 MB\/s allocated, limit 60/);
});

test('lists pipelines made in the background apart, and never fails on them', () => {
  const frames = steady(626);
  frames[100].asyncShaders = ['renderPipeline_Smoke_3'];
  const s = summarizeFlight(frames);
  assert.deepEqual(s.asyncShaders, [{ t: 1600, name: 'renderPipeline_Smoke_3' }]);
  assert.deepEqual(s.shaders, []);
  assert.deepEqual(judgeFlight(s, LIMITS, 10), []);
  frames[100].shaders = ['renderPipeline_Smoke_4'];
  assert.match(judgeFlight(summarizeFlight(frames), LIMITS, 10).join(), /1 shaders compiled in flight.*Smoke_4/);
});

test('names a shader compiled in flight and the pause it caused', () => {
  const frames = steady(626);
  frames[100].shaders = ['SmokeMaterial'];
  frames[100].work = 80;
  const s = summarizeFlight(frames);
  assert.deepEqual(s.shaders, [{ t: 1600, name: 'SmokeMaterial' }]);
  assert.deepEqual(s.pauses[0].shaders, ['SmokeMaterial']);
  const failures = judgeFlight(s, LIMITS, 10);
  assert.equal(failures.length, 3); // longest frame, pauses per minute (1 in 10 s), shader
  assert.match(failures.join('\n'), /SmokeMaterial/);
});

test('a steady flight passes, and a flight that ended early never does', () => {
  assert.deepEqual(judgeFlight(summarizeFlight(steady(626)), LIMITS, 10), []);
  assert.throws(() => judgeFlight(summarizeFlight(steady(200)), LIMITS, 10), /ended early/);
  assert.throws(() => summarizeFlight([]), /no frames/);
  assert.throws(() => judgeFlight(summarizeFlight(steady(626)), {}, 10), /No flight limit/);
});

test('counts fail over their limit, and a missing view or limit is an error', () => {
  const limits = { cockpit: { drawCalls: 100, triangles: 1000 } };
  assert.deepEqual(judgeCounts({ cockpit: { drawCalls: 100, triangles: 900 } }, limits), []);
  assert.deepEqual(judgeCounts({ cockpit: { drawCalls: 101, triangles: 900 } }, limits), ['cockpit: 101 drawCalls, limit 100']);
  assert.match(judgeCounts({ cockpit: { drawCalls: 0, triangles: 900 } }, limits).join(), /only 0 drawCalls/);
  assert.throws(() => judgeCounts({}, limits), /cockpit/);
  assert.throws(() => judgeCounts({ cockpit: { drawCalls: 1, triangles: 1 }, chase: { drawCalls: 1, triangles: 1 } }, limits), /chase/);
});

test('takes medians and quartiles between samples, in any order', () => {
  assert.equal(quantile([3, 1, 2], 0.5), 2);
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2.5);
  assert.deepEqual(summarizeTimes([5, 1, 2, 3, 4]), { ms: 3, low: 2, high: 4 });
  assert.throws(() => quantile([], 0.5), /Nothing/);
});

test('a median stays with the batches when one is far off', () => {
  // One batch caught a collection or another program: the median, unlike a mean (21.6), ignores it.
  assert.deepEqual(summarizeTimes([4.1, 4, 100, 4.2, 4]), { ms: 4.1, low: 4, high: 4.2 });
  assert.equal(quantile([4, 4, 4.2, 90], 0.5), 4.1);
  assert.equal(summarizeTimes([0.5, 4, 4.1, 4.2, 4.3]).ms, 4.1);
});

test('trusts a difference only when the two spreads do not overlap', () => {
  const t = (ms, half) => ({ ms, low: ms - half, high: ms + half });
  assert.equal(differs(t(4.4, 0.02), t(4.3, 0.02)), true);
  assert.equal(differs(t(4.3, 0.02), t(4.4, 0.02)), true);
  assert.equal(differs(t(4.4, 0.06), t(4.35, 0.02)), false);
});

/** Timings spread evenly ±0.02 around `ms`, as batches would give. */
const around = (ms) => [ms - 0.02, ms - 0.01, ms, ms + 0.01, ms + 0.02];
const variant = (full, tiny, main, drawCalls = 600, triangles = 1e6) => ({
  full: around(full),
  tiny: around(tiny),
  mainMs: around(main),
  counts: { drawCalls, triangles },
});

test('says what leaving each part out saves, and which savings are noise', () => {
  const rows = layerRows({
    everything: variant(4.4, 1.5, 1.8),
    ground: variant(1.7, 1.1, 1.5, 500, 8e5),
    effects: variant(4.39, 1.5, 1.8),
    [AGAIN]: variant(4.4, 1.5, 1.8),
    aircraft: variant(4.9, 1.4, 1.1, 220),
  });
  assert.deepEqual(
    rows.map((r) => r.part),
    ['everything', AGAIN, 'ground', 'effects', 'aircraft'],
  );
  assert.deepEqual(rows[0].full, { ms: 4.4, spread: 0.02 });
  assert.deepEqual(rows[1].full, { ms: 4.4, spread: 0.02, saves: 0, trusted: false, floor: 0, apart: false });
  assert.deepEqual(rows[2].full, { ms: 1.7, spread: 0.02, saves: 2.7, trusted: true });
  assert.equal(rows[2].drawCalls, 500);
  assert.equal(rows[3].full.trusted, false); // 0.01 inside the noise
  // A part that hides others (the cockpit hides the ground) can cost less than what it covers.
  assert.deepEqual(rows[4].full, { ms: 4.9, spread: 0.02, saves: -0.5, trusted: true });
  assert.deepEqual(rows[4].main, { ms: 1.1, spread: 0.02, saves: 0.7, trusted: true });
  assert.throws(() => layerRows({ ground: variant(1, 1, 1) }), /everything/);
  assert.throws(() => layerRows({ everything: variant(1, 1, 1), ground: variant(1, 1, 1) }), /everything again/);
});

test('a saving clear of the spreads is still noise when it is under twice the floor', () => {
  // The two identical drawings came out 0.06 apart: a part that saves 0.1 can't be told from none.
  const rows = layerRows({
    everything: variant(4.4, 1.5, 1.8),
    [AGAIN]: variant(4.34, 1.5, 1.8),
    effects: variant(4.3, 1.5, 1.8),
    clouds: variant(4.2, 1.5, 1.8),
  });
  const row = (part) => rows.find((r) => r.part === part);
  assert.equal(row(AGAIN).full.floor, 0.06);
  assert.equal(row(AGAIN).full.apart, true);
  assert.deepEqual(row('effects').full, { ms: 4.3, spread: 0.02, saves: 0.1, trusted: false });
  assert.equal(row('clouds').full.trusted, true); // 0.2, over twice the floor
  const lines = formatLayers({ name: 'low', graphics: 'high', drawn: '2268x1290', slow: 1 }, rows);
  assert.match(
    lines.find((l) => l.startsWith('effects')),
    /0\.10\?/,
  );
  assert.match(
    lines.find((l) => l.startsWith('clouds')),
    /0\.20 /,
  );
  assert.match(
    lines.find((l) => l.startsWith('floor')),
    /^floor\s+0\.06\s+0\.00\s+0\.00$/,
  );
  assert.match(lines.join('\n'), /two identical drawings came out further apart than their spreads \(full\)/);
});

test('prints a row for each part, marks untrusted savings and warns of a wide spread', () => {
  const quiet = layerRows({ everything: variant(4.4, 1.5, 1.8), [AGAIN]: variant(4.41, 1.5, 1.8), effects: variant(4.39, 1.5, 1.8) });
  const lines = formatLayers({ name: 'woods', graphics: 'high', drawn: '2268x1290', slow: 1 }, quiet);
  assert.match(lines[0], /^woods: high, 2268x1290 pixels; 4.4 ms a drawing, 600 draw calls, 1,000,000 triangles$/);
  assert.match(lines[3], /^nothing, again\s+4\.41\s+0\.02\s+-0\.01 /);
  assert.match(
    lines.find((l) => l.startsWith('effects')),
    /0\.01\?/,
  );
  assert.match(
    lines.find((l) => l.startsWith('floor')),
    /0\.01/,
  );
  assert.ok(!lines.some((l) => /WARNING/.test(l)));
  const noisy = layerRows({
    everything: { ...variant(4, 1.5, 1.8), full: [3.5, 3.7, 4, 4.3, 4.5] },
    [AGAIN]: variant(4, 1.5, 1.8),
    effects: variant(4, 1.5, 1.8),
  });
  const warned = formatLayers({ name: 'fight', graphics: 'low', drawn: '1512x860', slow: 6, isolated: false }, noisy);
  assert.match(warned[0], /main thread slowed 6x/);
  assert.match(warned.join('\n'), /spread of the whole is 15% of its median/);
  assert.match(warned.join('\n'), /clock reads only to 0.1 ms/);
});

test('a burst that skips part of the scene is caught against a game frame', () => {
  const frame = { drawCalls: 605, triangles: 1076482 };
  assert.equal(partialDrawing({ ...frame }, frame), null);
  // WebGPU without its frame advanced: the shadow map drawn once, not for every drawing.
  assert.match(partialDrawing({ drawCalls: 485, triangles: 1046782 }, frame) ?? '', /485 draw calls .* 605 .*do not draw the whole scene/);
  assert.match(partialDrawing({ drawCalls: 605, triangles: 1000 }, frame) ?? '', /1000 triangles/);
});

test('a graphics probe that saw no device or no shader while loading is blind', () => {
  const seen = (ever, shadersBuilt) => ({ devices: { ever }, shadersBuilt });
  assert.equal(blindProbe(seen(1, 40), 2), null);
  assert.match(blindProbe(seen(0, 40), 2) ?? '', /blind \(0 devices, 38 shaders while loading\)/);
  // Every shader it saw was built after loading: it missed the loading screen's.
  assert.match(blindProbe(seen(1, 2), 2) ?? '', /blind \(1 devices, 0 shaders while loading\)/);
});

test('fills in each mode defaults and refuses options for another mode', () => {
  const flight = parseOptions('flight', {}, VIEWS);
  assert.deepEqual(flight.view, { width: 1280, height: 720, pixelRatio: 1 });
  assert.equal(flight.seconds, 60);
  assert.equal(flight.runs, 2);
  assert.equal(flight.graphics, 'high');
  const layers = parseOptions('layers', {}, VIEWS);
  assert.deepEqual(layers.view, { width: 1512, height: 860, pixelRatio: 1.5 });
  assert.deepEqual(layers.views, VIEWS);
  assert.equal(layers.slow, 1);
  assert.ok(VIEWS.includes('woods'));
  const picked = parseOptions('layers', { views: 'woods, low', slow: '6', graphics: 'low', 'pixel-ratio': '2' }, VIEWS);
  assert.deepEqual(picked.views, ['woods', 'low']);
  assert.equal(picked.slow, 6);
  assert.deepEqual(picked.view, { width: 1512, height: 860, pixelRatio: 2 });
  assert.deepEqual(parseOptions('counts', { update: true }, VIEWS).view, { width: 1280, height: 720, pixelRatio: 1 });
  for (const [mode, o, why] of [
    ['cruise', {}, /unknown mode/],
    [undefined, {}, /unknown mode/],
    ['counts', { size: '1512x860' }, /--size is for flight and layers/],
    ['layers', { update: true }, /--update is for counts/],
    ['counts', { views: 'low' }, /--views is for layers/],
    ['flight', { slow: '6' }, /--slow is for layers/],
    ['layers', { trace: 'x' }, /--trace is for flight/],
    ['layers', { views: 'woods,woods' }, /each once/],
    ['layers', { views: 'forest' }, /--views takes/],
    ['layers', { views: '' }, /--views takes/],
    ['layers', { slow: '0.5' }, /--slow/],
    ['layers', { slow: '20.5' }, /--slow must be from 1 to 20/],
    ['counts', { size: '1280x720', 'pixel-ratio': '2' }, /--pixel-ratio is for flight and layers/],
    ['layers', { seconds: '30' }, /--seconds is for flight/],
    ['layers', { graphics: 'epic' }, /--graphics/],
    ['counts', { renderer: 'webgl2' }, /--renderer must be webgpu or webgl/],
    ['layers', { ground: 'flat' }, /--ground must be computed or painted/],
    ['flight', { seconds: '2' }, /--seconds/],
    ['flight', { runs: '1.5' }, /--runs/],
    ['layers', { size: '1512' }, /--size/],
  ]) {
    assert.match(parseOptions(mode, o, VIEWS).error ?? '', why, `${mode} ${JSON.stringify(o)}`);
  }
  assert.equal(parseOptions('flight', { headed: false }, VIEWS).error, undefined);
  assert.equal(parseOptions('layers', { slow: '20' }, VIEWS).slow, 20);
  assert.equal(parseOptions('flight', {}, VIEWS).renderer, undefined);
  for (const mode of ['flight', 'counts', 'layers']) assert.equal(parseOptions(mode, { renderer: 'webgl' }, VIEWS).renderer, 'webgl');
  for (const mode of ['flight', 'counts', 'layers']) assert.equal(parseOptions(mode, { ground: 'computed' }, VIEWS).ground, 'computed');
  // Counts has always ignored these, and scripts may still pass them.
  const counts = parseOptions('counts', { seconds: '30', runs: '1', size: '1280x720', 'pixel-ratio': '1' }, VIEWS);
  assert.equal(counts.error, undefined);
  assert.deepEqual(counts.view, { width: 1280, height: 720, pixelRatio: 1 });
});

test('loading may make only so many pipelines the blocking way, and names them', () => {
  const made = (blocking, parallel) => [
    ...Array.from({ length: blocking }, (_, i) => ({ name: `renderPipeline_Wood_${i}`, blocking: true })),
    ...Array.from({ length: parallel }, (_, i) => ({ name: `renderPipeline_Cloth_${i}`, blocking: false })),
  ];
  assert.equal(judgeLoading(made(6, 60), 6), null);
  assert.equal(
    judgeLoading(made(8, 60), 6),
    '8 pipelines made the blocking way while loading (at most 6): renderPipeline_Wood_0, renderPipeline_Wood_1, renderPipeline_Wood_2, renderPipeline_Wood_3, renderPipeline_Wood_4, renderPipeline_Wood_5, renderPipeline_Wood_6, renderPipeline_Wood_7',
  );
  // A probe that saw nothing made in parallel saw no warm-up: that can't pass.
  assert.match(judgeLoading(made(0, 0), 6) ?? '', /none in parallel/);
});
