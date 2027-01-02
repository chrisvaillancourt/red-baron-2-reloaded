// Performance checks on the real game. Starts and stops its own dev server.
//
//   pnpm perf:flight [--seconds 60] [--runs 2]
//     Fly a fixed twelve-aircraft dogfight and report main-thread pauses, shaders compiled in
//     flight and memory allocated. Needs a real GPU and a quiet machine. A run over a limit is
//     repeated (up to --runs), and the check fails only if every run fails. WebGPU pipelines made
//     with the Async calls are listed apart and never fail it, since no frame waits for them.
//     With --trace <dir>, also record all of Chrome's threads. If the flight has a gap between
//     frames, print which threads were busy in it and keep the recording, for ui.perfetto.dev.
//     With --headed, fly in a visible window, whose frames follow the real screen. Leave it uncovered.
//     With --size 1512x860 --pixel-ratio 1.5, draw as many pixels as a real window does
//     (default 1280x720 at 1). The graphics preset still caps the pixel ratio: high at 1.5.
//
//   pnpm perf:counts (ignores --seconds and --runs)
//     Hold the same fight still and count draw calls and triangles from fixed cameras, then set
//     off guns, flak and explosions, and check that no shader compiles after loading. Independent
//     of machine speed, so it also works in a cloud session. After an intended increase, --update rewrites
//     that preset's limits to 5% over what it measured; say why in the commit.
//
//   pnpm perf:layers [--views woods,low] [--slow 6]
//     Hold the same fight still and say what each part of the scene costs to draw, from the same
//     cameras. Draws in bursts, waiting for the GPU once a burst: "everything" twice, the second
//     as the noise floor, and "everything but one part", in a new order each batch.
//     "ground painting" leaves out the painted ground's update (a view held still paints nothing), and "ground
//     repainted" marks every level stale before each drawing, so each paints a budget of texels: its cost.
//     Default size 1512x860 at 1.5, a real window. Needs a real GPU and a quiet machine. --slow slows
//     the main thread that many times, to stand in for a weak processor.
//
// All: [--graphics low|medium|high|ultra] [--renderer webgpu|webgl] [--json <file>] [--shots <dir>]
// --renderer forces a backend (the game's ?renderer=); without it the game picks, as for a player.
// --ground computed|painted sets the game's ?ground= (computed: the ground pattern for every pixel, as
// before visuals plan step 3).
// Exit 0 = within tools/playtest/perf-limits.json (layers has no limits), 1 = over a limit, 2 = could not measure.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { automationLaunchOptions, disableGamepads, waitForFlightReady } from './browser-automation.mjs';
import { busyThreads, readTrace, START_MARK, startTrace } from './chrome-trace.mjs';
import { graphicsProbe } from './graphics-probe.mjs';
import { HEDGES, measureLayers as drawLayers, settleView, VIEWS, WOODS } from './perf-page.mjs';
import {
  blindProbe,
  formatLayers,
  judgeCounts,
  judgeFlight,
  judgeLoading,
  layerRows,
  parseOptions,
  partialDrawing,
  PAUSE_MS,
  summarizeFlight,
} from './perf-summary.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LIMITS_FILE = new URL('./perf-limits.json', import.meta.url);
const LIMITS = JSON.parse(readFileSync(LIMITS_FILE, 'utf8'));
const SEED = 1917;
// Trees and towns stream in a few a frame, so a view takes minutes to settle at 1 fps.
const SETTLE_MS = 300_000;
const FIGHT = {
  playerAircraft: 'sopwith_camel',
  enemyAircraft: 'fokker_dvii',
  enemyCount: 8,
  wingmen: 3,
  enemySkill: 'veteran',
  wingmanSkill: 'veteran',
  altitudeM: 1500,
  startPosition: 'head-on',
  timeOfDay: 'afternoon',
  cloudCover: 0.45,
  type: 'dogfight',
  date: '1918-08-08',
};

/**
 * Runs in the page before the app, after `graphicsProbe`: times every animation frame and names the shaders built in it.
 * With `hold`, the flight is frozen before its first frame, so a slow machine sees the same scene.
 */
