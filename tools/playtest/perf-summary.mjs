// The arithmetic behind perf-check.mjs, kept apart from the browser so it can be tested.

/** A main-thread frame longer than this misses a 120 Hz display (D-127). */
export const PAUSE_MS = 8;
/** A gap this long between frames is visible at 60 Hz: at least one frame was dropped. */
export const LATE_MS = 25;
const MB = 1024 * 1024;
const round = (v) => Math.round(v * 10) / 10;

/** A window to fly in, from "1512x860" and "1.5"; null when either makes no sense. */
export function parseView(size, ratio) {
  const [, width, height] = (/^([1-9]\d*)x([1-9]\d*)$/.exec(size) ?? []).map(Number);
  const pixelRatio = Number(ratio);
  return width && pixelRatio > 0 && pixelRatio <= 4 ? { width, height, pixelRatio } : null;
}

/**
 * `frames`: one entry per animation frame, in order.
 *   t       ms since the measurement began
 *   gap     ms since the previous frame
 *   work    ms of main-thread work inside the frame callback
 *   heap    JS heap in use, bytes
 *   shaders names of the shader programs linked since the previous frame
 */
export function summarizeFlight(frames) {
  if (!frames.length) throw new Error('The flight recorded no frames.');
  const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const work = frames.map((f) => f.work).sort((a, b) => a - b);
  const pct = (q) => round(at(work, q));
  const gaps = frames
    .slice(1)
    .map((f) => f.gap)
    .sort((a, b) => a - b); // the first frame follows nothing
  const fps = (q) => (gaps.length ? round(1000 / at(gaps, q)) : 0);
  const seconds = (frames.at(-1).t - frames[0].t) / 1000;
  let grown = 0;
  let collections = 0;
  for (let i = 1; i < frames.length; i++) {
    const d = frames[i].heap - frames[i - 1].heap;
    if (d > 0) grown += d;
    else if (d < -MB) collections++;
  }
  return {
    seconds: round(seconds),
    frames: frames.length,
    fps: { p50: fps(0.5), p95: fps(0.95) }, // as in a flight report's `performance`
    frameMs: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99) },
    longestFrameMs: round(work.at(-1)),
    // Gaps catch what `work` can't see: the GPU process compiling, or a garbage collection between frames.
    late: frames.filter((f) => f.gap > LATE_MS).map((f) => ({ t: Math.round(f.t), ms: round(f.gap) })),
    longestGapMs: round(frames.reduce((m, f) => Math.max(m, f.gap), 0)),
    pauses: frames
      .filter((f) => f.work > PAUSE_MS)
      .sort((a, b) => b.work - a.work)
      .map((f) => ({ t: Math.round(f.t), ms: round(f.work), shaders: f.shaders })),
    shaders: frames.flatMap((f) => f.shaders.map((name) => ({ t: Math.round(f.t), name }))),
    allocMBPerSecond: seconds > 0 ? round(grown / MB / seconds) : 0,
    collections,
  };
}

/** Failures against `limits`, as sentences. Throws if the flight is too short to judge. */
export function judgeFlight(s, limits, wantedSeconds) {
  for (const key of ['longestFrameMs', 'pausesPerMinute', 'droppedPerMinute', 'shaderCompiles', 'allocMBPerSecond']) {
    if (!Number.isFinite(limits?.[key])) throw new Error(`No flight limit for "${key}".`);
  }
  if (s.seconds < wantedSeconds * 0.95) throw new Error(`The flight ended early: ${s.seconds} s of ${wantedSeconds} s.`);
  const failures = [];
  if (s.longestFrameMs > limits.longestFrameMs) failures.push(`longest frame ${s.longestFrameMs} ms, limit ${limits.longestFrameMs}`);
  const perMinute = (n) => round(n / (s.seconds / 60));
  const pauses = perMinute(s.pauses.length);
  if (pauses > limits.pausesPerMinute) failures.push(`${pauses} pauses over ${PAUSE_MS} ms a minute, limit ${limits.pausesPerMinute}`);
  const dropped = perMinute(s.late.length);
  if (dropped > limits.droppedPerMinute) failures.push(`${dropped} gaps over ${LATE_MS} ms a minute, limit ${limits.droppedPerMinute}`);
  if (s.shaders.length > limits.shaderCompiles)
    failures.push(
      `${s.shaders.length} shaders compiled in flight, limit ${limits.shaderCompiles}: ${s.shaders.map((x) => x.name).join(', ')}`,
    );
  // The limit is for 60 Hz. Drawing 60 more frames a second made 15 MB/s more garbage (24 to 39, Q-16).
  const alloc = Math.round(limits.allocMBPerSecond + 15 * Math.max(0, s.frames / s.seconds / 60 - 1));
  if (s.allocMBPerSecond > alloc) failures.push(`${s.allocMBPerSecond} MB/s allocated, limit ${alloc}`);
  return failures;
}

