import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BLANK_SPREAD,
  blurRgb,
  compareImages,
  DEFAULT_MAX_LOCAL,
  DEFAULT_MAX_SUBJECT,
  isHarmlessConsole,
  largestBlock,
  overLimits,
  shiftWarning,
  summaryLine,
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
  assert.equal(verdict([{ name: 'x', ...r }], { maxDiff: 5 }), 2);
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
  const ok = { name: 'a', status: 'ok', overShare: 0.0005, local: { max: 1 } };
  const two = { maxDiff: 2, maxLocal: 6, maxSubject: 6 };
  assert.equal(verdict([ok], two), 0);
  assert.equal(verdict([ok], {}), 0);
  assert.equal(verdict([{ ...ok, overShare: 0.002 }], two), 1);
  assert.equal(verdict([{ ...ok, overShare: 0.002 }], { ...two, maxShare: 0.01 }), 0);
  assert.equal(verdict([{ ...ok, local: { max: 7 } }], two), 1);
  assert.equal(verdict([{ ...ok, subjectLocal: { max: 7 } }], two), 1);
  assert.equal(verdict([{ ...ok, local: { max: 7 } }], {}), 0, 'no limits, no failure');
  assert.equal(verdict([ok, { name: 'b', status: 'error' }], two), 2);
  assert.equal(verdict([], two), 2);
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
  assert.equal(o.maxLocal, DEFAULT_MAX_LOCAL, 'the local limit is on whenever --max-diff is');
  assert.equal(parseCompareArgs(['--before', 'x', '--max-diff', '1', '--max-local', '9'], { cwd: '/w', here: '/w' }).maxLocal, 9);
  assert.equal(parseCompareArgs(['--before', 'x'], { cwd: '/w', here: '/w' }).maxLocal, undefined);
  assert.equal(o.maxSubject, DEFAULT_MAX_SUBJECT);
  assert.equal(parseCompareArgs(['--before', 'x'], { cwd: '/w', here: '/w' }).maxSubject, undefined);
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
    { name: 'g', tags: ['ground'], optIn: true },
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
  assert.deepEqual(
    selectScenes(list, ['ground']).map((s) => s.name),
    ['g'],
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
    'dense-wood',
    'river',
    'hangar',
    'film-ground',
    'film-cloud-climb',
    'film-woods',
    'film-fight',
  ])
    assert.ok(names.has(n), n);
  assert.throws(() => validateScenes([...SCENES, { ...SCENES[0] }]), /Two scenes/);
  assert.throws(() => validateScenes([{ name: 'x', title: 't', page: 'menu' }]), /unknown page/);
  assert.throws(() => validateScenes([{ name: 'x', title: 't', page: 'world', subject: [0, 0, 2, 1] }]), /subject/);
  assert.throws(() => validateScenes([{ name: 'x', title: 't', page: 'world', subject: { arg: 1 } }]), /subject/);
  validateScenes([{ name: 'x', title: 't', page: 'hangar', subject: [0.2, 0.2, 0.8, 0.8] }]);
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
      {
        name: 'a',
        title: 'A <b>',
        status: 'ok',
        mean: 0.5,
        p99: 3,
        visibleShare: 0.01,
        overShare: 0.01,
        changed: 321,
        local: { max: 2.5, x: 1, y: 2 },
        shift: [0.1, -1.5, 0],
        image: 'a.png',
      },
      { name: 'b', title: 'B', status: 'error', detail: 'boom' },
    ],
    builds: { before: { root: '/x', commit: 'c1' }, after: { root: '/y', commit: 'c2' } },
    graphics: 'high',
    limits: { maxDiff: 2, maxShare: 0.001, maxLocal: 12, maxSubject: 24 },
  });
  assert.match(html, /A &lt;b&gt;/);
  assert.match(html, /p99 3/);
  assert.match(html, /changed 321 px/);
  assert.match(html, /largest block 2\.50 at 1,2/);
  assert.match(html, /shift RGB \+0\.10 -1\.50 0\.00/);
  assert.match(html, /warning: shift G -1\.50/);
  assert.match(html, /could not compare: error boom/);
  assert.equal((html.match(/class="over"/g) ?? []).length, 2);
});

// --- At the tool's own size, 960x540 ---------------------------------------------------------

