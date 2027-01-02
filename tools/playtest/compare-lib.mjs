// The parts of `pnpm compare:builds` that need no browser: arguments, scene selection, PNG
// decoding and encoding, the difference measure and the verdict. Tested in
// tools/dev/compare-builds.test.mjs.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** The side of the square blocks of the local measure, in pixels. */
export const BLOCK = 16;
/** The side of the blocks inside a scene's subject box: small enough for an aircraft 3 km away. */
export const SUBJECT_BLOCK = 4;
/**
 * The local limits in use whenever --max-diff is, in levels. Chosen by measuring (docs/ARCHITECTURE.md,
 * "Comparing two builds' pictures"): a hidden aircraft in the real game gave 16x16 blocks up to 18
 * and subject blocks of 30 to 121; thin wires drawn a third of a pixel apart give 16x16 blocks of
 * 10, and an aircraft's edges drawn half a pixel apart give subject blocks of up to 23.
 */
export const DEFAULT_MAX_LOCAL = 12;
export const DEFAULT_MAX_SUBJECT = 24;
/** A signed mean shift of a colour channel over this many levels is reported as a warning. */
export const SHIFT_WARN_LEVELS = 1;

export const USAGE = `pnpm compare:builds --before <worktree> [--after <worktree>] [options]

  --before <dir>      the checkout to compare against (needs node_modules)
  --after <dir>       the checkout under test (default: this one)
  --scenes <list>     scene names or tags, comma-separated (default: all); --list shows them
  --graphics <q>      low | medium | high | ultra (default: high)
  --out <dir>         where pictures, index.html and results.json go
                      (default: tools/dev/scratch/compare-builds/<time>)
  --max-diff <n>      exit 1 if, in any scene, more than --max-share of the pixels differ by
                      more than n levels (0-255)
  --max-share <f>     with --max-diff, the share of pixels allowed over it (default 0.001)
  --max-local <n>     exit 1 if, in any scene, the mean difference over any 16x16 block is over n
                      levels; on whenever --max-diff is (default ${DEFAULT_MAX_LOCAL} then)
  --max-subject <n>   the same for any 4x4 block inside a scene's subject (an aircraft, an
                      effect); on whenever --max-diff is (default ${DEFAULT_MAX_SUBJECT} then)
  --size <WxH>        page size in CSS pixels (default 960x540)
  --film <scene>      instead of pictures, film one scene: both builds side by side, as MP4
  --seconds <s>       film length (default: the scene's own)
  --stills <n>        with --film, also save n evenly spaced frames as PNG (default 3)

Exit 0 = compared (and within the limits), 1 = a scene over a limit, 2 = could not compare (a blank
picture, a page or console error, no graphics context).`;

export const GRAPHICS = ['low', 'medium', 'high', 'ultra'];

