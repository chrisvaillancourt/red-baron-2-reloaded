/**
 * Files the build never reads. `public/` is copied into the site whole, so nothing in it belongs here.
 * Nor does deploy.yml, which says how the site is built; git can't take it back out of `.github/**`, so the others are named.
 */
const IGNORED = [
  '*.md',
  'src/**/*.md',
  'src/**/*.test.ts',
  '.agents/**',
  '.claude/**',
  '.github/dependabot.yml',
  '.github/workflows/browser-tests.yml',
  '.github/workflows/dependency-reminder.yml',
  '.tickets/**',
  'dev/**',
  'docs/**',
  'playtests/**',
  'tests/**',
  'tools/**',
  '.git-blame-ignore-revs',
  '.gitignore',
  '.oxfmtrc.json',
  '.oxlintrc.json',
  'LICENSE',
  'playwright.config.ts',
  'skills-lock.json',
];

/** Git pathspecs for every file that can change the site, from any directory. */
export const SITE_FILES = [':(top)', ...IGNORED.map((glob) => `:(top,exclude,glob)${glob}`)];