const BW = 960;
const BH = 540;
/** A 960x540 picture: a sky, a horizon, fields, and a few thin dark wires (the rigging of a biplane). */
function big(paint = () => null) {
  const data = new Uint8Array(BW * BH * 4);
  for (let y = 0; y < BH; y++)
    for (let x = 0; x < BW; x++) {
      const own = paint(x, y);
      const base = y < 200 ? [150, 180, 215] : [80 + ((x >> 3) % 5) * 6, 110 + ((y >> 2) % 3) * 5, 60];
      data.set([...(own ?? base), 255], (y * BW + x) * 4);
    }
  return { width: BW, height: BH, data };
}
/** A dark wire from (x0, y0) to (x1, y1), drawn with coverage `cover(t)` at its edges (antialiasing). */
function wireAt(x, y, lines, offset) {
  for (const [x0, y0, x1, y1] of lines) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const t = ((x - x0) * dx + (y - y0) * dy) / (len * len);
    if (t < 0 || t > 1) continue;
    const dist = Math.abs((x - x0) * dy - (y - y0) * dx) / len;
    const cover = Math.max(0, Math.min(1, 1.2 - Math.abs(dist - offset)));
    if (cover > 0) return cover;
  }
  return 0;
}
const WIRES = [
  [300, 100, 700, 420],
  [310, 420, 690, 110],
  [200, 260, 760, 262],
  [480, 80, 482, 460],
];
const rigged = (offset) =>
  big((x, y) => {
    const c = wireAt(x, y, WIRES, offset);
    if (!c) return null;
    const base = y < 200 ? [150, 180, 215] : [100, 115, 60];
    return base.map((v) => Math.round(v * (1 - c) + 20 * c));
  });
/** A small aircraft at (x, y): `w`x`h` pixels of dark brown. */
const aircraftAt = (ax, ay, w, h) => (x, y) => (x >= ax && x < ax + w && y >= ay && y < ay + h ? [60, 45, 30] : null);

