// How long a flight takes to load the first time after a release, when no graphics driver cache knows its
// shaders, and the next time, when the driver cache does (docs/world.md, "Warm-up").
//
//   pnpm exec node tools/playtest/first-load.mjs [--runs 3] [--graphics high] [--renderer webgpu|webgl] [--dist <dir>]
//
// Builds the game (or serves `--dist`, a `vite build` output) and, for each run, opens it in a new headless Chrome
// and flies the same fight twice. Every shader is changed a little for each run (one number in its text, by a
// part in 100,000), so no driver cache can already have it: the first flight is a player's first after a release,
// and the second, in the same page, a later one. A plain reload measures only warm loads, since Chrome and
// Metal keep compiled shaders across pages and browser starts.
//
// A third flight opens the game again in a new page with the same shaders: a player's next visit.
//
// It prints each flight's load time (from asking to fly to its fifth frame) and the pipelines made while loading,
// with how many were made the blocking way (WebGPU's createRenderPipeline; three asks so when it draws something
// new outside a warm-up drawing). The fallback's WebGL programs can't be told apart and count as parallel.
// Needs a real GPU and a quiet machine. Exit 0 = measured, 2 = could not measure.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { build, preview } from 'vite';
import { automationLaunchOptions, disableGamepads } from './browser-automation.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIGHT = {
  playerAircraft: 'sopwith_camel',
  enemyAircraft: 'fokker_dvii',
  enemyCount: 8,
  wingmen: 3,
  enemySkill: 'veteran',
  wingmanSkill: 'veteran',
  altitudeM: 1200,
  startPosition: 'head-on',
  timeOfDay: 'dawn',
  cloudCover: 1,
  type: 'dogfight',
  date: '1918-08-08',
};

/** Runs in the page before the app: salts every shader and records every pipeline made. */
function salted(salt) {
  const P = (window.__firstLoad = { pipelines: [] });
  // The first decimal number not part of a name, changed by a part in 100,000.
  const spoil = (code) =>
    code.replace(/(?<![\w.@])(\d+\.\d+)(?![\w.])/, (m) => (parseFloat(m) + salt * 1e-5 * Math.max(0.01, parseFloat(m))).toFixed(10));
  if (self.GPUDevice) {
    const proto = GPUDevice.prototype;
    const make = proto.createShaderModule;
    proto.createShaderModule = function (d) {
      return make.call(this, { ...d, code: spoil(d.code) });
    };
    for (const [k, blocking] of [
      ['createRenderPipeline', true],
      ['createComputePipeline', true],
      ['createRenderPipelineAsync', false],
      ['createComputePipelineAsync', false],
    ]) {
      const f = proto[k];
      proto[k] = function (d) {
        P.pipelines.push({ name: String(d?.label ?? ''), blocking });
        return f.call(this, d);
      };
    }
  }
  const source = WebGL2RenderingContext.prototype.shaderSource;
  WebGL2RenderingContext.prototype.shaderSource = function (s, text) {
    return source.call(this, s, spoil(text));
  };
  const link = WebGL2RenderingContext.prototype.linkProgram;
  WebGL2RenderingContext.prototype.linkProgram = function (p) {
    P.pipelines.push({ name: 'program', blocking: false });
    return link.call(this, p);
  };
}

/** Runs in the page: fly the fight to its fifth frame, end it, and say how long loading took. */
async function fly({ fight, graphics }) {
  const until = async (f, ms, what) => {
    const t = performance.now();
    while (!f()) {
      if (performance.now() - t > ms) throw new Error(`waited too long for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  await until(() => window.__rb2?.services, 60_000, 'the game');
  const s = window.__rb2.services;
  const settings = structuredClone(s.getSettings());
  settings.graphics = graphics;
  settings.showTutorialHints = false;
  settings.realism.invulnerable = true;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:1000';
  document.body.appendChild(host);
  window.__firstLoad.pipelines.length = 0;
  let failed = null;
  const t0 = performance.now();
  const done = s.launcher.fly(s.campaign.buildQuickMission(fight, 1917), settings, host).catch((e) => (failed = e));
  await until(
    () => {
      if (failed) throw failed;
      return (window.__rb2.session?.frames ?? 0) > 4;
    },
    120_000,
    'the flight',
  );
  const ms = performance.now() - t0;
  const pipelines = window.__firstLoad.pipelines.splice(0);
  window.__rb2.session.abandon();
  await until(() => !window.__rb2.session, 30_000, 'the flight to end');
  await Promise.race([done, new Promise((r) => setTimeout(r, 3000))]);
  host.remove();
  await new Promise((r) => setTimeout(r, 1000)); // the device released
  return { ms, pipelines };
}

const { values } = parseArgs({
  options: { runs: { type: 'string' }, graphics: { type: 'string' }, renderer: { type: 'string' }, dist: { type: 'string' } },
});
const runs = Number(values.runs ?? 3);
const graphics = values.graphics ?? 'high';
const renderer = values.renderer;
if (!(runs >= 1) || !['low', 'medium', 'high', 'ultra'].includes(graphics) || (renderer && !['webgpu', 'webgl'].includes(renderer))) {
  console.error('Usage: first-load.mjs [--runs 3] [--graphics low|medium|high|ultra] [--renderer webgpu|webgl] [--dist <dir>]');
  process.exit(2);
}

let server;
let browser;
let code = 2;
try {
  let outDir = values.dist && resolve(values.dist);
  if (!outDir) {
    outDir = resolve(ROOT, 'tools/dev/scratch/first-load/dist');
    mkdirSync(outDir, { recursive: true });
    console.log('building the game...');
    await build({ root: ROOT, logLevel: 'error', build: { outDir, emptyOutDir: true } });
  }
  server = await preview({ root: ROOT, logLevel: 'error', build: { outDir }, preview: { port: 0, strictPort: false, host: '127.0.0.1' } });
  const url = `${server.resolvedUrls.local[0]}${renderer ? `?renderer=${renderer}` : ''}`;
  const rows = [];
  for (let run = 1; run <= runs; run++) {
    const salt = Math.random() + 0.5;
    browser = await chromium.launch({ ...automationLaunchOptions(['--mute-audio']) });
    const open = async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      await disableGamepads(context);
      await context.addInitScript(salted, salt);
      const page = await context.newPage();
      await page.goto(url);
      return page;
    };
    const page = await open();
    const first = await page.evaluate(fly, { fight: FIGHT, graphics });
    const again = await page.evaluate(fly, { fight: FIGHT, graphics });
    await page.context().close();
    // A new page with the same shaders: a player's next visit, whose driver cache knows them.
    const reopened = await open();
    const next = await reopened.evaluate(fly, { fight: FIGHT, graphics });
    await browser.close();
    browser = null;
    const say = (r) =>
      `${(r.ms / 1000).toFixed(1)} s, ${r.pipelines.length} pipelines (${r.pipelines.filter((p) => p.blocking).length} blocking)`;
    console.log(`run ${run}: first ${say(first)}; again in that page ${say(again)}; next visit ${say(next)}`);
    rows.push({ first, again, next });
  }
  const med = (k) => (rows.map((r) => r[k].ms).sort((x, y) => x - y)[rows.length >> 1] / 1000).toFixed(1);
  console.log(`median of ${runs}: first load ${med('first')} s, again in that page ${med('again')} s, next visit ${med('next')} s`);
  code = 0;
} catch (e) {
  console.error(`Could not measure: ${e.message}`);
} finally {
  await browser?.close();
  await server?.close();
}
process.exit(code);
