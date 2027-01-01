import assert from 'node:assert/strict';
import { test } from 'node:test';
import SlowestTests from '../playtest/slowest-tests.mjs';

/** What the reporter prints after a run of these tests, each [file, title, seconds, status]. */
function report(tests, { shard = null, github = false } = {}) {
  const lines = [];
  const reporter = new SlowestTests({ github, print: (line) => lines.push(line) });
  reporter.onBegin({ shard });
  for (const [file, title, seconds, status = 'passed'] of tests) {
    reporter.onTestEnd({ titlePath: () => ['', 'chrome', file, title] }, { duration: seconds * 1000, status });
  }
  reporter.onEnd({ duration: 300_400 });
  return lines;
}

test('lists the five slowest tests, slowest first, under the total', () => {
  const tests = [3, 90, 12, 41, 7, 60, 1].map((s) => ['a.spec.ts', `takes ${s}`, s]);
  assert.deepEqual(report(tests), [
    [
      '',
      'This run took 300 s for 7 tests. Slowest:',
      '   90 s  a.spec.ts › takes 90',
      '   60 s  a.spec.ts › takes 60',
      '   41 s  a.spec.ts › takes 41',
      '   12 s  a.spec.ts › takes 12',
      '    7 s  a.spec.ts › takes 7',
    ].join('\n'),
  ]);
});

test('leaves out skipped tests, and says nothing about one test alone', () => {
  const [text] = report([
    ['a.spec.ts', 'one', 5],
    ['a.spec.ts', 'two', 4],
    ['soak.spec.ts', 'twenty flights', 0, 'skipped'],
  ]);
  assert.match(text, /for 2 tests/);
  assert.doesNotMatch(text, /twenty/);
  assert.deepEqual(report([['a.spec.ts', 'one', 5]]), []);
});

test('says which of the slowest did not pass', () => {
  const [text] = report([
    ['a.spec.ts', 'hangs', 480, 'timedOut'],
    ['a.spec.ts', 'two', 4],
  ]);
  assert.match(text, /480 s  a\.spec\.ts › hangs \(timedOut\)\n/);
  assert.match(text, /two$/);
});

test('on GitHub, is one notice that names the machine', () => {
  const [line, ...rest] = report(
    [
      ['a.spec.ts', 'keeps 50% throttle', 5],
      ['a.spec.ts', 'two', 4],
    ],
    { shard: { current: 3, total: 6 }, github: true },
  );
  assert.deepEqual(rest, []);
  assert.equal(
    line,
    '::notice title=Browser test times::Machine 3 of 6 took 300 s for 2 tests. Slowest:%0A    5 s  a.spec.ts › keeps 50%25 throttle%0A    4 s  a.spec.ts › two',
  );
});
