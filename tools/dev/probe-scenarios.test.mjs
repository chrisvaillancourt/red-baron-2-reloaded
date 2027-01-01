import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareRoots } from './differential-probe.mjs';
import { assertCoverage, assertVerdict } from './probe-asserts.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('real leaf, full world, generated-mission and combat graphs are equal and meet their coverage minimums with identical lazy setup', async () => {
  for (const name of ['geo-equivalence', 'world-equivalence', 'mission-equivalence', 'combat-equivalence']) {
    const report = await compareRoots({
      baseline: root,
      candidate: root,
      scenario: fileURLToPath(new URL(`./scenarios/${name}.mjs`, import.meta.url)),
      input: name === 'combat-equivalence' ? null : { seed: 42 },
    });
    assertVerdict(report, 'equal');
    assertCoverage(name, report.baseline.result.tally);
    if (name === 'world-equivalence') {
      assert.ok(report.baseline.result.setup.cold.every((ready) => !ready));
      assert.ok(report.baseline.result.setup.warm.every(Boolean));
    }
    if (name === 'mission-equivalence') {
      const { career, quick } = report.baseline.result;
      assert.deepEqual(
        [...career, ...quick].filter((m) => m.error),
        [],
      );
      assert.ok(new Set(career.map((m) => m.type)).size >= 8, 'every career mission type is generated');
      assert.deepEqual([...new Set(quick.map((m) => m.type))].sort(), [
        'balloon-attack',
        'bombing',
        'dogfight',
        'escort',
        'ground-attack',
        'intercept',
      ]);
    }
  }
});