function probe({ hold, startMark }) {
  // `loading`: the pipelines made before the first frame of the flight, as `{ name, blocking }`.
  const p = (window.__perf = { on: false, start: 0, last: 0, frames: [], loading: [] });
  let current = null;
  if (hold) {
    let rb2;
    Object.defineProperty(window, '__rb2', {
      configurable: true,
      get: () => rb2,
      set: (v) => {
        rb2 = v;
        if (!v?.session) return;
        v.session.freeze(true);
        p.loading.push(...window.__graphics.takeEach()); // the loading screen's own
        p.on = true;
      },
    });
  }
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    raf((ts) => {
      if (!p.on) {
        p.loading.push(...window.__graphics.takeEach());
        return callback(ts);
      }
      if (current?.ts !== ts) {
        if (!p.start) {
          p.start = ts;
          performance.mark(startMark, { startTime: ts }); // lines a trace up with the times reported here
        }
        current = { ts, t: ts - p.start, gap: p.last ? ts - p.last : 0, work: 0, heap: 0, shaders: [], asyncShaders: [] };
        p.last = ts;
        p.frames.push(current);
      }
      const t0 = performance.now();
      try {
        callback(ts);
      } finally {
        current.work += performance.now() - t0;
        current.heap = performance.memory.usedJSHeapSize; // Chrome only; throws elsewhere rather than reading 0
        current.paint = window.__rb2render?.lastCpu?.paint ?? 0;
        for (const s of window.__graphics.takeEach()) (s.blocking ? current.shaders : current.asyncShaders).push(s.name);
      }
    });
}

/**
 * A probe that saw no graphics device, or no shader built while loading, would report no shader
 * compiles whatever the game did: that is "could not measure", never a pass.
 */
function assertProbeSaw(seen, afterLoading) {
  console.log(`graphics probe: ${seen.devices.ever} devices made, ${seen.shadersBuilt - afterLoading} shaders built while loading`);
  const blind = blindProbe(seen, afterLoading);
  if (blind) throw new Error(blind);
}

async function startFight(browser, url, { graphics, view: { width, height, pixelRatio } }, hold = false) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: pixelRatio });
  await disableGamepads(context);
  await context.addInitScript(graphicsProbe);
  await context.addInitScript(probe, { hold, startMark: START_MARK });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: 30_000 });
  await page.evaluate(
    ({ fight, seed, graphics }) => {
      const s = window.__rb2.services;
      const settings = structuredClone(s.getSettings());
      settings.graphics = graphics;
      settings.showTutorialHints = false;
      settings.realism.invulnerable = true; // the fight must outlast the measurement
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;z-index:1000';
      document.body.appendChild(host);
      const began = performance.now();
      const wait = () => (window.__rb2.session ? (window.__loadMs = performance.now() - began) : setTimeout(wait, 5));
      wait();
      s.launcher.fly(s.campaign.buildQuickMission(fight, seed), settings, host).catch((e) => {
        window.__flightError = String(e);
      });
    },
    { fight: FIGHT, seed: SEED, graphics },
  );
  await waitForFlightReady(page);
  // No limit: it depends on the machine and on what else runs. An idle M3 Max takes 1.3 to 1.8 s (F-162).
  console.log(`flight loaded in ${((await page.evaluate(() => window.__loadMs)) / 1000).toFixed(1)} s`);
  return { context, page, errors };
}

/** A flight that crashed or finished must never be judged: the menu behind it draws frames too. */
async function assertStillFlying(page, errors) {
  const state = await page.evaluate(() => ({ alive: !!window.__rb2.session, error: window.__flightError }));
  if (errors.length) throw new Error(`The page threw: ${errors[0]}`);
  if (state.error) throw new Error(`The flight failed: ${state.error}`);
  if (!state.alive) throw new Error('The flight ended early.');
}

async function measureFlight(browser, url, { seconds, graphics, view, shoot, traced }) {
  const { context, page, errors } = await startFight(browser, url, { graphics, view });
  try {
    const trace = traced ? await startTrace(browser) : null;
    await page.evaluate(() => {
      window.__perf.on = true;
    });
    // The player flies straight on, fires in bursts and looks about, so guns, tracers and every view are used.
    const views = ['viewChase', 'viewPadlock', 'viewFlyby', 'viewCockpit'];
    const end = Date.now() + seconds * 1000 + 500;
    for (let i = 0; Date.now() < end; i++) {
      await page.keyboard.down('Space');
      await page.waitForTimeout(Math.min(1500, Math.max(0, end - Date.now())));
      await page.keyboard.up('Space');
      await page.waitForTimeout(Math.min(2500, Math.max(0, end - Date.now())));
      if (i % 2) await page.evaluate((v) => window.__rb2.session?.command(v), views[(i >> 1) % views.length]);
    }
    const { frames, began, drawn, seen } = await page.evaluate(() => {
      const p = window.__perf;
      p.on = false;
      const canvas = window.__rb2render?.renderer.domElement;
      const drawn = canvas && `${canvas.width}x${canvas.height}`;
      return { frames: p.frames, began: performance.timeOrigin + p.start, drawn, seen: window.__graphics.snapshot() };
    });
    const recording = await trace?.stop();
    await assertStillFlying(page, errors);
    assertProbeSaw(
      seen,
      frames.reduce((n, f) => n + f.shaders.length + f.asyncShaders.length, 0),
    );
    await shoot?.(page, 'end');
    return { summary: { drawn, ...summarizeFlight(frames) }, began, recording };
  } finally {
    await context.close();
  }
}

