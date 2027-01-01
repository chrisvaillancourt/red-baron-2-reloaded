import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionsIn, buildReport, findingsIn, isNewer, newestLts, nodeStatus } from './dependency-report.mjs';

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';

test('reads each pinned action and its version once', () => {
  const yaml = `
      - uses: actions/checkout@${SHA} # v7.0.1
      - uses: pnpm/action-setup@${SHA} # v6.1.1
      - uses: actions/checkout@${SHA} # v7.0.1`;
  assert.deepEqual(actionsIn(yaml), [
    { name: 'actions/checkout', version: '7.0.1' },
    { name: 'pnpm/action-setup', version: '6.1.1' },
  ]);
});

test('an action without a version comment is an error, not a silent pass', () => {
  assert.throws(() => actionsIn(`      - uses: actions/checkout@${SHA}`), /actions\/checkout/);
});

test('reads an action in quotes', () => {
  assert.deepEqual(actionsIn(`      - uses: "actions/checkout@${SHA}" # v7.0.1`), [{ name: 'actions/checkout', version: '7.0.1' }]);
});

test('a withdrawn advisory is not a finding', () => {
  const advisories = [
    { ghsa_id: 'GHSA-live', html_url: 'https://example.com/live', withdrawn_at: null },
    { ghsa_id: 'GHSA-gone', html_url: 'https://example.com/gone', withdrawn_at: '2026-12-22T18:43:46Z' },
  ];
  assert.deepEqual(findingsIn(advisories, 'pnpm 12.5.0'), [{ name: 'pnpm 12.5.0', id: 'GHSA-live', url: 'https://example.com/live' }]);
});

test('compares versions as numbers', () => {
  assert.equal(isNewer('26.15.1', '26.9.0'), true);
  assert.equal(isNewer('26.15.1', '26.15.1'), false);
  assert.equal(isNewer('5.2.6', '5.3.1'), false);
});

const NODE_INDEX = [
  { version: 'v29.0.0', lts: false, security: false },
  { version: 'v26.16.0', lts: 'Lithium', security: false },
  { version: 'v26.15.0', lts: 'Lithium', security: true },
  { version: 'v24.20.0', lts: 'Krypton', security: true },
  { version: 'v26.12.1', lts: 'Lithium', security: true },
];

test('finds the newest Node LTS, and the security releases we are missing in our own line', () => {
  assert.deepEqual(nodeStatus(NODE_INDEX, '26.12.1'), { latest: '26.16.0', security: ['26.15.0'] });
  assert.deepEqual(nodeStatus(NODE_INDEX, '26.15.0'), { latest: '26.16.0', security: [] });
});

test('the newest long-term support release ignores other and unreleased ones', () => {
  const cycles = [
    { cycle: '5.8', lts: true, releaseDate: '2027-07-13', latest: '5.8.0' },
    { cycle: '5.3', lts: false, releaseDate: '2026-11-10', latest: '5.3.1' },
    { cycle: '5.2', lts: true, releaseDate: '2026-07-14', latest: '5.2.6' },
    { cycle: '4.5', lts: true, releaseDate: '2025-07-15', latest: '4.5.20' },
  ];
  assert.equal(newestLts(cycles, '2027-01-01').latest, '5.2.6');
  assert.equal(newestLts(cycles, '2027-08-01').latest, '5.8.0');
});

const current = { rows: [{ name: 'Node', now: '26.15.1', latest: '26.15.1' }], packageAdvisories: 0, findings: [] };

test('lists only what is behind', () => {
  const { markdown, urgent } = buildReport({
    ...current,
    rows: [...current.rows, { name: 'Blender', now: '5.2.6', latest: '5.2.7' }],
  });
  assert.match(markdown, /\| Blender \| 5\.2\.6 \| 5\.2\.7 \|/);
  assert.doesNotMatch(markdown, /\| Node \|/);
  assert.equal(urgent, '');
});

test('says so when nothing is behind', () => {
  assert.match(buildReport(current).markdown, /Nothing is outdated\./);
});

test('a finding in a tool without alerts is urgent, and its title changes with the finding', () => {
  const finding = { name: 'actions/checkout 7.0.1', id: 'GHSA-aaaa-bbbb-cccc', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' };
  const one = buildReport({ ...current, findings: [finding] });
  assert.match(one.markdown, /actions\/checkout 7\.0\.1: \[GHSA-aaaa-bbbb-cccc\]\(https:/);
  assert.equal(one.urgent, 'actions/checkout 7.0.1 (GHSA-aaaa-bbbb-cccc)');
  const two = buildReport({ ...current, findings: [finding, { ...finding, id: 'GHSA-dddd-eeee-ffff' }] });
  assert.notEqual(two.urgent, one.urgent);
});

test('package advisories are counted but not urgent, because GitHub already emails those', () => {
  const { markdown, urgent } = buildReport({ ...current, packageAdvisories: 13 });
  assert.match(markdown, /Known vulnerabilities in packages: 13\./);
  assert.equal(urgent, '');
});
