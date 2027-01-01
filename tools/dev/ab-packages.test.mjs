import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

async function executable(file, text) {
  await writeFile(file, `#!/bin/sh\n${text}\n`);
  await chmod(file, 0o755);
}

/**
 * A repo whose last commit changed a package, with the new one installed. `pnpm install` is a stand-in
 * that installs a `vitest` naming the packages its own commit asks for.
 */
async function fixture(t) {
  // The real path: ab.mjs runs only when its own path is the one it was started with, and macOS links its temp directory.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rb2r-ab-packages-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo');
  const bin = join(dir, 'bin');
  const scratch = join(dir, 'tmp');
  for (const d of [join(root, 'tools/dev'), join(root, 'src/game/testing'), join(root, 'node_modules/.bin'), bin, scratch])
    await mkdir(d, { recursive: true });
  for (const file of ['tools/dev/ab.mjs', 'tools/dev/ab-surveys.mjs', 'tools/dev/scratch-worktree.mjs', 'src/game/testing/stats.ts'])
    await copyFile(join(REPO, file), join(root, file));
  await executable(join(bin, 'sfw'), 'exec "$@"');
  await executable(
    join(bin, 'pnpm'),
    `[ -f "$FAIL_INSTALL" ] && { echo "no such package" >&2; exit 1; }
mkdir -p node_modules/.bin
printf '#!/bin/sh\\necho "packages: %s"\\n' "$(cat packages.txt)" > node_modules/.bin/vitest
chmod +x node_modules/.bin/vitest`,
  );
  await executable(join(root, 'node_modules/.bin/vitest'), 'echo "packages: new"');
  const git = (...args) =>
    execFileSync(
      'git',
      ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      {
        encoding: 'utf8',
      },
    );
  git('init', '-q');
  await writeFile(join(root, '.gitignore'), 'node_modules/\n');
  for (const version of ['old', 'new']) {
    await writeFile(join(root, 'packages.txt'), version);
    git('add', '-A');
    git('commit', '-qm', version);
  }
  const out = join(dir, 'out');
  const compare = (env = {}) =>
    spawnSync(process.execPath, [join(root, 'tools/dev/ab.mjs'), '--soak', 'defence', '--reps', '1', '--base', 'HEAD~1', '--out', out], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: scratch, PATH: `${bin}:${process.env.PATH}`, ...env },
    });
  /** What each side printed, by variant. */
  const printed = async () => {
    const sides = {};
    for (const file of await readdir(out))
      if (file.endsWith('.stdout.txt')) sides[file[0]] = (await readFile(join(out, file), 'utf8')).trim();
    return sides;
  };
  return { dir, git, compare, printed };
}

test('a base commit runs with its own packages, not the ones installed now', async (t) => {
  const { git, compare, printed } = await fixture(t);
  const run = compare();
  assert.ok(run.stderr.includes('ab: raw evidence'), run.stderr);
  assert.deepEqual(await printed(), { A: 'packages: old', B: 'packages: new' });
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1, 'the scratch tree is removed');
});

test('a base commit whose packages do not install stops the comparison', async (t) => {
  const { dir, git, compare, printed } = await fixture(t);
  await writeFile(join(dir, 'fail'), '');
  const run = compare({ FAIL_INSTALL: join(dir, 'fail') });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /packages for HEAD~1 did not install[\s\S]*no such package/);
  assert.deepEqual(await printed(), {});
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1, 'the scratch tree is removed');
});