/** Parse the command line into options. Throws with a message fit for the user. */
export function parseCompareArgs(argv, { cwd, here, now = new Date() }) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      before: { type: 'string' },
      after: { type: 'string' },
      'after-renderer': { type: 'string' },
      'before-renderer': { type: 'string' },
      'before-ground': { type: 'string' },
      'after-ground': { type: 'string' },
      scenes: { type: 'string' },
      graphics: { type: 'string', default: 'high' },
      out: { type: 'string' },
      'max-diff': { type: 'string' },
      'max-share': { type: 'string', default: '0.001' },
      'max-local': { type: 'string' },
      'max-subject': { type: 'string' },
      size: { type: 'string', default: '960x540' },
      film: { type: 'string' },
      seconds: { type: 'string' },
      stills: { type: 'string', default: '3' },
      list: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (v.help || v.list) return { help: v.help, list: v.list };
  if (!v.before) throw new Error('--before <worktree> is required.');
  if (v['after-renderer'] !== undefined && !['webgpu', 'webgl'].includes(v['after-renderer']))
    throw new Error('--after-renderer must be webgpu or webgl.');
  if (v['before-renderer'] !== undefined && !['webgpu', 'webgl'].includes(v['before-renderer']))
    throw new Error('--before-renderer must be webgpu or webgl.');
  for (const side of ['before', 'after'])
    if (v[`${side}-ground`] !== undefined && !['computed', 'painted'].includes(v[`${side}-ground`]))
      throw new Error(`--${side}-ground must be computed or painted.`);
  if (!GRAPHICS.includes(v.graphics)) throw new Error(`--graphics must be one of ${GRAPHICS.join(', ')}.`);
  const size = /^(\d+)x(\d+)$/.exec(v.size);
  if (!size) throw new Error('--size must look like 960x540.');
  const number = (name, text, min) => {
    if (text === undefined) return undefined;
    const n = Number(text);
    if (!Number.isFinite(n) || n < min) throw new Error(`--${name} must be a number of at least ${min}.`);
    return n;
  };
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return {
    before: resolve(cwd, v.before),
    after: resolve(cwd, v.after ?? here),
    afterRenderer: v['after-renderer'],
    beforeRenderer: v['before-renderer'],
    beforeGround: v['before-ground'],
    afterGround: v['after-ground'],
    scenes: v.scenes
      ? v.scenes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    graphics: v.graphics,
    out: resolve(cwd, v.out ?? resolve(here, 'tools/dev/scratch/compare-builds', stamp)),
    maxDiff: number('max-diff', v['max-diff'], 0),
    maxShare: number('max-share', v['max-share'], 0),
    maxLocal: number('max-local', v['max-local'], 0) ?? (v['max-diff'] !== undefined ? DEFAULT_MAX_LOCAL : undefined),
    maxSubject: number('max-subject', v['max-subject'], 0) ?? (v['max-diff'] !== undefined ? DEFAULT_MAX_SUBJECT : undefined),
    width: Number(size[1]),
    height: Number(size[2]),
    film: v.film,
    seconds: number('seconds', v.seconds, 0.1),
    stills: number('stills', v.stills, 0),
  };
}

/** Scenes whose name or tag is in `wanted` (all when empty), in list order. Unknown words throw. */
export function selectScenes(scenes, wanted) {
  if (!wanted.length) return scenes.filter((s) => !s.filmOnly && !s.optIn);
  const known = new Set(scenes.flatMap((s) => [s.name, ...(s.tags ?? [])]));
  const unknown = wanted.filter((w) => !known.has(w));
  if (unknown.length) throw new Error(`Unknown scene or tag: ${unknown.join(', ')}. --list shows them.`);
  return scenes.filter((s) => wanted.includes(s.name) || (s.tags ?? []).some((t) => wanted.includes(t)));
}

/** Check a scene list for mistakes a later step could make when adding to it. */
export function validateScenes(scenes) {
  const names = new Set();
  for (const s of scenes) {
    if (!/^[a-z0-9-]+$/.test(s.name)) throw new Error(`Scene name "${s.name}" must be lower-case words and hyphens.`);
    if (names.has(s.name)) throw new Error(`Two scenes are called "${s.name}".`);
    names.add(s.name);
    if (!['world', 'flight', 'defense', 'hangar'].includes(s.page)) throw new Error(`Scene "${s.name}" has an unknown page "${s.page}".`);
    if (!s.title) throw new Error(`Scene "${s.name}" needs a title.`);
    const box = Array.isArray(s.subject) && s.subject.length === 4 && s.subject.every((v) => v >= 0 && v <= 1);
    if (s.subject && !box && typeof s.subject.helper !== 'string')
      throw new Error(`Scene "${s.name}" has a subject that is neither [x0, y0, x1, y1] in fractions nor { helper, arg }.`);
  }
  for (const s of scenes) {
    const clash = (s.tags ?? []).find((t) => names.has(t));
    if (clash) throw new Error(`Tag "${clash}" of scene "${s.name}" is also a scene name.`);
  }
  return scenes;
}

// --- PNG -------------------------------------------------------------------------------------

