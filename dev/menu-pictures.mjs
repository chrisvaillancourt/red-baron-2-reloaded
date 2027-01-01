// The menu pictures in docs/screenshots: which shot of dev/walk-menus.mjs each one is, and how a
// shot becomes the committed file. `dev/walk-menus.mjs --publish` retakes them all.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PICTURE_DIR = fileURLToPath(new URL('../docs/screenshots', import.meta.url));
export const PICTURE_SIZE = '1280x720';

/** Picture name -> the walk's name for its shot. To add a picture, add a row and publish. */
export const MENU_PICTURES = {
  'menu-title': 'title',
  'menu-enlistment': 'create-nation0',
  'menu-quick-mission': 'static-quick',
  'menu-hall-of-fame': 'static-aces',
  'menu-flying-manual': 'static-controls',
  'menu-flying-school': 'school-card',
  'menu-options': 'static-options-0',
  'menu-hq-orders': 'career-fr-hq-tab0',
  'menu-hq-ace-standings': 'career-de-hq-tab4',
  'menu-hq-squadron': 'career-us-hq-tab5',
  'menu-briefing': 'career-gb-briefing',
  'menu-debrief-report': 'career-gb-debrief-report',
  'menu-debrief-newspaper': 'career-de-debrief-newspaper',
  'menu-debrief-promotion': 'career-gb-debrief-promotion',
  'menu-debrief-medal': 'career-gb-debrief-medal',
  'menu-debrief-telegram': 'fate-killed-debrief-telegram',
  'menu-debrief-memorial': 'fate-killed-debrief-memorial',
};

/** Fail before the walk, not after it, when the compressor is missing. */
export function requireFfmpeg() {
  if (spawnSync('ffmpeg', ['-version']).error)
    throw new Error('--publish compresses with ffmpeg, which is not installed (brew install ffmpeg)');
}

/** A 256-color copy, about a third of the size. ImageMagick's palette tinted these pictures green. */
export function compress(from, to) {
  const palette = 'split[a][b];[a]palettegen=max_colors=256:reserve_transparent=0[p];[b][p]paletteuse=dither=sierra2_4a';
  ffmpeg('-y', '-i', from, '-vf', palette, '-frames:v', '1', '-update', '1', to);
}

/**
 * Two runs can round a pixel differently in the graphics card, and that moves the dither dots
 * around it. Shrunk 8 times, the dots average out: two shots of one screen differed by at most 3
 * of 255 anywhere, and a hairline or a faint tint by 5 or more.
 */
export function looksSame(a, b) {
  const shrink = 'scale=160:90:flags=area,format=gbrp';
  const graph = `[0]${shrink}[a];[1]${shrink}[b];[a][b]blend=all_mode=difference`;
  return ffmpeg('-i', a, '-i', b, '-filter_complex', graph, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-').every((v) => v <= 4);
}

function ffmpeg(...args) {
  const run = spawnSync('ffmpeg', ['-v', 'error', ...args]);
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.error?.message ?? run.stderr}`);
  return run.stdout;
}

/**
 * Compress the shots in `shots` and put them in `dir` under their picture names. Replaces nothing
 * unless every shot is there. Returns the names of the pictures that changed; the rest keep their file.
 */
export function publishPictures(shots, { pictures = MENU_PICTURES, dir = PICTURE_DIR, ...tools } = {}) {
  const use = { compress, looksSame, ...tools };
  const rows = Object.entries(pictures).map(([name, shot]) => ({ name, shot, from: join(shots, `${shot}-${PICTURE_SIZE}.png`) }));
  const missing = rows.filter((r) => !existsSync(r.from));
  if (missing.length) throw new Error(`nothing published: no shot for ${missing.map((r) => `${r.name} (${r.shot})`).join(', ')}`);

  const files = rows.map(({ name, from }) => {
    const small = join(shots, `${name}.png`);
    use.compress(from, small);
    return { name, small, to: join(dir, `${name}.png`) };
  });
  const changed = files.filter((f) => !existsSync(f.to) || !use.looksSame(f.small, f.to));
  for (const f of changed) copyFileSync(f.small, f.to);
  return changed.map((f) => f.name);
}