test('at 960x540, a missing aircraft of 25 pixels is within --max-diff 2 but over the local limit', () => {
  const sky = big();
  const withAircraft = big(aircraftAt(600, 120, 5, 5));
  const r = compareImages(withAircraft, sky);
  const overShare = shareAbove(r.hist, 2);
  assert.ok(overShare <= 0.001, `the share ${overShare} alone would pass`);
  assert.equal(r.changed, 25);
  const res = { name: 'aircraft-3km', status: 'ok', ...r, overShare };
  assert.ok(r.local.max > DEFAULT_MAX_LOCAL, `largest block ${r.local.max}`);
  assert.ok(Math.abs(r.local.x - 596) <= 8 && Math.abs(r.local.y - 116) <= 8, `found at ${r.local.x},${r.local.y}`);
  assert.equal(verdict([res], { maxDiff: 2, maxShare: 0.001, maxLocal: DEFAULT_MAX_LOCAL }), 1);
  assert.match(summaryLine(res, { maxDiff: 2, maxLocal: DEFAULT_MAX_LOCAL }), /changed 25 px .* largest block .* OVER \(a block/);
});

test('at 960x540, an aircraft of six pixels is found inside its subject box', () => {
  const r = compareImages(big(aircraftAt(600, 120, 3, 2)), big(), { subject: { x0: 588, y0: 108, x1: 614, y1: 134 } });
  assert.ok(r.local.max < DEFAULT_MAX_LOCAL, `too small for the whole-picture blocks: ${r.local.max}`);
  assert.ok(r.subjectLocal.max > DEFAULT_MAX_SUBJECT, `subject ${r.subjectLocal.max}`);
  const limits = { maxDiff: 2, maxLocal: DEFAULT_MAX_LOCAL, maxSubject: DEFAULT_MAX_SUBJECT };
  assert.equal(verdict([{ name: 'a', status: 'ok', ...r, overShare: 0 }], limits), 1);
});

test('at 960x540, thin wires drawn a third of a pixel apart, as two renderers may, stay within the local limit', () => {
  const r = compareImages(rigged(0), rigged(0.33));
  assert.ok(r.changed > 1000, `the wires did change: ${r.changed} px`);
  assert.ok(r.local.max <= DEFAULT_MAX_LOCAL, `largest block ${r.local.max}`);
});

test('at 960x540, an aircraft whose edges are drawn half a pixel apart stays within the subject limit', () => {
  // Coverage-antialiased 17x6 pixels (an aircraft at about 200 m), moved by half a pixel.
  const soft = (off) => (x, y) => {
    const cover = (a, lo, hi) => Math.max(0, Math.min(1, Math.min(a + 1, hi) - Math.max(a, lo)));
    const c = cover(x, 600 + off, 617 + off) * cover(y, 120, 126);
    return c ? [150, 180, 215].map((v, i) => Math.round(v * (1 - c) + [60, 45, 30][i] * c)) : null;
  };
  const subject = { x0: 588, y0: 108, x1: 630, y1: 140 };
  const moved = compareImages(big(soft(0)), big(soft(0.5)), { subject });
  assert.ok(moved.subjectLocal.max > 0 && moved.subjectLocal.max <= DEFAULT_MAX_SUBJECT, `subject ${moved.subjectLocal.max}`);
  const gone = compareImages(big(soft(0)), big(), { subject });
  assert.ok(gone.subjectLocal.max > DEFAULT_MAX_SUBJECT, `missing: subject ${gone.subjectLocal.max}`);
});

test('the difference picture marks the largest block', () => {
  const r = compareImages(big(aircraftAt(600, 120, 5, 5)), big());
  const at = (x, y) => [...r.diff.data.subarray((y * BW + x) * 4, (y * BW + x) * 4 + 3)];
  assert.deepEqual(at(r.local.x - 3, r.local.y + 5), [0, 255, 255]);
});

test('largestBlock finds the brightest square and judges a box smaller than a block as one', () => {
  const d = new Float32Array(100 * 50);
  d[20 * 100 + 70] = 64;
  const all = largestBlock(d, 100, 50, 8);
  assert.equal(all.max, 1);
  assert.ok(all.x <= 70 && all.x + 8 > 70 && all.y <= 20 && all.y + 8 > 20);
  assert.equal(largestBlock(d, 100, 50, 8, { x0: 69, y0: 19, x1: 73, y1: 23 }).max, 4);
  assert.equal(largestBlock(d, 100, 50, 8, { x0: 0, y0: 0, x1: 10, y1: 10 }).max, 0);
});

test('an overall shift of a level or two is shown, signed, and warned about over a level', () => {
  const r = compareImages(
    picture(landscape),
    picture((x, y) => landscape(x, y).map((c, i) => (i === 2 ? c + 2 : c))),
  );
  assert.deepEqual(r.shift, [0, 0, 2]);
  assert.equal(shiftWarning(r), 'shift B +2.00');
  assert.equal(shiftWarning({ shift: [0.5, -0.9, 1] }), '');
  assert.equal(shiftWarning({ shift: [-1.2, 0, 0] }), 'shift R -1.20');
  assert.deepEqual(overLimits({ status: 'ok', ...r, overShare: 0 }, { maxDiff: 2, maxLocal: 6 }), []);
});

test('shareAbove counts only pixels over the level, not at it', () => {
  const hist = new Array(256).fill(0);
  hist[2] = 10;
  hist[3] = 30;
  assert.equal(shareAbove(hist, 2), 0.75);
  assert.equal(shareAbove(hist, 1.5), 1);
  assert.equal(shareAbove(hist, 3), 0);
  assert.equal(shareAbove(new Array(256).fill(0), 0), 0);
});

test('a picture is blank only under BLANK_SPREAD of brightness spread', () => {
  // A checkerboard of two greys `step` apart has a spread of step / 2.
  const checker = (step) => picture((x, y) => ((x + y) % 2 ? [100, 100, 100] : [100 + step, 100 + step, 100 + step]));
  assert.equal(BLANK_SPREAD, 2);
  assert.equal(compareImages(checker(3), checker(3)).status, 'blank', 'spread 1.5');
  assert.equal(compareImages(checker(5), checker(5)).status, 'ok', 'spread 2.5');
});

test('console errors fail a scene unless they are on the short harmless list', () => {
  assert.ok(isHarmlessConsole({ text: 'Failed to load resource: 404', url: 'http://127.0.0.1:5999/favicon.ico' }));
  assert.ok(
    !isHarmlessConsole({
      text: 'THREE.WebGLProgram: Shader Error 0 - VALIDATE_STATUS false',
      url: 'http://127.0.0.1:5999/node_modules/three.js',
    }),
  );
  assert.ok(!isHarmlessConsole({ text: 'Failed to load resource: 404', url: 'http://127.0.0.1:5999/assets/tree.png' }));
  assert.ok(!isHarmlessConsole({}));
});