/** Decode an 8-bit, non-interlaced grey, RGB or RGBA PNG (what browsers' screenshots are) to RGBA. */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG.');
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      type = body[9];
      interlace = body[12];
    } else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    off += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !channels || interlace) throw new Error(`Unsupported PNG (depth ${depth}, type ${type}, interlace ${interlace}).`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const prev = y ? rows.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let p = src[i];
      if (filter === 1) p += a;
      else if (filter === 2) p += b;
      else if (filter === 3) p += (a + b) >> 1;
      else if (filter === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        p += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`Bad PNG filter ${filter}.`);
      row[i] = p;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const g = channels < 3;
    data[i * 4] = rows[j];
    data[i * 4 + 1] = g ? rows[j] : rows[j + 1];
    data[i * 4 + 2] = g ? rows[j] : rows[j + 2];
    data[i * 4 + 3] = channels === 4 ? rows[j + 3] : channels === 2 ? rows[j + 1] : 255;
  }
  return { width, height, data };
}

/** Encode RGBA pixels as a PNG. */
export function encodePng({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const chunk = (kind, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(kind, 4, 'latin1');
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- The difference ----------------------------------------------------------------------------

/**
 * A box blur of each colour channel, `radius` pixels each way, done as two passes. Comparing
 * blurred pictures is the perceptual part of the measure: an edge that moves by one pixel (a
 * wire, a mast, a shimmering tree) changes a blurred pixel by a fraction of its contrast instead
 * of all of it, while a change of colour or brightness over an area survives the blur whole.
 */
export function blurRgb({ width, height, data }, radius) {
  const out = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = data[i * 4 + c];
  if (radius <= 0) return out;
  const tmp = new Float32Array(out.length);
  const pass = (src, dst, along, count, lines, step, lineStep) => {
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        let n = 0;
        const at = (k) => (l * lineStep + k * step) * 3 + c;
        for (let k = 0; k <= Math.min(radius, count - 1); k++, n++) sum += src[at(k)];
        for (let k = 0; k < count; k++) {
          dst[at(k)] = sum / n;
          const add = k + radius + 1;
          const drop = k - radius;
          if (add < count) {
            sum += src[at(add)];
            n++;
          }
          if (drop >= 0) {
            sum -= src[at(drop)];
            n--;
          }
        }
      }
    }
    return along;
  };
  pass(out, tmp, 'x', width, height, 1, width);
  pass(tmp, out, 'y', height, width, width, 1);
  return out;
}

/** Standard deviation of brightness, to tell a picture from a blank one. */
export function brightnessSpread({ width, height, data }) {
  let sum = 0;
  let sq = 0;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const y = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
    sum += y;
    sq += y * y;
  }
  const mean = sum / n;
  return Math.sqrt(Math.max(0, sq / n - mean * mean));
}

/** Pictures with less brightness spread than this are blank (a black, white or one-colour canvas). */
export const BLANK_SPREAD = 2;
/** A blurred difference of this many levels (0-255) in any channel counts as visible. */
export const VISIBLE_LEVELS = 8;
export const BLUR_RADIUS = 1;

/**
 * The largest mean of the per-pixel difference `d` over any `block`×`block` square inside `box`
 * (the whole picture by default), by a summed-area table. Returns the mean and the square's
 * top-left corner. A box smaller than a block is judged as one square.
 */
export function largestBlock(d, width, height, block, box) {
  const x0 = Math.max(0, Math.min(width, Math.floor(box?.x0 ?? 0)));
  const y0 = Math.max(0, Math.min(height, Math.floor(box?.y0 ?? 0)));
  const x1 = Math.max(x0, Math.min(width, Math.ceil(box?.x1 ?? width)));
  const y1 = Math.max(y0, Math.min(height, Math.ceil(box?.y1 ?? height)));
  const bw = Math.min(block, x1 - x0);
  const bh = Math.min(block, y1 - y0);
  if (!bw || !bh) return { max: 0, x: x0, y: y0, size: 0 };
  const W = x1 - x0 + 1;
  const sat = new Float64Array(W * (y1 - y0 + 1));
  for (let y = y0; y < y1; y++) {
    let row = 0;
    for (let x = x0; x < x1; x++) {
      row += d[y * width + x];
      sat[(y - y0 + 1) * W + (x - x0 + 1)] = sat[(y - y0) * W + (x - x0 + 1)] + row;
    }
  }
  let best = -1;
  let bx = x0;
  let by = y0;
  for (let y = 0; y + bh <= y1 - y0; y++)
    for (let x = 0; x + bw <= x1 - x0; x++) {
      const s = sat[(y + bh) * W + x + bw] - sat[y * W + x + bw] - sat[(y + bh) * W + x] + sat[y * W + x];
      if (s > best) {
        best = s;
        bx = x0 + x;
        by = y0 + y;
      }
    }
  return { max: best / (bw * bh), x: bx, y: by, size: Math.max(bw, bh) };
}

