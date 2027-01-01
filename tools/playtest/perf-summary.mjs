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
