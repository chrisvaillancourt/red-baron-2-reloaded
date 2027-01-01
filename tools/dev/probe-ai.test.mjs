import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareRoots } from './differential-probe.mjs';
import { assertCoverage, assertVerdict } from './probe-asserts.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('AI equivalence default suite reproduces exactly in fresh processes', { timeout: 120000 }, async () => {
  const aiScenario = fileURLToPath(new URL('./scenarios/ai-equivalence.mjs', import.meta.url));
  const report = await compareRoots({
    baseline: root,
    candidate: root,
    scenario: aiScenario,
    input: { suite: 'default' },
    timeoutMs: 120000,
  });
  // Equal here catches nondeterminism (unseeded Math.random, run-dependent Map/Set order).
  assertVerdict(report, 'equal');
  const { cases } = report.baseline.result;
  assert.ok(cases.length > 0);
  for (const c of cases) {
    assert.ok(c.samples.length > 0, c.id);
    assert.ok(
      c.samples.every((s) => s.aircraft.length > 0),
      c.id,
    );
  }
  // Not trivially quiet: the furballs shoot, hit and kill, so combat paths are in the trace.
  const furballs = cases.filter((c) => c.kind === 'furball');
  assert.ok(furballs.some((c) => (c.tally.events['bullet-hit'] ?? 0) > 0));
  assert.ok(furballs.some((c) => (c.tally.events['aircraft-destroyed'] ?? 0) > 0));
  assert.ok(
    cases.some((c) => c.kind === 'quick'),
    'SimCore game path covered',
  );
  assertCoverage('ai-equivalence', report.baseline.result.tally);
  assert.deepEqual(
    Object.keys(report.baseline.result.tally),
    cases.map((c) => c.id),
  );
  const empty = await compareRoots({ baseline: root, candidate: root, scenario: aiScenario, input: {} });
  assertVerdict(empty, 'failed');
});
