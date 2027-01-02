/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, runnerImport, type Plugin } from 'vite';
import { playwright } from '@vitest/browser-playwright';

/** Same as REPORT_SINK_PATH in src/core/reportSink.ts (reportSink.test.ts checks they match). */
const REPORT_SINK_PATH = '/__rb2r/flight-report';
/** Stop reading a body past this; the sink module rejects it (REPORT_BODY_MAX there is 2 MB). */
const READ_LIMIT = 2_100_000;

/**
 * Tests that fly minutes of real flight, about three quarters of the unit tests' time. As a project of their own they
 * start first, so a long one doesn't run on alone at the end, CI can give them a machine, and `pnpm test:fast` can
 * leave them out.
 */
const SIM_TESTS = ['src/**/*realsim.test.ts', 'src/sim/performance.test.ts', 'src/game/autoplay.test.ts'];

/**
 * Git short SHA of the build, "-dirty" with uncommitted tracked changes (flight reports,
 * src/core/build.ts). Read once when this config loads: under `pnpm dev` that is server start,
 * so dev reports carry the start-time SHA and are marked `build.dev`.
 */
function buildSha(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    const dirty =
      execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() !== '';
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

/**
 * The debrief POSTs each flight report here (D-084), and it is saved to playtests/inbox/ (git-ignored), or to
 * $RB2R_REPORTS_DIR (e2e points it at test-results/). Under `pnpm dev`, and under `pnpm preview:phone`, whose
 * build sends reports too; the live site has no such endpoint and its build doesn't ask. The validation lives in
 * src/core/reportSink.ts, loaded through Vite so this config imports nothing from src.
 */
function flightReportSink(): Plugin {
  const dir = process.env.RB2R_REPORTS_DIR ?? 'playtests/inbox';
  type Sink = typeof import('./src/core/reportSink');
  const saveWith = (loadSink: () => Promise<Sink>, log: (line: string) => void) => (req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, body: object) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return reply(405, { error: 'POST a flight report.' });
    let body = '';
    let tooBig = false;
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      if (tooBig) return;
      body += chunk;
      if (body.length > READ_LIMIT) tooBig = true;
    });
    req.on('end', async () => {
      try {
        const sink = await loadSink();
        const r = sink.acceptFlightReport(tooBig ? 'x'.repeat(sink.REPORT_BODY_MAX + 1) : body, (file, text) => {
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, file), text);
        });
        if (r.status === 200) log(`flight report saved: ${join(dir, r.body.file!)}`);
        reply(r.status, r.status === 200 ? { ...r.body, dir } : r.body);
      } catch (e) {
        reply(500, { error: (e as Error).message });
      }
    });
  };
  return {
    name: 'rb2r-flight-report-sink',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(
        REPORT_SINK_PATH,
        saveWith(
          () => server.ssrLoadModule('/src/core/reportSink.ts') as Promise<Sink>,
          (line) => server.config.logger.info(line),
        ),
      );
    },
    configurePreviewServer(server) {
      const { root } = server.config;
      server.middlewares.use(
        REPORT_SINK_PATH,
        saveWith(
          async () =>
            (await runnerImport<Sink>(join(root, 'src/core/reportSink.ts'), { root, configFile: false, logLevel: 'silent' })).module,
          (line) => console.log(line),
        ),
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [flightReportSink()],
  server: { port: 5173 },
  // Only the game's own pages: by default Vite scans every HTML file in the folder, and a clone in tools/dev/scratch/
  // then gave the dev server a second copy of three (F-246).
  optimizeDeps: { entries: ['index.html', 'dev/*.html'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  define: {
    __BUILD_SHA__: JSON.stringify(buildSha()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  test: {
    // Several tests fly minutes of a mission or record a million samples: 1 to 3 s alone, over Vitest's 5 s on a busy
    // machine or in CI, where they failed for no reason of the code. No test measures speed by this limit.
    testTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: { name: 'sim', include: SIM_TESTS, environment: 'node' },
      },
      {
        extends: true,
        // Everything the other two projects don't take, so no test file falls between them.
        test: { name: 'unit', include: ['src/**/*.test.ts'], exclude: ['src/**/*.dom.test.ts', ...SIM_TESTS], environment: 'node' },
      },
      {
        // DOM behaviour (focus, Tab order, layout-based visibility) in real headless Chrome (D-120).
        extends: true,
        test: {
          name: 'ui-dom',
          // Some of these draw scenes. CI has no graphics card and draws them in software, 15 to 30 s for the longest.
          testTimeout: 60_000,
          // Same glob the unit project excludes, so no *.dom.test.ts falls between the two.
          include: ['src/**/*.dom.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            instances: [{ browser: 'chromium' }],
            provider: playwright({
              launchOptions: {
                channel: process.env.PW_CHANNEL ?? 'chrome',
                // `pnpm test:software`: draw without the graphics card, as GitHub's machines do.
                args: process.env.DOM_SOFTWARE ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : [],
              },
            }),
          },
        },
      },
    ],
  },
});
