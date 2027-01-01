import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeCounts, judgeFlight, parseView, summarizeFlight } from '../playtest/perf-summary.mjs';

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