/** Failures of measured `views` against per-view `limits`. A view missing on either side throws. */
export function judgeCounts(views, limits) {
  for (const name of Object.keys(limits)) if (!views[name]) throw new Error(`View "${name}" has a limit but was not measured.`);
  const failures = [];
  for (const [name, counts] of Object.entries(views)) {
    if (!limits[name]) throw new Error(`View "${name}" was measured but has no limit.`);
    for (const [key, limit] of Object.entries(limits[name])) {
      if (counts[key] > limit) failures.push(`${name}: ${counts[key]} ${key}, limit ${limit}`);
      // Half the scene missing is a fault, or a saving so large that the limit no longer guards it.
      else if (!(counts[key] >= limit / 2)) failures.push(`${name}: only ${counts[key]} ${key}, under half the limit of ${limit}`);
    }
  }
  return failures;
}

/** The value a fraction `q` of the way through `xs`, interpolating between neighbours. */
export function quantile(xs, q) {
  if (!xs.length) throw new Error('Nothing to take a quantile of.');
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
}

/** Median and interquartile range of repeated timings, in ms. */
export function summarizeTimes(xs) {
  return { ms: quantile(xs, 0.5), low: quantile(xs, 0.25), high: quantile(xs, 0.75) };
}

/**
 * Whether two timings differ by more than their noise: their interquartile ranges don't overlap.
 * Leaving out a part that costs nothing then reads as "can't tell", not as a saving.
 */
export function differs(a, b) {
  return a.high < b.low || b.high < a.low;
}

/** A view whose interquartile range is wider than this share of its median can't rank small savings. */
export const WIDE_SPREAD = 0.05;

/**
 * One row for each variant of measureLayers (perf-page.mjs), "everything" first: each timing with
 * what leaving the part out saved, and whether that saving stands out from the noise.
 */
export function layerRows(variants) {
  const base = variants.everything;
  if (!base) throw new Error('No "everything" to compare with.');
  const time = (key) => (v) => summarizeTimes(v[key]);
  const columns = { full: time('full'), tiny: time('tiny'), main: time('mainMs') };
  const b = Object.fromEntries(Object.entries(columns).map(([k, f]) => [k, f(base)]));
  return Object.entries(variants).map(([part, v]) => {
    const row = { part, drawCalls: v.counts.drawCalls, triangles: v.counts.triangles };
    for (const [k, f] of Object.entries(columns)) {
      const t = f(v);
      row[k] = {
        ms: round2(t.ms),
        spread: round2(t.high - t.low),
        ...(part === 'everything' ? {} : { saves: round2(b[k].ms - t.ms), trusted: differs(b[k], t) }),
      };
    }
    return row;
  });
}
const round2 = (v) => Math.round(v * 100) / 100;