/** Draw the outline of a rectangle into RGBA pixels, `pad` pixels outside it, 2 pixels wide. */
function outline(img, x0, y0, x1, y1, rgb, pad = 3) {
  const { width, height, data } = img;
  const put = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    data.set(rgb, (y * width + x) * 4);
  };
  for (let t = 0; t < 2; t++) {
    const a = x0 - pad - t;
    const b = y0 - pad - t;
    const c = x1 + pad + t - 1;
    const e = y1 + pad + t - 1;
    for (let x = a; x <= c; x++) {
      put(x, b);
      put(x, e);
    }
    for (let y = b; y <= e; y++) {
      put(a, y);
      put(c, y);
    }
  }
}

/**
 * Compare two screenshots. Values are display values (0-255 per channel, as shown). Per pixel,
 * the difference is the largest of the three channels' differences after a 3x3 box blur. Returns:
 * the mean, the 99th percentile and the share of pixels whose difference is visible; `changed`,
 * the number of pixels that differ at all before the blur; `local`, the largest mean difference
 * of any BLOCK×BLOCK square, and where it is, so that one missing aircraft is not lost in a
 * large picture; with a `subject` box (pixels), `subjectLocal`, the same inside it with
 * SUBJECT_BLOCK squares; `shift`, the signed mean difference (after minus before) of each
 * colour channel, so a change of overall brightness or tint shows. The difference picture shows
 * it eight times over a dimmed copy of `after`, with the largest block outlined in cyan and the
 * subject box in blue. A blank picture on either side, or pictures of different sizes, give
 * `status: 'blank'` or `'size'`: never a match.
 */
export function compareImages(before, after, { radius = BLUR_RADIUS, visible = VISIBLE_LEVELS, subject } = {}) {
  if (before.width !== after.width || before.height !== after.height) {
    return { status: 'size', detail: `${before.width}x${before.height} vs ${after.width}x${after.height}` };
  }
  const spread = { before: brightnessSpread(before), after: brightnessSpread(after) };
  const blank = Object.entries(spread)
    .filter(([, s]) => s < BLANK_SPREAD)
    .map(([k]) => k);
  const a = blurRgb(before, radius);
  const b = blurRgb(after, radius);
  const { width, height } = before;
  const n = width * height;
  const hist = new Uint32Array(256);
  const d = new Float32Array(n);
  const shift = [0, 0, 0];
  let sum = 0;
  let over = 0;
  let changed = 0;
  const diff = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = Math.max(Math.abs(a[i * 3] - b[i * 3]), Math.abs(a[i * 3 + 1] - b[i * 3 + 1]), Math.abs(a[i * 3 + 2] - b[i * 3 + 2]));
    d[i] = v;
    sum += v;
    hist[Math.min(255, Math.round(v))]++;
    if (v >= visible) over++;
    let differs = false;
    for (let c = 0; c < 3; c++) {
      const s = after.data[i * 4 + c] - before.data[i * 4 + c];
      shift[c] += s;
      if (s) differs = true;
    }
    if (differs) changed++;
    const grey = 0.25 * (0.2126 * after.data[i * 4] + 0.7152 * after.data[i * 4 + 1] + 0.0722 * after.data[i * 4 + 2]);
    const hot = Math.min(255, v * 8);
    diff[i * 4] = Math.min(255, grey + hot);
    diff[i * 4 + 1] = Math.min(255, grey + Math.max(0, hot - 128) * 2);
    diff[i * 4 + 2] = grey;
    diff[i * 4 + 3] = 255;
  }
  let seen = 0;
  let p99 = 0;
  for (let v = 0; v < 256; v++) {
    seen += hist[v];
    if (seen >= 0.99 * n) {
      p99 = v;
      break;
    }
  }
  const round = (x, k = 3) => Math.round(x * 10 ** k) / 10 ** k;
  const local = largestBlock(d, width, height, BLOCK);
  const picture = { width, height, data: diff };
  let subjectLocal;
  if (subject) {
    subjectLocal = largestBlock(d, width, height, SUBJECT_BLOCK, subject);
    outline(picture, subject.x0, subject.y0, subject.x1, subject.y1, [60, 120, 255], 0);
    subjectLocal = { max: round(subjectLocal.max, 2), x: subjectLocal.x, y: subjectLocal.y };
  }
  if (local.max > 0) outline(picture, local.x, local.y, local.x + local.size, local.y + local.size, [0, 255, 255]);
  return {
    status: blank.length ? 'blank' : 'ok',
    ...(blank.length ? { detail: `blank: ${blank.join(' and ')}` } : {}),
    mean: round(sum / n),
    p99,
    visibleShare: round(over / n, 5),
    changed,
    local: { max: round(local.max, 2), x: local.x, y: local.y },
    ...(subjectLocal ? { subjectLocal } : {}),
    shift: shift.map((s) => round(s / n, 2)),
    spread: { before: round(spread.before, 1), after: round(spread.after, 1) },
    hist: [...hist],
    diff: picture,
  };
}

