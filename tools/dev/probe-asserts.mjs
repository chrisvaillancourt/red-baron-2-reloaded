// What the tests of differential-probe.mjs share. They are in three files because Node runs files side by side,
// but the tests in one file one after the other.
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

export function assertVerdict(report, expected) {
  assert.equal(
    report.verdict,
    expected,
    report.verdict === expected ? undefined : inspect(report, { depth: null, maxArrayLength: null, maxStringLength: null }),
  );
}

// Every scope a scenario declares has positive minimums, and this run met them (F-115).
export function assertCoverage(name, tally) {
  assert.ok(tally && Object.keys(tally).length > 0, `${name} declares coverage minimums`);
  for (const [scope, { counts, minimums }] of Object.entries(tally)) {
    assert.ok(Object.keys(minimums).length > 0, `${name} ${scope} declares a minimum`);
    for (const [key, min] of Object.entries(minimums)) {
      assert.ok(min > 0, `${name} ${scope} ${key} minimum is positive`);
      assert.ok(counts[key] >= min, `${name} ${scope} ${key}: ${counts[key]} < ${min}`);
    }
  }
}