async function measureCounts(browser, url, { graphics, view, shoot }) {
  const { context, page, errors } = await startFight(browser, url, { graphics, view }, true);
  try {
    const views = {};
    for (const name of VIEWS) {
      views[name] = await page.evaluate(settleView, { name, woods: WOODS, hedges: HEDGES, timeoutMs: SETTLE_MS });
      await shoot?.(page, name);
    }
    await page.evaluate(async () => {
      const session = window.__rb2.session;
      const world = window.__rb2render;
      const V = session.player.state.position.constructor;
      const Q = session.player.state.orientation;
      const at = session.player.state.position.clone();
      const from = (x, y, z) => new V(x, y, z).applyQuaternion(Q).add(at);
      // Every effect a fight can start, in view of the player.
      world.debugCameraHook = null;
      session.command('viewChase');
      session.freeze(false);
      const p = from(0, 5, -80);
      const ground = from(0, 0, -400);
      ground.y = session.world.groundHeightAt(ground.x, ground.z);
      world.effects.muzzleFlash(p);
      world.effects.sparks(p, 12);
      world.effects.splinters(p, 8, true);
      world.effects.flak(p, true);
      world.effects.explosion(p, 3, false);
      world.effects.bombBurst(ground.x, ground.y, ground.z, 50, false);
    });
    const drawMore = async (n) => {
      const drawn = await page.evaluate(() => window.__perf.frames.length);
      await page.waitForFunction((to) => window.__perf.frames.length >= to, drawn + n, { timeout: 60_000 });
    };
    await page.keyboard.down('Space');
    await drawMore(12);
    await page.keyboard.up('Space');
    await assertStillFlying(page, errors);
    await page.evaluate(() => window.__rb2.session.command('viewCockpit'));
    await drawMore(6);
    await assertStillFlying(page, errors);
    const { shaders, asyncShaders, seen, loading, backend } = await page.evaluate(() => ({
      shaders: window.__perf.frames.flatMap((f) => f.shaders),
      asyncShaders: window.__perf.frames.flatMap((f) => f.asyncShaders),
      seen: window.__graphics.snapshot(),
      loading: window.__perf.loading,
      backend: window.__rb2render.info.backend,
    }));
    assertProbeSaw(seen, shaders.length + asyncShaders.length);
    await shoot?.(page, 'effects');
    return { views, shaders, asyncShaders, loading, backend };
  } finally {
    await context.close();
  }
}

async function measureLayers(browser, url, { graphics, view, views, slow, shoot }) {
  const { context, page, errors } = await startFight(browser, url, { graphics, view }, true);
  try {
    const cdp = slow > 1 ? await context.newCDPSession(page) : null;
    const out = {};
    for (const name of views) {
      const counted = await page.evaluate(settleView, { name, woods: WOODS, hedges: HEDGES, timeoutMs: SETTLE_MS });
      await shoot?.(page, name);
      await cdp?.send('Emulation.setCPUThrottlingRate', { rate: slow });
      try {
        const m = await page.evaluate(drawLayers, { batches: 7, perBatch: 24, singles: 10, tinyRatio: 0.05 });
        const partial = partialDrawing(m.midBurst, counted);
        if (partial) throw new Error(`${name}: ${partial}`);
        out[name] = {
          drawn: m.drawn,
          isolated: m.isolated,
          counted,
          rows: layerRows(m.variants),
          texelsPerDrawing: m.texelsPerDrawing,
          repaintedPerDrawing: m.repaintedPerDrawing,
        };
      } finally {
        await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      }
      await assertStillFlying(page, errors);
      console.log(formatLayers({ name, graphics, slow, ...out[name] }, out[name].rows).join('\n'));
      const texels = out[name].texelsPerDrawing;
      if (texels !== null)
        console.log(`ground painting: ${texels.toLocaleString('en-US')} texels painted a drawing of the view held still`);
      const repainted = out[name].repaintedPerDrawing;
      if (repainted !== null)
        console.log(
          `ground repainted: ${repainted.toLocaleString('en-US')} texels painted a drawing (its saving, negative, is their cost)`,
        );
      console.log('');
    }
    return out;
  } finally {
    await context.close();
  }
}

