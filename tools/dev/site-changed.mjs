#!/usr/bin/env node
/**
 * Can the public site differ between two commits? The deploy job skips publishing when it can't (D-140).
 *
 *   node tools/dev/site-changed.mjs <live-commit> [head-commit]
 *
 * Compares the two commits themselves, not the steps between them, so a change whose own deploy was
 * cancelled is still seen, and so is an undo. Every file counts unless site-files.mjs leaves it out, and an
 * unknown live commit counts as a change: a needless deploy does no harm, a missing one does.
 * Prints the answer and the files behind it, and writes `changed=true|false` to $GITHUB_OUTPUT.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { SITE_FILES } from './site-files.mjs';

const [live = '', head = 'HEAD'] = process.argv.slice(2);

/** The site's files that differ, or null if git can't compare the commits. */
function siteFiles() {
  if (!live) return null;
  const diff = spawnSync('git', ['diff', '--name-only', '--no-renames', live, head, '--', ...SITE_FILES], { encoding: 'utf8' });
  return diff.status === 0 ? diff.stdout.split('\n').filter(Boolean) : null;
}

const files = siteFiles();
const changed = files === null || files.length > 0;
if (files === null) console.log(`Deploy: can't compare with the live commit (${live || 'unknown'}).`);
else if (changed) console.log(`Deploy: ${files.length} of the site's files changed since ${live}.\n${files.slice(0, 20).join('\n')}`);
else console.log(`No deploy: nothing the site is built from changed since ${live}.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
