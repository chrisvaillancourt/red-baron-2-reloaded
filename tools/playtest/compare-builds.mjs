// Show two versions of the game side by side: the same fixed scenes drawn by each, as labelled
// pictures with a measured difference, or as one film. For the before-and-after examples of
// docs/visuals.md, and for showing that a change of renderer leaves the picture alone.
//
//   pnpm compare:builds --before ../other-worktree [--after .] [--scenes woods,seasons] [--graphics high]
//                       [--out dir] [--max-diff 2 [--max-share 0.001]]
//   pnpm compare:builds --before ../other-worktree --film film-woods [--seconds 6] [--stills 3]
//   pnpm compare:builds --list
//   --after-renderer webgpu|webgl forces the after build's backend (the game's ?renderer=).
//   --before-renderer likewise for the before build; --before-ground and --after-ground computed|painted
//   add the game's ?ground= (the computed ground, or the painted one of visuals plan step 3).
//
// It starts a dev server in each checkout on a free port (never 5173), with flight reports sent to
// tools/dev/scratch/compare-builds/flight-reports/, and stops them at the end. Both checkouts need
// node_modules. Comparing a checkout with itself uses one server.
//
// How the pictures are held still. An init script replaces the page's clock before the game
// loads: performance.now() stands still, so while the scene loads every frame has a time step of
// zero and nothing moves. requestAnimationFrame keeps the browser's pace until loading is done
// (terrain, trees and towns streamed, draw counts steady for five frames). Then the tool takes the
// clock: frames and new timers run only when it steps the clock, 1/30 s at a time, and
// Math.random restarts from a fixed seed. That holds clouds, water, grain, wind, particles and
// the fight, whatever the machine's speed. Pictures are page screenshots, so they work for a
// WebGL or a WebGPU canvas alike, and the tool never touches the graphics context. It needs
// nothing from the build but the world harness (dev/world.html, window.__harness), the game's
// dev hooks (window.__rb2, __rb2render, __rb2Defense) and, where present, their stats() and
// pendingCount, which it reads with care in case a build lacks them.
//
// Exit 0 = compared (and within --max-diff), 1 = a scene over it, 2 = could not compare.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { automationLaunchOptions, disableGamepads } from './browser-automation.mjs';
import {
  compareImages,
  decodePng,
  encodePng,
  parseCompareArgs,
  selectScenes,
  shareAbove,
  sheetHtml,
  sideLabel,
  summaryLine,
  USAGE,
  validateScenes,
  verdict,
} from './compare-lib.mjs';
import { DEFENSE_OPTIONS, FIGHT, FIGHT_SEED, PAGE_HELPERS, SCENES } from './compare-scenes.mjs';

const HERE = fileURLToPath(new URL('../../', import.meta.url));
const SEED = 1917;
const LOAD_TIMEOUT_MS = 150_000;

let o;
try {
  validateScenes(SCENES);
  o = parseCompareArgs(process.argv.slice(2), { cwd: process.cwd(), here: HERE });
} catch (error) {
  console.error(`${error.message}\n\n${USAGE}`);
  process.exit(2);
}
if (o.help) {
  console.log(USAGE);
  process.exit(0);
}
if (o.list) {
  for (const s of SCENES)
    console.log(`${s.name.padEnd(18)} ${(s.tags ?? []).join(',').padEnd(18)} ${s.title}${s.filmOnly ? ' (film)' : ''}`);
  process.exit(0);
}

// --- In the page -------------------------------------------------------------------------------

