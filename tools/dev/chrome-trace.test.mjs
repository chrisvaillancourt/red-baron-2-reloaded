import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { busyThreads, readTrace, START_MARK } from '../playtest/chrome-trace.mjs';

const MS = 1000; // trace times are in microseconds
const START = 5_000_000;
const [GAME, GPU, WORKER] = [
  { pid: 1, tid: 1 },
  { pid: 2, tid: 1 },
  { pid: 1, tid: 2 },
];
const named = (thread, process, name) => [
  { ph: 'M', name: 'process_name', pid: thread.pid, tid: 0, args: { name: process } },
  { ph: 'M', name: 'thread_name', ...thread, args: { name } },
];
/** A task `at` ms into the measurement, `ms` long, using the processor for `cpu` ms of it. */
const task = (thread, name, at, ms, { cpu = ms, cat = 'toplevel', args = {} } = {}) => ({
  ph: 'X',
  name,
  cat,
  ...thread,
  ts: START + at * MS,
  dur: ms * MS,
  tdur: cpu * MS,
  args,
});
const trace = (...events) => [
  ...named(GAME, 'Renderer', 'CrRendererMain'),
  ...named(GPU, 'GPU Process', 'CrGpuMain'),
  ...named(WORKER, 'Renderer', 'DedicatedWorker thread'),
  { ph: 'I', name: START_MARK, cat: 'blink.user_timing', ...GAME, ts: START },
  ...events,
];
/** Chrome's own layout: one event a line, with its metadata after the last event on the same line. */
const written = (events) =>
  gzipSync(`{"traceEvents":[\n${events.map((e) => JSON.stringify(e)).join(',\n')}],"metadata":{"os-name":"Mac"}}`);
const GAP = { t: 300, ms: 100 }; // no frame from 200 to 300 ms

test('names the work that filled the gap, down to the game function', () => {
  const [first, ...rest] = busyThreads(
    trace(
      task(GAME, 'RunTask', 205, 90),
      task(GAME, 'HandlePostMessage', 206, 88),
      task(GAME, 'FunctionCall', 206, 87, {
        cat: 'devtools.timeline',
        args: { data: { functionName: 'onTile', url: 'http://127.0.0.1:5000/src/render/towns.ts?t=1', lineNumber: 183 } },
      }),
      task(GAME, 'v8.callFunction', 206, 10, { cat: 'v8' }),
      task(GPU, 'RunTask', 210, 4),
      task(GAME, 'RunTask', 301, 3),
    ),
    GAP,
  );
  assert.equal(first.thread, 'Renderer CrRendererMain');
  assert.equal(first.busyMs, 90); // nested events are not counted twice
  assert.deepEqual(first.longest, { at: 205, ms: 90, cpuMs: 90, what: 'RunTask > HandlePostMessage > FunctionCall onTile towns.ts:183' });
  assert.deepEqual(
    rest.map((r) => [r.thread, r.busyMs]),
    [['GPU Process CrGpuMain', 4]],
  );
});

test('tells a thread that was waiting from one that was working', () => {
  const [gpu] = busyThreads(trace(task(GPU, 'RunTask', 200, 100, { cpu: 1 })), GAP);
  assert.equal(gpu.longest.ms, 100);
  assert.equal(gpu.longest.cpuMs, 1);
});

test('counts only the part of a task inside the gap, but reports its full length', () => {
  const [worker] = busyThreads(trace(task(WORKER, 'RunTask', 150, 70), task(WORKER, 'RunTask', 295, 90)), GAP);
  assert.equal(worker.busyMs, 25);
  assert.equal(worker.longest.ms, 70);
});

test('compares each thread with its average over the flight', () => {
  const steady = Array.from({ length: 10 }, (_, i) => task(GPU, 'RunTask', i * 100, 40)); // 1 s, 40% busy
  const [gpu] = busyThreads(trace(...steady, task(GAME, 'RunTask', 999, 1)), GAP);
  assert.equal(gpu.busyMs, 40);
  assert.equal(gpu.usualMs, 40);
});

test('an idle browser gives no threads, and a trace that does not cover the gap is an error', () => {
  assert.deepEqual(busyThreads(trace(task(GAME, 'RunTask', 10, 3), task(GAME, 'RunTask', 400, 3)), GAP), []);
  assert.throws(() => busyThreads(trace(task(GAME, 'RunTask', 10, 3)), GAP), /ends before the gap/);
  assert.throws(() => busyThreads([task(GAME, 'RunTask', 400, 3)], GAP), /perf-check-start/);
});

test('reads what Chrome writes, keeping only what the analysis uses', () => {
  const events = trace(task(GPU, 'RunTask', 200, 100));
  const flow = { ph: 's', name: 'CommandBuffer::Flush', cat: 'gpu', ...GPU, ts: START, id: 1 };
  assert.deepEqual(readTrace(written([flow, ...events, flow])), events);
  assert.deepEqual(readTrace(written(events)), events); // the last event is one it keeps
  assert.throws(() => readTrace(gzipSync('{"traceEvents":[]}')), /no events/);
});
