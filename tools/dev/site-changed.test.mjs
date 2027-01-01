import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { SITE_FILES } from './site-files.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const TOOL = join(REPO, 'tools/dev/site-changed.mjs');

/** A throwaway repo with one commit, and a way to add more. */
async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'site-changed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q');
  const commit = async (...files) => {
    for (const file of files) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), `${file} ${Math.random()}`);
    }
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'c');
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit, first: await commit('src/main.ts', 'README.md') };
}

/** What the workflow reads: the `changed` output. */
async function changed(root, ...args) {
  const output = join(root, '.git', 'github-output');
  await writeFile(output, '');
  const run = spawnSync(process.execPath, [TOOL, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output } });
  assert.equal(run.status, 0, run.stderr);
  return (await readFile(output, 'utf8')).trim();
}

test('docs, tests, tools and the other workflows leave the site as it is', async (t) => {
  const { root, commit, first } = await repo(t);
  const head = await commit(
    'README.md',
    'docs/STATUS.md',
    'docs/screenshots/a.png',
    'src/ai/NOTES.md',
    'src/ai/pilot.test.ts',
    'tests/e2e/a.spec.ts',
    'tools/dev/a.mjs',
    'playtests/reports/a.json',
    '.github/workflows/browser-tests.yml',
  );
  assert.equal(await changed(root, first, head), 'changed=false');
});

test('anything else can change the site', async (t) => {
  const { root, commit, first } = await repo(t);
  let live = first;
  for (const file of [
    'src/main.ts',
    'index.html',
    'public/models/a.glb',
    'public/credits.md',
    'package.json',
    'pnpm-lock.yaml',
    'vite.config.ts',
    '.github/workflows/deploy.yml',
    '.github/workflows/new.yml',
    'new-folder/a.ts',
  ]) {
    const head = await commit(file, 'docs/STATUS.md');
    assert.equal(await changed(root, live, head), 'changed=true', file);
    live = head;
  }
});

test('a game change whose own deploy never ran still goes out with a later docs merge', async (t) => {
  const { root, commit, first } = await repo(t);
  await commit('src/main.ts');
  const docs = await commit('docs/STATUS.md');
  assert.equal(await changed(root, first, docs), 'changed=true');
});

test('undoing a live change counts as a change', async (t) => {
  const { root, git, commit, first } = await repo(t);
  const live = await commit('src/main.ts');
  git('checkout', '-q', first, '--', 'src/main.ts');
  const undone = await commit('docs/STATUS.md');
  assert.equal(await changed(root, live, undone), 'changed=true');
});

test('deploys when it cannot tell what is live', async (t) => {
  const { root, first } = await repo(t);
  assert.equal(await changed(root, '', first), 'changed=true');
  assert.equal(await changed(root, '0123456789012345678901234567890123456789', first), 'changed=true');
});

test('every file the build reads counts as part of the site', async () => {
  const read = new Set();
  const collect = {
    name: 'collect',
    buildEnd() {
      for (const id of this.getModuleIds()) read.add(id.split('?')[0]);
    },
  };
  // Workers are bundled on their own, with their own plugins.
  await build({ root: REPO, logLevel: 'error', build: { write: false }, plugins: [collect], worker: { plugins: () => [collect] } });
  const own = [...read].filter((id) => id.startsWith(REPO) && !id.includes('/node_modules/')).map((id) => id.slice(REPO.length));
  const counted = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...SITE_FILES], {
    cwd: REPO,
    encoding: 'utf8',
  });
  const site = new Set(counted.split('\n'));
  assert.ok(own.length > 100 && own.some((id) => /worker/i.test(id)), `the build read ${own.length} files`);
  assert.deepEqual(
    own.filter((id) => !site.has(id)),
    [],
  );
});