function printFlight(s) {
  console.log(
    `${s.seconds} s, ${s.frames} frames of ${s.drawn} pixels; fps p50 ${s.fps.p50}, p95 ${s.fps.p95}; frame work p50 ${s.frameMs.p50}, p95 ${s.frameMs.p95}, p99 ${s.frameMs.p99}, longest ${s.longestFrameMs} ms`,
  );
  console.log(
    `pauses over ${PAUSE_MS} ms: ${s.pauses.length}; late frames: ${s.late.length} (longest gap ${s.longestGapMs} ms); allocated ${s.allocMBPerSecond} MB/s, ${s.collections} collections`,
  );
  if (s.paintMs) console.log(`painting the ground, main thread: p50 ${s.paintMs.p50}, p99 ${s.paintMs.p99}, worst ${s.paintMs.max} ms`);
  for (const p of s.pauses.slice(0, 8))
    console.log(`  ${(p.t / 1000).toFixed(1)} s: ${p.ms} ms${p.shaders.length ? `, compiled ${p.shaders.join(', ')}` : ''}`);
  for (const g of s.late.slice(0, 8)) console.log(`  ${(g.t / 1000).toFixed(1)} s: ${g.ms} ms between frames`);
  if (s.asyncShaders.length)
    console.log(`pipelines made in the background, which no frame waits for: ${s.asyncShaders.map((x) => x.name).join(', ')}`);
}

/** Keep the recording of a flight with gaps and say what Chrome was doing in each. */
function explainGaps(s, began, recording) {
  if (!s.late.length) return;
  const file = resolve(o.trace, `flight-${new Date(began).toISOString().replace(/[:.]/g, '-')}.json.gz`);
  writeFileSync(file, recording); // before reading it: a trace too big to read here still opens elsewhere
  console.log(`  trace: ${file}`);
  const events = readTrace(recording);
  for (const gap of s.late) {
    gap.clock = new Date(began + gap.t).toISOString(); // to look up in the system log
    gap.threads = busyThreads(events, gap);
    console.log(`  the ${gap.ms} ms before ${(gap.t / 1000).toFixed(1)} s (${gap.clock}):`);
    for (const { thread, busyMs, usualMs, longest } of gap.threads.slice(0, 6)) {
      console.log(
        `    ${thread}: busy ${busyMs} ms (usually ${usualMs}); longest ${longest.ms} ms, ${longest.cpuMs} on the processor: ${longest.what}`,
      );
    }
  }
}

const USAGE =
  'Usage: perf-check.mjs flight|counts|layers [--seconds 60] [--runs 2] [--graphics low|medium|high|ultra] [--renderer webgpu|webgl] [--ground computed|painted] [--json <file>] [--shots <dir>] [--trace <dir>] [--headed] [--size 1512x860] [--pixel-ratio 1.5] [--update] [--views woods,low] [--slow 6]';
let o;
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      seconds: { type: 'string' },
      runs: { type: 'string' },
      graphics: { type: 'string' },
      renderer: { type: 'string' },
      ground: { type: 'string' },
      json: { type: 'string' },
      shots: { type: 'string' },
      trace: { type: 'string' },
      headed: { type: 'boolean' },
      size: { type: 'string' },
      'pixel-ratio': { type: 'string' },
      update: { type: 'boolean' },
      views: { type: 'string' },
      slow: { type: 'string' },
    },
  });
  o = positionals.length > 1 ? { error: 'one mode only' } : parseOptions(positionals[0], values, VIEWS);
} catch (e) {
  o = { error: e.message };
}
if (o.error) {
  console.error(`${o.error}\n${USAGE}`);
  process.exit(2);
}
const { mode, seconds, runs, view } = o;

const shoot = o.shots && ((page, name) => page.screenshot({ path: resolve(o.shots, `${mode}-${name}.png`) }));

