import { graphicsProbe, type GraphicsProbe } from '../../tools/playtest/graphics-probe.mjs';
import { expect, FLIGHT_READY_TIMEOUT_MS, test, waitFlightTime, waitForFlightReady, type CDPSession, type Page } from './fixtures';

/**
 * Long-session soak (gated: E2E_SOAK=1). Flies N consecutive flights in one
 * page, alternating quick and career missions, and checks that everything a
 * flight allocates is released when it ends: live graphics devices (WebGL or
 * WebGPU) and WebGPU memory, workers, rAF loops, DOM nodes, event listeners,
 * JS heap and audio loops.
 *
 *   E2E_SOAK=1 E2E_PORT=5323 pnpm e2e tests/e2e/soak.spec.ts
 *   E2E_SOAK_FLIGHTS=20 (default 20)
 */

const FLIGHTS = Number(process.env.E2E_SOAK_FLIGHTS ?? 20);
test.skip(!process.env.E2E_SOAK, 'soak test: set E2E_SOAK=1');
test.setTimeout(60_000 + FLIGHTS * (FLIGHT_READY_TIMEOUT_MS + 45_000));

type Win = Window & {
  __result?: unknown;
  __probe: { rafPerSec(): Promise<number>; liveAudioSources: number };
  __graphics: GraphicsProbe;
};

/** Instrument the page before any app code runs (graphics: `graphicsProbe`, installed first). */
const PROBE = () => {
  const w = window as unknown as Win;
  // Live audio sources: started and not yet ended. A loop that is never stopped stays live forever.
  let liveSources = 0;
  const src = window.AudioScheduledSourceNode?.prototype;
  if (src) {
    const origStart = src.start;
    src.start = function (this: AudioScheduledSourceNode, ...a: number[]) {
      const tagged = this as unknown as { __live?: boolean };
      if (!tagged.__live) {
        tagged.__live = true;
        liveSources++;
        this.addEventListener('ended', () => liveSources--, { once: true });
      }
      return origStart.apply(this, a as [number?]);
    };
  }
  let rafCalls = 0;
  const origRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    rafCalls++;
    return origRaf(cb);
  };
  w.__probe = {
    get liveAudioSources() {
      return liveSources;
    },
    rafPerSec: () =>
      new Promise((res) => {
        const start = rafCalls;
        setTimeout(() => res(rafCalls - start), 1000);
      }),
  };
};

interface Sample {
  flight: number;
  /** What the flights drew with so far: 'webgpu', 'webgl', or both. */
  drewWith: string;
  heapMB: number;
  nodes: number;
  listeners: number;
  workers: number;
  /** Graphics devices (WebGL contexts or WebGPU devices) still live, and made since the page opened. */
  liveDevices: number;
  devicesEver: number;
  shadersBuilt: number;
  /** Held in WebGPU buffers and textures; always 0 on WebGL. */
  gpuMB: number;
  rafPerSec: number;
  liveAudioSources: number;
}

async function sample(page: Page, cdp: CDPSession, flight: number): Promise<Sample> {
  await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(300);
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const m = (n: string) => metrics.find((x) => x.name === n)?.value ?? NaN;
  const probe = await page.evaluate(async () => {
    const p = (window as unknown as Win).__probe;
    window.__rb2!.services!.audio.playMusic('none');
    await new Promise((r) => setTimeout(r, 3000)); // let crossfades and note tails end
    const raf = await p.rafPerSec();
    return { graphics: (window as unknown as Win).__graphics.snapshot(), raf, liveAudio: p.liveAudioSources };
  });
  const { webgl, webgpu } = probe.graphics.devices;
  return {
    flight,
    drewWith: [webgpu.ever && 'webgpu', webgl.ever && 'webgl'].filter(Boolean).join('+'),
    heapMB: Math.round((m('JSHeapUsedSize') / 1048576) * 10) / 10,
    nodes: m('Nodes'),
    listeners: m('JSEventListeners'),
    workers: page.workers().length,
    liveDevices: probe.graphics.devices.live,
    devicesEver: probe.graphics.devices.ever,
    shadersBuilt: probe.graphics.shadersBuilt,
    gpuMB: Math.round((probe.graphics.gpuBytes / 1048576) * 10) / 10,
    rafPerSec: probe.raf,
    liveAudioSources: probe.liveAudio,
  };
}

