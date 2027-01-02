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
 *   shaders names of the shader programs and pipelines built since the previous frame in a way
 *           that makes a frame wait for them
 *   asyncShaders (optional) names of the WebGPU pipelines made asynchronously since then, which don't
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
    asyncShaders: frames.flatMap((f) => (f.asyncShaders ?? []).map((name) => ({ t: Math.round(f.t), name }))),
    allocMBPerSecond: seconds > 0 ? round(grown / MB / seconds) : 0,
    collections,
    // Main-thread ms of painting the ground (the painted ground, visuals plan step 3), when the game reports it.
    ...(frames.some((f) => f.paint > 0) ? { paintMs: paintSpread(frames.map((f) => f.paint ?? 0)) } : {}),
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

/**
 * What is wrong with a graphics probe (graphics-probe.mjs) that saw no graphics device, or no shader
 * built while the flight loaded, from its `snapshot()` and the number of shaders it saw built after
 * loading; null when it saw both. A blind probe would report no late shader whatever the game did.
 */
export function blindProbe({ devices, shadersBuilt }, afterLoading) {
  const loading = shadersBuilt - afterLoading;
  if (devices.ever > 0 && loading > 0) return null;
  return `the graphics probe is blind (${devices.ever} devices, ${loading} shaders while loading): the game draws through something it does not wrap`;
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

/** The second, identical drawing of the whole scene in measureLayers: the noise floor of each column. */
export const AGAIN = 'everything again';
const COLUMNS = { full: 'full', tiny: 'tiny', main: 'mainMs' };

/**
 * One row for each variant of measureLayers (perf-page.mjs), "everything" and its repeat first:
 * each timing with what leaving the part out saved, and whether that saving is real. The repeat
 * draws the same as "everything", so how far apart the two come out is the floor of each column.
 * A saving is real when its spread clears the whole's and it is over twice that floor.
 */
export function layerRows(variants) {
  const base = variants.everything;
  const again = variants[AGAIN];
  if (!base || !again) throw new Error(`No "everything" and "${AGAIN}" to compare with.`);
  const b = Object.fromEntries(Object.entries(COLUMNS).map(([k, key]) => [k, summarizeTimes(base[key])]));
  const floor = Object.fromEntries(Object.entries(COLUMNS).map(([k, key]) => [k, Math.abs(b[k].ms - summarizeTimes(again[key]).ms)]));
  const parts = ['everything', AGAIN, ...Object.keys(variants).filter((p) => p !== 'everything' && p !== AGAIN)];
  return parts.map((part) => {
    const v = variants[part];
    const row = { part, drawCalls: v.counts.drawCalls, triangles: v.counts.triangles };
    for (const [k, key] of Object.entries(COLUMNS)) {
      const t = summarizeTimes(v[key]);
      const saves = b[k].ms - t.ms;
      row[k] = { ms: round2(t.ms), spread: round2(t.high - t.low) };
      if (part === AGAIN) Object.assign(row[k], { saves: round2(saves), trusted: false, floor: round2(floor[k]), apart: differs(b[k], t) });
      else if (part !== 'everything')
        Object.assign(row[k], { saves: round2(saves), trusted: differs(b[k], t) && Math.abs(saves) > 2 * floor[k] });
    }
    return row;
  });
}
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * Whether the bursts of "everything" drew the whole scene, judged from one drawing in the middle of
 * a burst against a game frame of the settled view. A renderer that draws some passes only once a
 * frame (WebGPURenderer's shadow maps and scene passes, when its frame is not advanced) would
 * otherwise time a fraction of the scene. Returns what is wrong, or null.
 */
export function partialDrawing(drawn, frame) {
  if (drawn.drawCalls >= frame.drawCalls && drawn.triangles >= frame.triangles) return null;
  return `a drawing in the middle of a burst made ${drawn.drawCalls} draw calls and ${drawn.triangles} triangles, a game frame of the same view ${frame.drawCalls} and ${frame.triangles}: the bursts do not draw the whole scene every time, so their times would be too low`;
}

/** The table perf:layers prints for one view, as lines. */
export function formatLayers({ name, graphics, drawn, slow, isolated = true }, rows) {
  const base = rows[0];
  const again = rows.find((r) => r.part === AGAIN);
  const num = (v, w) => String(v).padStart(w);
  const saves = (c) => (c.saves === undefined ? '-' : `${c.saves.toFixed(2)}${c.trusted || c.floor !== undefined ? ' ' : '?'}`);
  const label = (part) => (part === 'everything' ? 'nothing' : part === AGAIN ? 'nothing, again' : part);
  const lines = [
    `${name}: ${graphics}, ${drawn} pixels${slow > 1 ? `, main thread slowed ${slow}x` : ''}; ${base.full.ms} ms a drawing, ${base.drawCalls} draw calls, ${base.triangles.toLocaleString('en-US')} triangles`,
    `${'left out'.padEnd(20)}${num('ms', 7)}${num('spread', 8)}${num('saves', 8)}  ${num('tiny', 6)}${num('saves', 8)}  ${num('main', 6)}${num('saves', 8)}${num('draw calls', 12)}${num('triangles', 12)}`,
  ];
  for (const r of rows) {
    lines.push(
      `${label(r.part).padEnd(20)}${num(r.full.ms.toFixed(2), 7)}${num(r.full.spread.toFixed(2), 8)}${num(saves(r.full), 8)}  ${num(r.tiny.ms.toFixed(2), 6)}${num(saves(r.tiny), 8)}  ${num(r.main.ms.toFixed(2), 6)}${num(saves(r.main), 8)}${num(r.drawCalls, 12)}${num(r.triangles, 12)}`,
    );
  }
  lines.push(
    `${'floor'.padEnd(20)}${num(again.full.floor.toFixed(2), 23)}  ${num(again.tiny.floor.toFixed(2), 14)}  ${num(again.main.floor.toFixed(2), 14)}`,
  );
  lines.push('ms: median ms a drawing in bursts; spread: its interquartile range over the batches; tiny: the same at a');
  lines.push('tiny pixel ratio, which leaves the cost of objects and triangles; main: main-thread ms of one drawing.');
  lines.push('floor: how far apart "nothing" and "nothing, again", which draw the same, came out. Each batch draws');
  lines.push("the parts in a new order. ?: the saving's spread overlaps the whole's, or it is under twice the floor,");
  lines.push("so it can't be told from none. Savings don't add up to the whole.");
  if (!isolated) lines.push("WARNING: the page's clock reads only to 0.1 ms here, so the main-thread times are coarse.");
  const wide = base.full.spread / base.full.ms;
  if (wide > WIDE_SPREAD)
    lines.push(
      `WARNING: the spread of the whole is ${Math.round(wide * 100)}% of its median, too wide to trust small differences. Measure on a quiet machine.`,
    );
  const apart = Object.keys(COLUMNS).filter((k) => again[k].apart);
  if (apart.length)
    lines.push(
      `WARNING: the two identical drawings came out further apart than their spreads (${apart.join(', ')}): something besides the part left out changed between batches.`,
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
  // Counts draws a fixed view and ignores --seconds, --runs and a --size that is already its own, as it always has.
  const [size, ratio] = DEFAULT_VIEW[mode] ?? DEFAULT_VIEW.flight;
  const ignored = mode === 'counts' ? { seconds: true, runs: true, size: o.size === size, 'pixel-ratio': o['pixel-ratio'] === ratio } : {};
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
    if (only(key, modes) && !ignored[key]) return error(`--${key} is for ${modes.join(' and ')} only`);
  }
  if (o.renderer !== undefined && !['webgpu', 'webgl'].includes(o.renderer)) return error('--renderer must be webgpu or webgl');
  if (o.ground !== undefined && !['computed', 'painted'].includes(o.ground)) return error('--ground must be computed or painted');
  const graphics = o.graphics ?? 'high';
  if (!GRAPHICS.includes(graphics)) return error(`--graphics must be one of ${GRAPHICS.join(', ')}`);
  const seconds = Number(o.seconds ?? 60);
  if (!(seconds >= 5)) return error('--seconds must be 5 or more');
  const runs = Number(o.runs ?? 2);
  if (!Number.isInteger(runs) || runs < 1) return error('--runs must be a whole number from 1');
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
    renderer: o.renderer,
    ground: o.ground,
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

/** Median, 99th percentile and the worst, of per-frame milliseconds. */
function paintSpread(ms) {
  const s = [...ms].sort((a, b) => a - b);
  const at = (q) => round2(s[Math.min(s.length - 1, Math.floor(q * s.length))]);
  return { p50: at(0.5), p99: at(0.99), max: round2(s.at(-1)) };
}

/**
 * Pipelines made while a flight loaded (`{ name, blocking }` from the graphics probe): a failure when more than `limit`
 * were made the blocking way, each of which the graphics process compiles one after another on a first load
 * (docs/world.md, "Warm-up"), or when none was made in parallel, which means the probe saw no warm-up at all.
 */
export function judgeLoading(pipelines, limit) {
  const blocking = pipelines.filter((p) => p.blocking).map((p) => p.name);
  if (pipelines.length === blocking.length)
    return `${blocking.length} pipelines made while loading, none in parallel: no warm-up drawing was seen`;
  if (blocking.length <= limit) return null;
  return `${blocking.length} pipelines made the blocking way while loading (at most ${limit}): ${blocking.join(', ')}`;
}