/** Init script: hold the page's clock (see the top of this file). */
function holdClock() {
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCaf = window.cancelAnimationFrame.bind(window);
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  const START = 1000;
  let t = START;
  let manual = false;
  let nextId = 1;
  let frames = new Map(); // our id -> callback, in manual mode
  const native = new Map(); // our id -> native id, before
  let timers = [];
  let rand = 0;
  const random = () => {
    // mulberry32
    rand = (rand + 0x6d2b79f5) | 0;
    let x = Math.imul(rand ^ (rand >>> 15), 1 | rand);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  performance.now = () => t;
  Math.random = random;
  window.requestAnimationFrame = (cb) => {
    const id = nextId++;
    if (manual) frames.set(id, cb);
    else
      native.set(
        id,
        nativeRaf(() => {
          native.delete(id);
          if (manual) frames.set(id, cb);
          else cb(t);
        }),
      );
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
    if (native.has(id)) nativeCaf(native.get(id));
    native.delete(id);
  };
  window.setTimeout = (fn, ms = 0, ...args) => {
    if (!manual || typeof fn !== 'function') return nativeSetTimeout(fn, ms, ...args);
    const id = 1e9 + nextId++;
    timers.push({ id, at: t + Math.max(0, Number(ms) || 0), fn, args });
    return id;
  };
  window.clearTimeout = (id) => {
    if (id >= 1e9) timers = timers.filter((x) => x.id !== id);
    else nativeClearTimeout(id);
  };
  const wait = (ms) => new Promise((r) => nativeSetTimeout(r, ms));
  window.__compareClock = {
    get time() {
      return (t - START) / 1000;
    },
    get manual() {
      return manual;
    },
    wait,
    nextFrame: () => new Promise((r) => nativeRaf(() => r())),
    /**
     * Take the clock: from now on frames and timers wait for step(). The first frame comes 10 s
     * after loading began, always, so whatever waits for time to pass (the trees repack at most
     * every 300 ms) catches up once, by the same amount in every run.
     */
    async take(seed) {
      manual = true;
      await new Promise((r) => nativeRaf(() => nativeRaf(r))); // frames asked for before now join the queue
      rand = seed | 0;
      this.step(10_000);
    },
    seed(seed) {
      rand = seed | 0;
    },
    /** Move the clock on by `ms` and draw one frame. */
    step(ms) {
      t += ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        if (!timers.length || timers[0].at > t) break;
        const due = timers.shift();
        due.fn(...due.args);
      }
      const due = frames;
      frames = new Map();
      for (const cb of due.values()) cb(t);
    },
    /** Let the compositor show what was last drawn. */
    present: () => new Promise((r) => nativeRaf(() => nativeRaf(r))),
  };
}

/** Init script: hide everything but the canvas (menus, HUD, the harness panel and its fps). */
function hidePageUi() {
  const style = document.createElement('style');
  style.textContent = `body * { visibility: hidden !important; } canvas { visibility: visible !important; }`;
  const add = () => document.head.appendChild(style);
  if (document.head) add();
  else addEventListener('DOMContentLoaded', add);
}

/**
 * Wait until the scene has loaded: nothing left to stream and the same draw counts for five frames.
 * Reads whatever the build offers; a build without the counts waits for the frames alone.
 * With the clock taken, a flight's simulation is frozen meanwhile: the AI would otherwise act in
 * each of these frames, and their number varies from run to run.
 */
async function settleInPage({ kind, timeoutMs, minFrames }) {
  const clock = window.__compareClock;
  const began = Date.now();
  const world = () =>
    kind === 'world'
      ? window.__harness?.world
      : kind === 'flight'
        ? window.__rb2render
        : (window.__rb2Defense?.scene?.world ?? window.__rb2render);
  const present = () =>
    kind === 'world' ? !!window.__harness : kind === 'flight' ? (window.__rb2?.session?.frames ?? 0) > 3 : !!window.__rb2Defense?.scene;
  let same = 0;
  let last = '';
  let frames = 0;
  let info = {};
  const session = clock.manual && kind === 'flight' ? window.__rb2?.session : null;
  session?.freeze?.(true);
  try {
    for (;;) {
      if (window.__compareError) throw new Error(window.__compareError);
      if (clock.manual) {
        clock.step(0);
        await clock.wait(10);
      } else await clock.nextFrame();
      if (!present()) {
        if (Date.now() - began > timeoutMs) throw new Error(`The ${kind} page never started.`);
        continue;
      }
      frames++;
      const w = world();
      const s = w?.stats?.() ?? {};
      const pending = (s.terrainPending ?? 0) + (w?.trees?.pendingCount ?? 0) + (w?.towns?.pendingCount ?? 0);
      const key = `${s.drawCalls}/${s.triangles}/${s.terrainChunks}`;
      same = pending === 0 && key === last ? same + 1 : 0;
      last = key;
      info = { frames, pending, drawCalls: s.drawCalls, triangles: s.triangles };
      if (same >= 5 && frames >= minFrames) return info;
      if (Date.now() - began > timeoutMs) throw new Error(`The scene never finished loading: ${JSON.stringify(info)}`);
    }
  } finally {
    session?.freeze?.(false);
  }
}