async function flyOnce(page: Page, i: number): Promise<void> {
  await page.evaluate((idx) => {
    const s = window.__rb2!.services!;
    let mission;
    if (idx % 2 === 0) {
      const types = ['dogfight', 'balloon-attack', 'escort', 'intercept', 'ground-attack'] as const;
      mission = s.campaign.buildQuickMission({
        playerAircraft: idx % 4 === 0 ? 'sopwith_camel' : 'fokker_dri',
        enemyAircraft: idx % 4 === 0 ? 'albatros_dv' : 'se5a',
        enemyCount: 3,
        wingmen: 2,
        enemySkill: 'regular',
        wingmanSkill: 'regular',
        altitudeM: 1500,
        startPosition: 'head-on',
        timeOfDay: 'morning',
        cloudCover: 0.4,
        type: types[(idx / 2) % types.length],
      });
    } else {
      const nations = ['germany', 'britain', 'france', 'usa'] as const;
      const pilot = s.campaign.createPilot({
        firstName: 'Soak',
        lastName: `Test${idx}`,
        nation: nations[((idx - 1) / 2) % 4],
        startDate: ['1916-09-01', '1917-04-10', '1917-10-01', '1918-06-01'][((idx - 1) / 2) % 4],
        difficulty: 'pilot',
      });
      mission = s.campaign.generateMission(pilot);
      s.campaign.deletePilot(pilot.id);
    }
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;z-index:1000';
    document.body.appendChild(host);
    (window as unknown as Win).__result = undefined;
    void s.launcher.fly(mission, s.getSettings(), host).then(
      (r) => {
        host.remove();
        (window as unknown as Win).__result = r;
      },
      (e) => {
        host.remove();
        (window as unknown as Win).__result = { error: String(e) };
      },
    );
  }, i);
  await waitForFlightReady(page);
  // Fly a little with guns and views so effects, tracers and audio loops all run.
  await page.keyboard.down('Space');
  await page.evaluate(() => window.__rb2!.session!.command('viewChase'));
  await waitFlightTime(page, 1.5);
  await page.keyboard.up('Space');
  await page.evaluate(() => window.__rb2!.session!.command('viewCockpit'));
  await waitFlightTime(page, 0.5);
  await page.evaluate(() => window.__rb2!.session!.abandon());
  await page.waitForFunction(() => (window as unknown as Win).__result !== undefined, undefined, { timeout: 20_000 });
  const r = await page.evaluate(() => (window as unknown as Win).__result as { error?: string });
  expect(r.error, `flight ${i} failed`).toBeUndefined();
}

test(`soak: ${FLIGHTS} consecutive flights release their resources`, async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text());
  });
  await page.addInitScript(graphicsProbe);
  await page.addInitScript(PROBE);
  await page.goto('/');
  await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: 30_000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');

  // Warm-up flight: module-level caches (aircraft templates, livery textures, shaders) fill once.
  await flyOnce(page, 0);
  const base = await sample(page, cdp, 0);
  // A probe that saw no graphics would report no leaks whatever the game did.
  const blind = 'the graphics probe is blind: the game draws through something it does not wrap';
  expect(base.devicesEver, `no graphics device was made in the first flight; ${blind}`).toBeGreaterThan(0);
  expect(base.shadersBuilt, `no shader was built in the first flight; ${blind}`).toBeGreaterThan(0);
  // Asked for one backend, it must have been the one that flew: the test once ran WebGPU twice and passed for both.
  if (process.env.E2E_RENDERER) expect(base.drewWith).toBe(process.env.E2E_RENDERER);
  const samples: Sample[] = [base];
  for (let i = 1; i < FLIGHTS; i++) {
    await flyOnce(page, i);
    samples.push(await sample(page, cdp, i));
  }
  console.table(samples);
  const last = samples[samples.length - 1];
  const lastFive = samples.slice(-5);

  // No flight leaves a live graphics device, WebGPU memory, a worker or a rAF loop behind.
  for (const [i, s] of samples.entries()) {
    if (i) expect(s.devicesEver, `no graphics device was made in flight ${s.flight}; ${blind}`).toBeGreaterThan(samples[i - 1].devicesEver);
    expect(s.liveDevices, `live graphics devices after flight ${s.flight}`).toBe(0);
    expect(s.gpuMB, `MB held in WebGPU buffers and textures after flight ${s.flight}`).toBeLessThanOrEqual(base.gpuMB + 16);
    expect(s.workers, `workers after flight ${s.flight}`).toBe(0);
    expect(s.rafPerSec, `rAF callbacks/s in menus after flight ${s.flight}`).toBeLessThanOrEqual(base.rafPerSec + 2);
    expect(s.liveAudioSources, `live audio sources (music off) after flight ${s.flight}`).toBeLessThanOrEqual(base.liveAudioSources + 2);
  }
  // DOM and listeners return to baseline (small slack for toasts/menus).
  expect(last.nodes).toBeLessThan(base.nodes + 400);
  expect(last.listeners).toBeLessThan(base.listeners + 60);
  // Heap: bounded growth, and no steady per-flight climb over the last flights.
  expect(last.heapMB).toBeLessThan(base.heapMB + 40);
  const slope = (lastFive[lastFive.length - 1].heapMB - lastFive[0].heapMB) / (lastFive.length - 1);
  expect(slope, 'heap MB per flight over the last 5 flights').toBeLessThan(2);
  expect(errors).toEqual([]);
});
