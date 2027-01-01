import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  compress as compressPicture,
  looksSame as picturesLookSame,
  MENU_PICTURES,
  PICTURE_DIR,
  publishPictures,
} from '../../dev/menu-pictures.mjs';

/** Two folders with one picture already published in the second. */
function folders(t) {
  const root = mkdtempSync(join(tmpdir(), 'menu-pictures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const shots = mkdtempSync(join(root, 'shots-'));
  const dir = mkdtempSync(join(root, 'docs-'));
  writeFileSync(join(dir, 'menu-a.png'), 'small old a');
  return { shots, dir };
}
const compress = (from, to) => writeFileSync(to, `small ${readFileSync(from, 'utf8')}`);
const looksSame = (a, b) => readFileSync(a, 'utf8') === readFileSync(b, 'utf8');
const pictures = { 'menu-a': 'first', 'menu-b': 'second' };
const fake = { pictures, compress, looksSame };

test('every menu picture in docs/screenshots can be retaken', () => {
  const committed = readdirSync(PICTURE_DIR).filter((f) => /^menu-.*\.png$/.test(f));
  assert.deepEqual(
    committed.sort(),
    Object.keys(MENU_PICTURES)
      .map((name) => `${name}.png`)
      .sort(),
  );
});

test('publishes each shot under its picture name and says which changed', (t) => {
  const { shots, dir } = folders(t);
  writeFileSync(join(shots, 'first-1280x720.png'), 'old a');
  writeFileSync(join(shots, 'second-1280x720.png'), 'new b');
  assert.deepEqual(publishPictures(shots, { ...fake, dir }), ['menu-b']);
  assert.equal(readFileSync(join(dir, 'menu-a.png'), 'utf8'), 'small old a');
  assert.equal(readFileSync(join(dir, 'menu-b.png'), 'utf8'), 'small new b');
});

test('a shot the walk did not take stops the publish before anything is replaced', (t) => {
  const { shots, dir } = folders(t);
  writeFileSync(join(shots, 'first-1280x720.png'), 'new a');
  assert.throws(() => publishPictures(shots, { ...fake, dir }), /menu-b \(second\)/);
  assert.equal(readFileSync(join(dir, 'menu-a.png'), 'utf8'), 'small old a');
});

const noFfmpeg = spawnSync('ffmpeg', ['-version']).error ? 'ffmpeg is not installed' : false;
test('rounding noise leaves a picture the same; a thin line or a faint tint does not', { skip: noFfmpeg }, (t) => {
  const { shots } = folders(t);
  const shot = (name, filter) => {
    const full = join(shots, `${name}-full.png`);
    const paper = 'gradients=s=1280x720:c0=0xe6d8b0:c1=0x4a3421:x0=0:y0=0:x1=1280:y1=720:n=2:seed=1';
    const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', paper, '-vf', filter, '-frames:v', '1', '-update', '1', full]);
    assert.equal(made.status, 0, String(made.stderr));
    compressPicture(full, join(shots, `${name}.png`));
    return join(shots, `${name}.png`);
  };
  const before = shot('before', 'null');
  const noisy = shot('noisy', 'noise=alls=2:all_seed=5');
  assert.notDeepEqual(readFileSync(noisy), readFileSync(before), 'the noise should have changed the file');
  assert.equal(picturesLookSame(before, noisy), true);
  assert.equal(picturesLookSame(before, shot('line', 'drawbox=x=300:y=300:w=20:h=1:color=black:t=fill')), false);
  assert.equal(picturesLookSame(before, shot('tint', 'drawbox=x=300:y=300:w=60:h=20:color=black@0.08:t=fill')), false);
});