/** The share of pixels whose difference is over `levels`, from compareImages's histogram. */
export function shareAbove(hist, levels) {
  const n = hist.reduce((a, b) => a + b, 0);
  let over = 0;
  for (let v = Math.floor(levels) + 1; v < hist.length; v++) over += hist[v];
  return n ? over / n : 0;
}

/**
 * The limits a compared scene breaks, as short phrases (none: within them). `limits` is
 * `{ maxDiff, maxShare, maxLocal, maxSubject }`: more than `maxShare` of the pixels over `maxDiff`
 * levels, a BLOCK-square with a mean difference over `maxLocal` levels, or a SUBJECT_BLOCK-square
 * inside the subject over `maxSubject`.
 */
export function overLimits(r, { maxDiff, maxShare = 0.001, maxLocal, maxSubject } = {}) {
  if (r.status !== 'ok') return [];
  const out = [];
  if (maxDiff !== undefined && r.overShare > maxShare) out.push(`${(r.overShare * 100).toFixed(2)}% over ${maxDiff}`);
  if (maxLocal !== undefined && r.local?.max > maxLocal) out.push(`a block ${r.local.max.toFixed(1)} > ${maxLocal}`);
  if (maxSubject !== undefined && r.subjectLocal?.max > maxSubject) out.push(`subject ${r.subjectLocal.max.toFixed(1)} > ${maxSubject}`);
  return out;
}

/** Whether a compared scene breaks a limit (see overLimits). */
export function isOver(r, limits) {
  return overLimits(r, limits).length > 0;
}

/** Signed channel shifts over SHIFT_WARN_LEVELS, as a short phrase, or '' if there are none. */
export function shiftWarning(r) {
  if (!r.shift) return '';
  const big = r.shift.map((s, i) => ({ s, c: 'RGB'[i] })).filter(({ s }) => Math.abs(s) > SHIFT_WARN_LEVELS);
  return big.length ? `shift ${big.map(({ s, c }) => `${c} ${s > 0 ? '+' : ''}${s.toFixed(2)}`).join(' ')}` : '';
}

/** Exit code for a run: 2 if any scene could not be compared, else 1 if any is over a limit, else 0. */
export function verdict(results, limits) {
  if (!results.length || results.some((r) => r.status !== 'ok')) return 2;
  if (results.some((r) => isOver(r, limits))) return 1;
  return 0;
}

const signed = (x) => `${x > 0 ? '+' : ''}${x.toFixed(2)}`;

/** The figures of a compared scene, in one line. */
export function figures(r) {
  const subject = r.subjectLocal ? ` · subject ${r.subjectLocal.max.toFixed(2)}` : '';
  return `mean ${r.mean.toFixed(2)} · p99 ${r.p99} · visible ${(r.visibleShare * 100).toFixed(2)}% · changed ${r.changed} px · largest block ${r.local.max.toFixed(
    2,
  )} at ${r.local.x},${r.local.y}${subject} · shift RGB ${r.shift.map(signed).join(' ')}`;
}