/** The table perf:layers prints for one view, as lines. */
export function formatLayers({ name, graphics, drawn, slow, isolated = true }, rows) {
  const base = rows[0];
  const num = (v, w) => String(v).padStart(w);
  const saves = (c) => (c.saves === undefined ? '-' : `${c.saves.toFixed(2)}${c.trusted ? ' ' : '?'}`);
  const lines = [
    `${name}: ${graphics}, ${drawn} pixels${slow > 1 ? `, main thread slowed ${slow}x` : ''}; ${base.full.ms} ms a drawing, ${base.drawCalls} draw calls, ${base.triangles.toLocaleString('en-US')} triangles`,
    `${'left out'.padEnd(20)}${num('ms', 7)}${num('spread', 8)}${num('saves', 8)}  ${num('tiny', 6)}${num('saves', 8)}  ${num('main', 6)}${num('saves', 8)}${num('draw calls', 12)}${num('triangles', 12)}`,
  ];
  for (const r of rows) {
    lines.push(
      `${(r.part === 'everything' ? 'nothing' : r.part).padEnd(20)}${num(r.full.ms.toFixed(2), 7)}${num(r.full.spread.toFixed(2), 8)}${num(saves(r.full), 8)}  ${num(r.tiny.ms.toFixed(2), 6)}${num(saves(r.tiny), 8)}  ${num(r.main.ms.toFixed(2), 6)}${num(saves(r.main), 8)}${num(r.drawCalls, 12)}${num(r.triangles, 12)}`,
    );
  }
  lines.push('ms: median ms a drawing in bursts; spread: its interquartile range over the batches; tiny: the same at a');
  lines.push('tiny pixel ratio, which leaves the cost of objects and triangles; main: main-thread ms of one drawing.');
  lines.push("?: the saving is inside the noise, so it can't be told from none. Savings don't add up to the whole.");
  if (!isolated) lines.push("WARNING: the page's clock reads only to 0.1 ms here, so the main-thread times are coarse.");
  const wide = base.full.spread / base.full.ms;
  if (wide > WIDE_SPREAD)
    lines.push(
      `WARNING: the spread of the whole is ${Math.round(wide * 100)}% of its median, too wide to trust small differences. Measure on a quiet machine.`,
    );
  return lines;
}

const GRAPHICS = ['low', 'medium', 'high', 'ultra'];
const DEFAULT_VIEW = { flight: ['1280x720', '1'], layers: ['1512x860', '1.5'] };

/**
 * perf-check.mjs's options, from parseArgs values without defaults, checked against `mode`.
 * Returns the options with defaults filled in, or `{ error }`.
 */
export function parseOptions(mode, o, views) {
  const error = (e) => ({ error: e });
  if (!['flight', 'counts', 'layers'].includes(mode)) return error(`unknown mode "${mode ?? ''}"`);
  const only = (key, modes) => o[key] !== undefined && o[key] !== false && !modes.includes(mode);
  for (const [key, modes] of [
    ['seconds', ['flight']],
    ['runs', ['flight']],
    ['trace', ['flight']],
    ['headed', ['flight']],
    ['update', ['counts']],
    ['size', ['flight', 'layers']],
    ['pixel-ratio', ['flight', 'layers']],
    ['views', ['layers']],
    ['slow', ['layers']],
  ]) {
    if (only(key, modes)) return error(`--${key} is for ${modes.join(' and ')} only`);
  }
  const graphics = o.graphics ?? 'high';
  if (!GRAPHICS.includes(graphics)) return error(`--graphics must be one of ${GRAPHICS.join(', ')}`);
  const seconds = Number(o.seconds ?? 60);
  if (!(seconds >= 5)) return error('--seconds must be 5 or more');
  const runs = Number(o.runs ?? 2);
  if (!Number.isInteger(runs) || runs < 1) return error('--runs must be a whole number from 1');
  const [size, ratio] = DEFAULT_VIEW[mode] ?? DEFAULT_VIEW.flight;
  const view = parseView(o.size ?? size, o['pixel-ratio'] ?? ratio);
  if (!view) return error('--size must look like 1512x860, and --pixel-ratio be over 0 and at most 4');
  const picked = o.views === undefined ? views : o.views.split(',').map((v) => v.trim());
  const unknown = picked.filter((v) => !views.includes(v));
  if (unknown.length || !picked.length || new Set(picked).size !== picked.length)
    return error(`--views takes names from ${views.join(',')}, each once`);
  const slow = Number(o.slow ?? 1);
  if (!(slow >= 1 && slow <= 20)) return error('--slow must be from 1 to 20');
  return {
    mode,
    graphics,
    seconds,
    runs,
    view,
    views: picked,
    slow,
    json: o.json,
    shots: o.shots,
    trace: o.trace,
    headed: !!o.headed,
    update: !!o.update,
  };
}
