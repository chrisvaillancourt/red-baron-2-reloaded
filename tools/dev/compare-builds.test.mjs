import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  blurRgb,
  compareImages,
  decodePng,
  encodePng,
  parseCompareArgs,
  selectScenes,
  sheetHtml,
  shareAbove,
  sideLabel,
  validateScenes,
  verdict,
} from '../playtest/compare-lib.mjs';
import { SCENES } from '../playtest/compare-scenes.mjs';

const W = 40;
const H = 30;
function picture(paint) {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [r, g, b] = paint(x, y);
      data.set([r, g, b, 255], (y * W + x) * 4);
    }
  return { width: W, height: H, data };
}
const landscape = (x, y) => [(x * 5) % 256, 90 + y * 3, 60 + ((x + y) % 7) * 10];

test('a PNG survives encoding and decoding', () => {
  const img = picture(landscape);
  const back = decodePng(encodePng(img));
  assert.equal(back.width, W);
  assert.equal(back.height, H);
  assert.deepEqual(back.data, img.data);
});

test('a picture compared with itself differs by nothing', () => {
  const img = picture(landscape);
  const r = compareImages(img, picture(landscape));
  assert.equal(r.status, 'ok');
  assert.equal(r.mean, 0);
  assert.equal(r.p99, 0);
  assert.equal(r.visibleShare, 0);
});

test('a change of colour over an area is found in full', () => {
  const after = picture((x, y) => (x < W / 2 ? landscape(x, y) : landscape(x, y).map((c, i) => (i === 0 ? Math.min(255, c + 40) : c))));
  const r = compareImages(picture(landscape), after);
  assert.equal(r.status, 'ok');
  assert.ok(r.p99 >= 39, `p99 ${r.p99}`);
  assert.ok(r.visibleShare > 0.45 && r.visibleShare < 0.55, `visible ${r.visibleShare}`);
});

test('a thin line moved by one pixel counts for less than its contrast', () => {
  const wire = (at) => picture((x) => (x === at ? [0, 0, 0] : [200, 200, 200]));
  const r = compareImages(wire(10), wire(11));
  assert.equal(r.status, 'ok');
  assert.ok(r.p99 < 200 / 2, `p99 ${r.p99} should be well under the wire's contrast of 200`);
  assert.ok(r.p99 > 0);
});

test('two blank or black pictures never count as equal', () => {
  const black = picture(() => [0, 0, 0]);
  const r = compareImages(
    black,
    picture(() => [0, 0, 0]),
  );
  assert.equal(r.status, 'blank');
  assert.equal(verdict([{ name: 'x', ...r }], 5), 2);
  assert.equal(
    compareImages(
      picture(landscape),
      picture(() => [255, 255, 255]),
    ).status,
    'blank',
  );
});

test('pictures of different sizes cannot be compared', () => {
  const small = { width: 2, height: 2, data: new Uint8Array(16) };
  assert.equal(compareImages(picture(landscape), small).status, 'size');
});

test('the blur keeps a flat picture flat and averages an edge', () => {
  const flat = blurRgb(
    picture(() => [100, 100, 100]),
    1,
  );
  assert.ok(flat.every((v) => Math.abs(v - 100) < 1e-4));
  const edge = blurRgb(
    picture((x) => (x < 20 ? [0, 0, 0] : [90, 90, 90])),
    1,
  );
  assert.ok(Math.abs(edge[(5 * W + 19) * 3] - 30) < 1e-4);
});

test('the verdict: 0 within the limit, 1 over it, 2 when a scene could not be compared', () => {
  const ok = { name: 'a', status: 'ok', overShare: 0.0005 };
  assert.equal(verdict([ok], 2), 0);
  assert.equal(verdict([ok], undefined), 0);
  assert.equal(verdict([{ ...ok, overShare: 0.002 }], 2), 1);
  assert.equal(verdict([{ ...ok, overShare: 0.002 }], 2, 0.01), 0);
  assert.equal(verdict([ok, { name: 'b', status: 'error' }], 2), 2);
  assert.equal(verdict([], 2), 2);
});

test('a small change over a few pixels is still over a tiny limit', () => {
  const after = picture((x, y) => (x === 20 && y === 15 ? [255, 0, 0] : landscape(x, y)));
  const r = compareImages(picture(landscape), after);
  assert.equal(r.p99, 0, 'too small for the 99th percentile');
  assert.ok(shareAbove(r.hist, 1) > 0.001);
  assert.equal(shareAbove(compareImages(picture(landscape), picture(landscape)).hist, 0), 0);
});