// Scripted flights must not reach the human's playtests/inbox/ (vite.config.ts reads this).
process.env.RB2R_REPORTS_DIR = resolve(ROOT, 'tools/dev/scratch/perf/flight-reports');
let server;
let browser;
let code = 2;
try {
  // Port 0: any free port, so this never meets another checkout's server.
  // Layers times single drawings: an isolated page's clock reads in microseconds, not tenths of a millisecond.
  const headers = mode === 'layers' ? { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } : {};
  server = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { port: 0, strictPort: false, host: '127.0.0.1', hmr: false, headers },
  });
  await server.listen();
  const forced = new URLSearchParams({ ...(o.renderer ? { renderer: o.renderer } : {}), ...(o.ground ? { ground: o.ground } : {}) });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/${forced.size ? `?${forced}` : ''}`;
  // Playwright mutes only a headless browser.
  browser = await chromium.launch({ ...automationLaunchOptions(['--enable-precise-memory-info', '--mute-audio']), headless: !o.headed });
  let failures = [];
  const report = {
    mode,
    graphics: o.graphics,
    renderer: o.renderer ?? 'automatic',
    ground: o.ground ?? 'painted',
    view,
    seed: SEED,
    runs: [],
  };
  if (mode === 'flight') {
    if (o.trace) mkdirSync(o.trace, { recursive: true });
    for (let run = 1; run <= runs; run++) {
      const {
        summary: s,
        began,
        recording,
      } = await measureFlight(browser, url, { seconds, graphics: o.graphics, view, shoot, traced: !!o.trace });
      console.log(`Run ${run} (${o.graphics}${o.headed ? ', visible window' : ''})`);
      printFlight(s);
      if (recording) explainGaps(s, began, recording);
      failures = judgeFlight(s, LIMITS.flight, seconds);
      report.runs.push({ ...s, failures });
      if (!failures.length) break;
      console.log(`  over: ${failures.join('; ')}`);
    }
  } else if (mode === 'layers') {
    report.views = await measureLayers(browser, url, { graphics: o.graphics, view, views: o.views, slow: o.slow, shoot });
    report.slow = o.slow;
  } else {
    const c = await measureCounts(browser, url, { graphics: o.graphics, view, shoot });
    report.runs.push(c);
    for (const [name, v] of Object.entries(c.views))
      console.log(`${name.padEnd(8)} ${String(v.drawCalls).padStart(5)} draw calls  ${String(v.triangles).padStart(9)} triangles`);
    const blocking = c.loading.filter((p) => p.blocking);
    console.log(
      c.backend === 'webgpu'
        ? `pipelines made while loading: ${c.loading.length}, ${blocking.length} of them the blocking way${blocking.length ? ` (${blocking.map((p) => p.name).join(', ')})` : ''}`
        : `programs linked while loading: ${c.loading.length} (the fallback's can't be told apart)`,
    );
    console.log(`shaders compiled after loading: ${c.shaders.length ? c.shaders.join(', ') : 'none'}`);
    if (c.asyncShaders.length) console.log(`pipelines made in parallel after loading: ${c.asyncShaders.join(', ')}`);
    if (o.update) {
      const over = (n) => Math.ceil(n * 1.05);
      LIMITS.counts[o.graphics] = Object.fromEntries(
        Object.entries(c.views).map(([name, v]) => [name, { drawCalls: over(v.drawCalls), triangles: over(v.triangles) }]),
      );
      writeFileSync(LIMITS_FILE, `${JSON.stringify(LIMITS, null, 2)}\n`);
    }
    const limits = LIMITS.counts[o.graphics];
    if (!limits) throw new Error(`perf-limits.json has no counts for "${o.graphics}".`);
    failures = judgeCounts(c.views, limits);
    // On a first load the graphics process compiles blocking pipelines one after another (docs/world.md, "Warm-up").
    const slow = c.backend === 'webgpu' ? judgeLoading(c.loading, LIMITS.loadingBlocking) : null;
    if (slow) failures.push(slow);
    if (c.shaders.length) failures.push(`${c.shaders.length} shaders compiled after loading: ${c.shaders.join(', ')}`);
    // Made in parallel, but in flight: what needs it is left out of the frames until it is built.
    if (c.asyncShaders.length)
      failures.push(`${c.asyncShaders.length} pipelines made in parallel after loading: ${c.asyncShaders.join(', ')}`);
  }
  if (o.json) {
    mkdirSync(dirname(resolve(o.json)), { recursive: true });
    writeFileSync(o.json, `${JSON.stringify({ ...report, failures }, null, 2)}\n`);
  }
  console.log(failures.length ? `FAIL: ${failures.join('; ')}` : 'OK');
  code = failures.length ? 1 : 0;
} catch (e) {
  console.error(`Could not measure: ${e.message}`);
} finally {
  await browser?.close();
  await server?.close();
}
process.exit(code);