// --- Servers -----------------------------------------------------------------------------------

function onePort() {
  return new Promise((done, fail) => {
    const s = createNetServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

/** A free port, never the one kept for human play. */
async function freePort() {
  for (;;) {
    const port = await onePort();
    if (port !== 5173) return port;
  }
}

function buildInfo(root) {
  const git = (...args) => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    } catch {
      return undefined;
    }
  };
  const dirty = git('status', '--porcelain', '--untracked-files=no');
  return { root, commit: git('rev-parse', '--short', 'HEAD'), branch: git('branch', '--show-current'), dirty: !!dirty };
}

async function startServer(root, name) {
  if (!existsSync(join(root, 'node_modules'))) throw new Error(`${root} has no node_modules: run "sfw pnpm install" there first.`);
  if (!existsSync(join(root, 'dev/world.html'))) throw new Error(`${root} is not a checkout of this game.`);
  const port = await freePort();
  const reports = resolve(HERE, 'tools/dev/scratch/compare-builds/flight-reports', name);
  const child = spawn('pnpm', ['exec', 'vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: root,
    env: { ...process.env, RB2R_REPORTS_DIR: reports },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  let exited = false;
  child.on('exit', () => (exited = true));
  const url = `http://127.0.0.1:${port}`;
  const stop = () => {
    if (exited) return;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  };
  const until = Date.now() + 60_000;
  for (;;) {
    if (exited) throw new Error(`The dev server in ${root} stopped:\n${log}`);
    try {
      const r = await fetch(`${url}/dev/world.html`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) {
      stop();
      throw new Error(`The dev server in ${root} never answered:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return { url, stop, ...buildInfo(root) };
}

// --- Scenes ------------------------------------------------------------------------------------

function sceneUrl({ url: base, renderer, ground }, scene) {
  const forced = { ...(renderer ? { renderer } : {}), ...(ground ? { ground } : {}) };
  if (scene.page !== 'world') return `${base}/${Object.keys(forced).length ? `?${new URLSearchParams(forced)}` : ''}`;
  const q = new URLSearchParams({ q: o.graphics, ...forced });
  for (const [k, v] of Object.entries(scene.query)) q.set(k, String(v));
  return `${base}/dev/world.html?${q}`;
}

/** Open a scene in a fresh context and load it with the clock held. Returns the page. */
async function openScene(browser, server, scene, errors) {
  const context = await browser.newContext({ viewport: { width: o.width, height: o.height }, deviceScaleFactor: 1 });
  await disableGamepads(context);
  await context.addInitScript(holdClock);
  await context.addInitScript(hidePageUi);
  await context.addInitScript(
    Object.entries(PAGE_HELPERS)
      .map(([k, f]) => `window.${k} = ${f.toString()};`)
      .join('\n'),
  );
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(sceneUrl(server, scene));
  if (scene.page === 'world') {
    await page.waitForFunction(() => !!window.__harness, undefined, { timeout: LOAD_TIMEOUT_MS });
    // Keep the harness's world query, so scenes can reach its balloons and aircraft.
    await page.evaluate(() => {
      const w = window.__harness.world;
      const update = w.update.bind(w);
      w.update = (dt, camera, query, ...rest) => {
        window.__compareWorld = query;
        return update(dt, camera, query, ...rest);
      };
    });
  } else {
    await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: LOAD_TIMEOUT_MS });
    await page.evaluate(
      ({ kind, fight, seed, graphics, defense }) => {
        const s = window.__rb2.services;
        const settings = structuredClone(s.getSettings());
        settings.graphics = graphics;
        settings.showTutorialHints = false;
        if (settings.realism) settings.realism.invulnerable = true;
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;inset:0;z-index:1000';
        document.body.appendChild(host);
        const fail = (e) => (window.__compareError = `The ${kind} failed: ${e}`);
        if (kind === 'flight') s.launcher.fly(s.campaign.buildQuickMission(fight, seed), settings, host).catch(fail);
        else (s.defense ?? s.launcher).defend({ ...defense }, settings, host).catch(fail);
      },
      { kind: scene.page, fight: FIGHT, seed: FIGHT_SEED, graphics: o.graphics, defense: DEFENSE_OPTIONS },
    );
  }
  await page.evaluate(settleInPage, { kind: scene.page, timeoutMs: LOAD_TIMEOUT_MS, minFrames: 10 });
  await page.evaluate((seed) => window.__compareClock.take(seed), SEED);
  if (scene.view) await page.evaluate((v) => window.__rb2.session.command(v), scene.view);
  if (scene.camera) await page.evaluate(scene.camera, scene.cameraArg);
  if (scene.act) await page.evaluate(scene.act, scene.actArg);
  return page;
}

/**
 * Run the held clock on by `seconds` in 1/30 s steps, then let loading finish with it still.
 * Math.random restarts from a seed given by `frame` first: the frames spent waiting for loading
 * draw nothing new but may draw random numbers, and their number varies from run to run.
 */
async function stepFor(page, seconds, kind, frame = 0) {
  const n = Math.round(seconds * 30);
  if (n)
    await page.evaluate(
      ({ n, seed }) => {
        window.__compareClock.seed(seed);
        for (let i = 0; i < n; i++) window.__compareClock.step(1000 / 30);
      },
      { n, seed: SEED + frame },
    );
  // New work a step started (a camera moved by the scene) finishes with the clock still.
  await page.evaluate(settleInPage, { kind, timeoutMs: LOAD_TIMEOUT_MS, minFrames: 1 });
  await page.evaluate(() => window.__compareClock.present());
}

async function shootScene(browser, server, scene) {
  const errors = [];
  const page = await openScene(browser, server, scene, errors);
  try {
    await stepFor(page, scene.seconds ?? 0, scene.page);
    const png = await page.screenshot({ type: 'png' });
    if (errors.length) throw new Error(`The page threw: ${errors[0]}`);
    return png;
  } finally {
    await page.context().close();
  }
}

// --- Composition -------------------------------------------------------------------------------

const dataUrl = (buf, type = 'png') => `data:image/${type};base64,${buf.toString('base64')}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Lay pictures out in a row under a title, with a label over each, and return a PNG. */
async function compose(page, { title, subtitle, panels }) {
  const w = Math.min(o.width, panels.length > 2 ? 640 : 960);
  const h = Math.round((w * o.height) / o.width);
  await page.setViewportSize({ width: w * panels.length + 8 * (panels.length + 1), height: h + 80 });
  await page.setContent(`<!doctype html><style>body{margin:0;background:#111;color:#eee;font:15px -apple-system,Helvetica,sans-serif}
#c{display:inline-block;padding:6px 8px 8px}h1{font-size:17px;margin:0 0 2px}p{margin:0 0 6px;color:#aaa;font-size:13px}
.row{display:flex;gap:8px}figure{margin:0}figcaption{font-weight:600;margin:0 0 3px}img{width:${w}px;height:${h}px;display:block}</style>
<div id="c"><h1>${esc(title)}</h1><p>${esc(subtitle)}</p><div class="row">${panels
    .map((p) => `<figure><figcaption>${esc(p.label)}</figcaption><img src="${p.src}"></figure>`)
    .join('')}</div></div>`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  return page.locator('#c').screenshot({ type: 'png' });
}

// --- Pictures ----------------------------------------------------------------------------------

async function pictures(browser, servers, scenes) {
  mkdirSync(o.out, { recursive: true });
  const composer = await (await browser.newContext({ deviceScaleFactor: 1 })).newPage();
  const results = [];
  for (const scene of scenes) {
    const t0 = Date.now();
    const r = { name: scene.name, title: scene.title, tags: scene.tags ?? [] };
    try {
      const [a, b] = await Promise.all([shootScene(browser, servers.before, scene), shootScene(browser, servers.after, scene)]);
      writeFileSync(join(o.out, `${scene.name}.before.png`), a);
      writeFileSync(join(o.out, `${scene.name}.after.png`), b);
      const c = compareImages(decodePng(a), decodePng(b));
      Object.assign(r, {
        status: c.status,
        detail: c.detail,
        mean: c.mean,
        p99: c.p99,
        visibleShare: c.visibleShare,
        overShare: c.hist ? Math.round(shareAbove(c.hist, o.maxDiff ?? 0) * 1e5) / 1e5 : undefined,
        spread: c.spread,
      });
      if (c.diff) {
        const diff = encodePng(c.diff);
        writeFileSync(join(o.out, `${scene.name}.diff.png`), diff);
        const figures =
          c.status === 'ok' ? `mean ${c.mean.toFixed(2)}, p99 ${c.p99}, visible ${(c.visibleShare * 100).toFixed(2)}%` : c.detail;
        const sheet = await compose(composer, {
          title: scene.title,
          subtitle: `${scene.name} · ${o.graphics} · ${figures}`,
          panels: [
            { label: sideLabel('before', servers.before), src: dataUrl(a) },
            { label: sideLabel('after', servers.after), src: dataUrl(b) },
            { label: 'Difference ×8', src: dataUrl(diff) },
          ],
        });
        writeFileSync(join(o.out, `${scene.name}.png`), sheet);
        r.image = `${scene.name}.png`;
      }
    } catch (error) {
      Object.assign(r, { status: 'error', detail: String(error.message ?? error).split('\n')[0] });
    }
    r.seconds = Math.round((Date.now() - t0) / 100) / 10;
    results.push(r);
    console.log(`${summaryLine(r, o.maxDiff, o.maxShare)}  ${r.seconds}s`);
  }
  return results;
}

// --- Film --------------------------------------------------------------------------------------

async function film(browser, servers, scene) {
  const seconds = o.seconds ?? scene.filmSeconds ?? 6;
  const n = Math.round(seconds * 30);
  const dir = join(o.out, `${scene.name}-frames`);
  rmSync(dir, { recursive: true, force: true });
  const sides = ['before', 'after'];
  for (const side of sides) mkdirSync(join(dir, side), { recursive: true });
  const errors = { before: [], after: [] };
  const pages = await Promise.all(sides.map((side) => openScene(browser, servers[side], scene, errors[side])));
  try {
    const t0 = Date.now();
    for (let f = 0; f < n; f++) {
      await Promise.all(
        pages.map(async (page, i) => {
          if (scene.move) await page.evaluate(scene.move, f / 30);
          await stepFor(page, f === 0 ? 0 : 1 / 30, scene.page, f);
          await page.screenshot({ path: join(dir, sides[i], `${String(f).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 88 });
        }),
      );
      if (f % 30 === 0) console.log(`frame ${f}/${n}  ${Math.round((Date.now() - t0) / 1000)}s`);
    }
    for (const side of sides) if (errors[side].length) throw new Error(`The ${side} page threw: ${errors[side][0]}`);
  } finally {
    await Promise.all(pages.map((p) => p.context().close()));
  }
  const composer = await (await browser.newContext({ deviceScaleFactor: 1 })).newPage();
  const stills = [];
  for (let k = 0; k < o.stills; k++) {
    const f = Math.min(n - 1, Math.round(((k + 0.5) * n) / o.stills));
    const name = String(f).padStart(4, '0');
    const png = await compose(composer, {
      title: scene.title,
      subtitle: `${scene.name} · ${o.graphics} · frame ${f} (${(f / 30).toFixed(2)} s)`,
      panels: sides.map((side) => ({
        label: sideLabel(side, servers[side]),
        src: dataUrl(readFileSync(join(dir, side, `${name}.jpg`)), 'jpeg'),
      })),
    });
    const file = join(o.out, `${scene.name}-still-${k + 1}.png`);
    writeFileSync(file, png);
    stills.push(file);
  }
  // Two builds drawing the same thing give the same bytes: a quick check of a film of one build against itself.
  let same = 0;
  for (let f = 0; f < n; f++) {
    const name = `${String(f).padStart(4, '0')}.jpg`;
    if (readFileSync(join(dir, 'before', name)).equals(readFileSync(join(dir, 'after', name)))) same++;
  }
  console.log(`Frames identical in both builds: ${same} of ${n}`);
  const mp4 = join(o.out, `${scene.name}.mp4`);
  const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (ff.error || ff.status !== 0) {
    console.error(`ffmpeg is not installed, so no MP4 was made. The frames are in ${dir}. Install it (brew install ffmpeg) and rerun.`);
    return { frames: dir, stills, mp4: null };
  }
  // A label bar above each build's pictures, drawn by the browser (ffmpeg may lack drawtext), so the
  // frames themselves stay clean and comparable.
  const bars = [];
  for (const side of sides) {
    await composer.setViewportSize({ width: o.width, height: 40 });
    await composer.setContent(
      `<body style="margin:0;background:#111;color:#fff;font:600 17px -apple-system,Helvetica,sans-serif"><div id="b" style="width:${o.width}px;height:40px;box-sizing:border-box;padding:9px 12px;white-space:nowrap;overflow:hidden">${esc(
        sideLabel(side, servers[side]),
      )}<span style="font-weight:400;color:#bbb"> · ${esc(scene.title)}</span></div>`,
    );
    const bar = join(dir, `${side}-label.png`);
    await composer.locator('#b').screenshot({ path: bar });
    bars.push(bar);
  }
  const args = ['-y', '-loglevel', 'error'];
  for (const side of sides) args.push('-framerate', '30', '-i', join(dir, `${side}/%04d.jpg`));
  for (const bar of bars) args.push('-loop', '1', '-framerate', '30', '-i', bar);
  const stack = o.width >= o.height * 1.2 ? 'vstack' : 'hstack';
  args.push(
    '-filter_complex',
    `[2:v][0:v]vstack=inputs=2:shortest=1[a];[3:v][1:v]vstack=inputs=2:shortest=1[b];[a][b]${stack}=inputs=2,scale=trunc(iw/2)*2:trunc(ih/2)*2`,
    '-frames:v',
    String(n),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '24',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    mp4,
  );
  const run = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr}`);
  return { frames: dir, stills, mp4 };
}

// --- Main --------------------------------------------------------------------------------------

const started = Date.now();
const servers = {};
let browser;
let code = 2;
const stopAll = () => {
  for (const s of Object.values(servers)) s?.stop();
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    stopAll();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
try {
  let scenes;
  if (o.film) {
    scenes = SCENES.filter((s) => s.name === o.film);
    if (!scenes.length) throw new Error(`Unknown scene "${o.film}". --list shows them.`);
  } else scenes = selectScenes(SCENES, o.scenes);
  servers.before = await startServer(o.before, 'before');
  servers.after = o.after === o.before ? { ...servers.before, stop: () => {} } : await startServer(o.after, 'after');
  if (o.afterRenderer) servers.after = { ...servers.after, renderer: o.afterRenderer };
  if (o.afterGround) servers.after = { ...servers.after, ground: o.afterGround };
  if (o.beforeRenderer) servers.before = { ...servers.before, renderer: o.beforeRenderer };
  if (o.beforeGround) servers.before = { ...servers.before, ground: o.beforeGround };
  console.log(`Before: ${servers.before.root} ${servers.before.commit ?? ''}${servers.before.dirty ? ' (uncommitted changes)' : ''}`);
  console.log(`After:  ${servers.after.root} ${servers.after.commit ?? ''}${servers.after.dirty ? ' (uncommitted changes)' : ''}`);
  browser = await chromium.launch(automationLaunchOptions());
  const builds = {
    before: { root: servers.before.root, commit: servers.before.commit, branch: servers.before.branch, dirty: servers.before.dirty },
    after: { root: servers.after.root, commit: servers.after.commit, branch: servers.after.branch, dirty: servers.after.dirty },
  };
  if (o.film) {
    mkdirSync(o.out, { recursive: true });
    const out = await film(browser, servers, scenes[0]);
    if (out.mp4) console.log(`Film: ${out.mp4}`);
    for (const s of out.stills) console.log(`Still: ${s}`);
    code = out.mp4 ? 0 : 2;
  } else {
    const results = await pictures(browser, servers, scenes);
    code = verdict(results, o.maxDiff, o.maxShare);
    const seconds = Math.round((Date.now() - started) / 1000);
    writeFileSync(
      join(o.out, 'results.json'),
      `${JSON.stringify({ builds, graphics: o.graphics, size: [o.width, o.height], maxDiff: o.maxDiff ?? null, maxShare: o.maxShare, exit: code, seconds, scenes: results }, null, 2)}\n`,
    );
    writeFileSync(
      join(o.out, 'index.html'),
      sheetHtml({ results, builds, graphics: o.graphics, maxDiff: o.maxDiff, maxShare: o.maxShare }),
    );
    console.log(`\n${results.length} scenes in ${seconds} s. Sheet: ${join(o.out, 'index.html')}`);
  }
} catch (error) {
  console.error(error.stack ?? String(error));
  code = 2;
} finally {
  await browser?.close().catch(() => {});
  stopAll();
}
process.exit(code);
