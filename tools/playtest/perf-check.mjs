// Performance checks on the real game. Starts and stops its own dev server.
//
//   pnpm perf:flight [--seconds 60] [--runs 2]
//     Fly a fixed twelve-aircraft dogfight and report main-thread pauses, shaders compiled in
//     flight and memory allocated. Needs a real GPU and a quiet machine. A run over a limit is
//     repeated (up to --runs), and the check fails only if every run fails.
//     With --trace <dir>, also record all of Chrome's threads. If the flight has a gap between
//     frames, print which threads were busy in it and keep the recording, for ui.perfetto.dev.
//     With --headed, fly in a visible window, whose frames follow the real screen. Leave it uncovered.
//     With --size 1512x860 --pixel-ratio 1.5, draw as many pixels as a real window does
//     (default 1280x720 at 1). The graphics preset still caps the pixel ratio: high at 1.5.
//
//   pnpm perf:counts
//     Hold the same fight still and count draw calls and triangles from fixed cameras, then set
//     off guns, flak and explosions, and check that no shader compiles after loading. Independent
//     of machine speed, so it also works in a cloud session. After an intended increase, --update rewrites
//     that preset's limits to 5% over what it measured; say why in the commit.
//
// Both: [--graphics low|medium|high|ultra] [--json <file>] [--shots <dir>]
// Exit 0 = within tools/playtest/perf-limits.json, 1 = over a limit, 2 = could not measure.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { automationLaunchOptions, disableGamepads, waitForFlightReady } from './browser-automation.mjs';
import { busyThreads, readTrace, START_MARK, startTrace } from './chrome-trace.mjs';
import { graphicsProbe } from './graphics-probe.mjs';
import { judgeCounts, judgeFlight, parseView, PAUSE_MS, summarizeFlight } from './perf-summary.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LIMITS_FILE = new URL('./perf-limits.json', import.meta.url);
const LIMITS = JSON.parse(readFileSync(LIMITS_FILE, 'utf8'));
const SEED = 1917;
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
  const p = (window.__perf = { on: false, start: 0, last: 0, frames: [] });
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
        window.__graphics.take(); // the loading screen's own
        p.on = true;
      },
    });
  }
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    raf((ts) => {
      if (!p.on) {
        window.__graphics.take();
        return callback(ts);
      }
      if (current?.ts !== ts) {
        if (!p.start) {
          p.start = ts;
          performance.mark(startMark, { startTime: ts }); // lines a trace up with the times reported here
        }
        current = { ts, t: ts - p.start, gap: p.last ? ts - p.last : 0, work: 0, heap: 0, shaders: [] };
        p.last = ts;
        p.frames.push(current);
      }
      const t0 = performance.now();
      try {
        callback(ts);
      } finally {
        current.work += performance.now() - t0;
        current.heap = performance.memory.usedJSHeapSize; // Chrome only; throws elsewhere rather than reading 0
        current.shaders.push(...window.__graphics.take());
      }
    });
}

/**
 * A probe that saw no graphics device, or no shader built while loading, would report no shader
 * compiles whatever the game did: that is "could not measure", never a pass.
 */
