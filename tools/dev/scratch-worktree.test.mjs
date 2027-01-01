import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installGate } from './scratch-worktree.mjs';

test('installs through sfw where there is one, and says so when plain pnpm has to do it', async (t) => {
  const bin = await mkdtemp(join(tmpdir(), 'rb2r-install-gate-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const said = [];
  const gate = () => installGate((line) => said.push(line), `/nowhere:${bin}`);

  assert.deepEqual(gate(), ['install', 'pnpm', ['install', '--frozen-lockfile']]);
  assert.equal(said.length, 1);
  await writeFile(join(bin, 'sfw'), '');
  assert.deepEqual(gate(), ['install', 'sfw', ['pnpm', 'install', '--frozen-lockfile']]);
  assert.equal(said.length, 1);
});