test('arguments: defaults, checks and paths', () => {
  const o = parseCompareArgs(['--before', '../b', '--scenes', 'woods, seasons', '--max-diff', '1'], {
    cwd: '/w/a',
    here: '/w/a/',
    now: new Date('2027-01-01T10:00:00Z'),
  });
  assert.equal(o.before, '/w/b');
  assert.equal(o.after, '/w/a');
  assert.deepEqual(o.scenes, ['woods', 'seasons']);
  assert.equal(o.maxDiff, 1);
  assert.equal(o.graphics, 'high');
  assert.equal(o.width, 960);
  assert.equal(o.out, '/w/a/tools/dev/scratch/compare-builds/2027-01-01T10-00-00');
  assert.throws(() => parseCompareArgs([], { cwd: '/w', here: '/w' }), /--before/);
  assert.throws(() => parseCompareArgs(['--before', 'x', '--graphics', 'epic'], { cwd: '/w', here: '/w' }), /--graphics/);
  assert.throws(() => parseCompareArgs(['--before', 'x', '--size', 'big'], { cwd: '/w', here: '/w' }), /--size/);
  assert.throws(() => parseCompareArgs(['--before', 'x', '--max-diff', '-1'], { cwd: '/w', here: '/w' }), /--max-diff/);
  assert.throws(() => parseCompareArgs(['--before', 'x', '--bogus'], { cwd: '/w', here: '/w' }));
  assert.equal(o.afterRenderer, undefined);
  assert.equal(parseCompareArgs(['--before', 'x', '--after-renderer', 'webgl'], { cwd: '/w', here: '/w' }).afterRenderer, 'webgl');
  assert.throws(() => parseCompareArgs(['--before', 'x', '--after-renderer', 'gl'], { cwd: '/w', here: '/w' }), /--after-renderer/);
  const g = parseCompareArgs(['--before', 'x', '--before-ground', 'computed', '--after-ground', 'painted', '--before-renderer', 'webgl'], {
    cwd: '/w',
    here: '/w',
  });
  assert.deepEqual([g.beforeGround, g.afterGround, g.beforeRenderer], ['computed', 'painted', 'webgl']);
  assert.throws(() => parseCompareArgs(['--before', 'x', '--after-ground', 'flat'], { cwd: '/w', here: '/w' }), /--after-ground/);
  assert.deepEqual(parseCompareArgs(['--list'], { cwd: '/w', here: '/w' }), { help: false, list: true });
});

test('scenes are chosen by name or tag, in list order', () => {
  const list = [
    { name: 'a', tags: ['x'] },
    { name: 'b', tags: ['x', 'y'] },
    { name: 'c', tags: ['y'] },
    { name: 'f', tags: ['films'], filmOnly: true },
  ];
  assert.deepEqual(
    selectScenes(list, []).map((s) => s.name),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    selectScenes(list, ['c', 'x']).map((s) => s.name),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    selectScenes(list, ['f']).map((s) => s.name),
    ['f'],
  );
  assert.throws(() => selectScenes(list, ['nope']), /nope/);
});

test('the scene list is well formed and covers what step 2 of the visuals plan must match', () => {
  validateScenes(SCENES);
  const names = new Set(SCENES.map((s) => s.name));
  for (const n of [
    'winter',
    'spring',
    'summer',
    'autumn',
    'clear',
    'broken-cloud',
    'overcast',
    'dawn',
    'poor-visibility',
    'fields',
    'town',
    'woods',
    'trenches-300',
    'trenches-1000',
    'trenches-2500',
    'coast',
    'above-clouds',
    'in-cloud',
    'cockpit',
    'chase',
    'aircraft-200',
    'aircraft-600',
    'aircraft-3km',
    'muzzle-tracers',
    'flak',
    'explosion',
    'bombs',
    'burning-balloon',
    'defense',
    'film-ground',
    'film-cloud-climb',
    'film-woods',
    'film-fight',
  ])
    assert.ok(names.has(n), n);
  assert.throws(() => validateScenes([...SCENES, { ...SCENES[0] }]), /Two scenes/);
  assert.throws(() => validateScenes([{ name: 'x', title: 't', page: 'menu' }]), /unknown page/);
  assert.throws(
    () =>
      validateScenes([
        { name: 'x', title: 't', page: 'world', tags: ['y'] },
        { name: 'y', title: 't', page: 'world' },
      ]),
    /also a scene name/,
  );
});

test('labels and the sheet name each build and escape what they show', () => {
  assert.equal(sideLabel('before', { commit: 'abc1234', branch: 'main' }), 'Before abc1234 (main)');
  assert.equal(sideLabel('after', {}), 'After');
  const html = sheetHtml({
    results: [
      { name: 'a', title: 'A <b>', status: 'ok', mean: 0.5, p99: 3, visibleShare: 0.01, overShare: 0.01, image: 'a.png' },
      { name: 'b', title: 'B', status: 'error', detail: 'boom' },
    ],
    builds: { before: { root: '/x', commit: 'c1' }, after: { root: '/y', commit: 'c2' } },
    graphics: 'high',
    maxDiff: 2,
  });
  assert.match(html, /A &lt;b&gt;/);
  assert.match(html, /p99 3/);
  assert.match(html, /could not compare: error boom/);
  assert.equal((html.match(/class="over"/g) ?? []).length, 2);
});