function assertProbeSaw({ devices, shadersBuilt }, shaders) {
  const loading = shadersBuilt - shaders.length;
  console.log(`graphics probe: ${devices.ever} devices made, ${loading} shaders built while loading`);
  if (!devices.ever || !loading)
    throw new Error(
      `the graphics probe is blind (${devices.ever} devices, ${loading} shaders while loading): the game draws through something it does not wrap`,
    );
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
      s.launcher.fly(s.campaign.buildQuickMission(fight, seed), settings, host).catch((e) => {
        window.__flightError = String(e);
      });
    },
    { fight: FIGHT, seed: SEED, graphics },
  );
  await waitForFlightReady(page);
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
      frames.flatMap((f) => f.shaders),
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
    if (shoot) await page.exposeFunction('__shoot', (name) => shoot(page, name));
    const views = await page.evaluate(async () => {
      const session = window.__rb2.session;
      const world = window.__rb2render;
      const V = session.player.state.position.constructor;
      const Q = session.player.state.orientation;
      const at = session.player.state.position.clone();
      const from = (x, y, z) => new V(x, y, z).applyQuaternion(Q).add(at);
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
      const cameras = {
        cockpit: null,
        chase: [from(0, 6, 28), from(0, 0, -60)],
        fight: [from(60, 40, 160), from(0, 0, -900)],
        down: [from(0, -10, -40), from(0, 0, -700).setY(0)], // clear of the player's own aircraft
        low: [
          from(0, 0, 0).setY(session.world.groundHeightAt(at.x, at.z) + 60),
          from(0, 0, -900).setY(session.world.groundHeightAt(at.x, at.z) + 20),
        ],
      };
      const out = {};
      for (const [name, cam] of Object.entries(cameras)) {
        session.command(cam ? 'viewChase' : 'viewCockpit');
        world.debugCameraHook =
          cam &&
          ((c) => {
            c.position.copy(cam[0]);
            c.up.set(0, 1, 0);
            c.lookAt(cam[1]);
          });
        // Settled: nothing left to stream in, and the same counts three frames running.
        let same = 0;
        let last = '';
        const t0 = performance.now();
        while (same < 3) {
          // Trees and towns stream in a few a frame, so this takes minutes at 1 fps.
          if (performance.now() - t0 > 300_000) throw new Error(`View "${name}" never settled.`);
          await frame();
          const s = world.stats();
          const now = `${s.drawCalls}/${s.triangles}`;
          const idle = s.terrainPending === 0 && world.trees.pendingCount === 0 && world.towns.pendingCount === 0;
          same = idle && now === last ? same + 1 : 0;
          last = now;
          out[name] = { drawCalls: s.drawCalls, triangles: s.triangles };
        }
        await window.__shoot?.(name);
      }
      // Every effect a fight can start, in view of the last camera.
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
      return out;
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
    const { shaders, seen } = await page.evaluate(() => ({
      shaders: window.__perf.frames.flatMap((f) => f.shaders),
      seen: window.__graphics.snapshot(),
    }));
    assertProbeSaw(seen, shaders);
    await shoot?.(page, 'effects');
    return { views, shaders };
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
  for (const p of s.pauses.slice(0, 8))
    console.log(`  ${(p.t / 1000).toFixed(1)} s: ${p.ms} ms${p.shaders.length ? `, compiled ${p.shaders.join(', ')}` : ''}`);
  for (const g of s.late.slice(0, 8)) console.log(`  ${(g.t / 1000).toFixed(1)} s: ${g.ms} ms between frames`);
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

const {
  values: o,
  positionals: [mode],
} = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: 'string', default: '60' },
    runs: { type: 'string', default: '2' },
    graphics: { type: 'string', default: 'high' },
    json: { type: 'string' },
    shots: { type: 'string' },
    trace: { type: 'string' },
    headed: { type: 'boolean', default: false },
    size: { type: 'string', default: '1280x720' },
    'pixel-ratio': { type: 'string', default: '1' },
    update: { type: 'boolean', default: false },
  },
});
const seconds = Number(o.seconds);
const runs = Number(o.runs);
const view = parseView(o.size, o['pixel-ratio']);
const sized = o.size !== '1280x720' || o['pixel-ratio'] !== '1';
if (
  !view ||
  (sized && mode !== 'flight') ||
  !['flight', 'counts'].includes(mode) ||
  (o.update && mode !== 'counts') ||
  ((o.trace || o.headed) && mode !== 'flight') ||
  !(seconds >= 5) ||
  !(runs >= 1) ||
  !['low', 'medium', 'high', 'ultra'].includes(o.graphics)
) {
  console.error(
    'Usage: perf-check.mjs flight|counts [--seconds 60] [--runs 2] [--graphics low|medium|high|ultra] [--json <file>] [--shots <dir>] [--trace <dir>] [--headed] [--size 1512x860] [--pixel-ratio 1.5] [--update]',
  );
  process.exit(2);
}

const shoot = o.shots && ((page, name) => page.screenshot({ path: resolve(o.shots, `${mode}-${name}.png`) }));

// Scripted flights must not reach the human's playtests/inbox/ (vite.config.ts reads this).
process.env.RB2R_REPORTS_DIR = resolve(ROOT, 'tools/dev/scratch/perf/flight-reports');
let server;
let browser;
let code = 2;
try {
  // Port 0: any free port, so this never meets another checkout's server.
  server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0, strictPort: false, host: '127.0.0.1', hmr: false } });
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
  // Playwright mutes only a headless browser.
  browser = await chromium.launch({ ...automationLaunchOptions(['--enable-precise-memory-info', '--mute-audio']), headless: !o.headed });
  let failures = [];
  const report = { mode, graphics: o.graphics, view, seed: SEED, runs: [] };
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
  } else {
    const c = await measureCounts(browser, url, { graphics: o.graphics, view, shoot });
    report.runs.push(c);
    for (const [name, v] of Object.entries(c.views))
      console.log(`${name.padEnd(8)} ${String(v.drawCalls).padStart(5)} draw calls  ${String(v.triangles).padStart(9)} triangles`);
    console.log(`shaders compiled after loading: ${c.shaders.length ? c.shaders.join(', ') : 'none'}`);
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
    if (c.shaders.length) failures.push(`${c.shaders.length} shaders compiled after loading: ${c.shaders.join(', ')}`);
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