/** One line of the summary table. */
export function summaryLine(r, limits) {
  if (r.status !== 'ok') return `${r.name.padEnd(22)} COULD NOT COMPARE (${r.status}${r.detail ? `: ${r.detail}` : ''})`;
  const over = overLimits(r, limits);
  const warn = shiftWarning(r);
  return `${r.name.padEnd(22)} ${figures(r)}${over.length ? `  OVER (${over.join('; ')})` : ''}${warn ? `  WARNING ${warn}` : ''}`;
}

/** The text above each side of a labelled picture. */
export function sideLabel(side, info) {
  const commit = info?.commit ? ` ${info.commit}` : '';
  return `${side === 'before' ? 'Before' : 'After'}${commit}${info?.branch ? ` (${info.branch})` : ''}${info?.renderer ? `, ${info.renderer}` : ''}${info?.ground ? `, ground=${info.ground}` : ''}`;
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The one-page sheet of every scene's labelled picture and figures. */
export function sheetHtml({ results, builds, graphics, limits }) {
  const rows = results
    .map((r) => {
      const over = r.status === 'ok' ? overLimits(r, limits) : [];
      const warn = r.status === 'ok' ? shiftWarning(r) : '';
      const text =
        r.status === 'ok'
          ? `${figures(r)}${over.length ? ` — OVER: ${over.join('; ')}` : ''}${warn ? ` — warning: ${warn}` : ''}`
          : `could not compare: ${r.status} ${r.detail ?? ''}`;
      const bad = r.status !== 'ok' || over.length;
      return `<section${bad ? ' class="over"' : warn ? ' class="warn"' : ''}><h2>${escapeHtml(r.title)} <small>${escapeHtml(r.name)} — ${escapeHtml(text)}</small></h2>${
        r.image ? `<a href="${escapeHtml(r.image)}"><img src="${escapeHtml(r.image)}" loading="lazy"></a>` : ''
      }</section>`;
    })
    .join('\n');
  return `<!doctype html><meta charset="utf-8"><title>compare:builds</title>
<style>body{background:#111;color:#ddd;font:14px -apple-system,sans-serif;margin:16px}img{width:100%;display:block}
section{margin:0 0 24px}h2{font-size:15px;margin:0 0 4px}small{color:#999;font-weight:400}.over h2{color:#f77}.warn h2{color:#fc6}</style>
<h1>compare:builds — ${escapeHtml(graphics)}</h1>
<p>Before: ${escapeHtml(builds.before.root)} ${escapeHtml(builds.before.commit ?? '')}<br>After: ${escapeHtml(builds.after.root)} ${escapeHtml(
    builds.after.commit ?? '',
  )}<br>Difference: largest channel difference after a 3×3 blur, in display levels 0–255; "visible" counts pixels ${VISIBLE_LEVELS} or more levels apart; "changed" counts pixels that differ at all; "largest block" is the largest mean difference of any ${BLOCK}×${BLOCK} square (outlined in cyan in the third picture), and "subject" the same over ${SUBJECT_BLOCK}×${SUBJECT_BLOCK} squares inside the scene's subject (outlined in blue); "shift" is the signed mean difference, after minus before, of each colour channel. The third picture shows the difference eight times over.${
    limits?.maxDiff !== undefined
      ? ` Limits: ${limits.maxShare * 100}% of pixels over ${limits.maxDiff}; any ${BLOCK}×${BLOCK} block over ${limits.maxLocal}; any ${SUBJECT_BLOCK}×${SUBJECT_BLOCK} block of a subject over ${limits.maxSubject}.`
      : ''
  }</p>
${rows}`;
}

/**
 * Console messages that are not the build's fault, so they don't fail a scene. Anything else
 * the page logs as an error does: three.js reports shader and program failures there.
 */
export const HARMLESS_CONSOLE = [{ why: 'the dev server has no favicon', url: /\/favicon\.ico(\?|$)/ }];

/** Whether a console error (`{ text, url }`) is on the HARMLESS_CONSOLE list. */
export function isHarmlessConsole({ text = '', url = '' }, list = HARMLESS_CONSOLE) {
  return list.some((h) => (!h.url || h.url.test(url)) && (!h.text || h.text.test(text)));
}
