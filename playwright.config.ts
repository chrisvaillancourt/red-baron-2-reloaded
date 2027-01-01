import { defineConfig, devices } from '@playwright/test';
import { automationLaunchOptions } from './tools/playtest/browser-automation.mjs';

const PORT = Number(process.env.E2E_PORT ?? 5199);
const AUTOMATION = automationLaunchOptions();
/**
 * Without a graphics card (E2E_SWIFTSHADER=1, as in CI) the processor draws every pixel, at one
 * frame every few seconds. Low graphics and a quarter of the resolution make that about eight
 * times faster; the page keeps its size, so layout and clicks are the same.
 */
const SOFTWARE = process.env.E2E_SWIFTSHADER
  ? {
      deviceScaleFactor: 0.25,
      storageState: {
        cookies: [],
        origins: [{ origin: `http://localhost:${PORT}`, localStorage: [{ name: 'rb2r.settings.v1', value: '{"graphics":"low"}' }] }],
      },
    }
  : {};

export default defineConfig({
  testDir: 'tests/e2e',
  // Cold flight readiness can use 90 s; leave time for setup and the actual assertions.
  timeout: process.env.E2E_SWIFTSHADER ? 480_000 : 180_000,
  expect: { timeout: process.env.E2E_SWIFTSHADER ? 20_000 : 5_000 },
  // Lets --shard divide the suite by test instead of by file, so CI's machines get similar loads. Tests still run one
  // at a time, because they share one GPU (F-20): that is `workers`.
  fullyParallel: true,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['./tools/playtest/slowest-tests.mjs']],
  outputDir: 'test-results',
  use: {
    headless: AUTOMATION.headless,
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1280, height: 720 },
    // Hardware GL via ANGLE/Metal (the real renderer is far too heavy for SwiftShader).
    // Set E2E_SWIFTSHADER=1 on machines without a GPU.
    launchOptions: { args: AUTOMATION.args },
  },
  // Uses the installed Google Chrome (no browser download needed); override with PW_CHANNEL=chromium.
  projects: [
    {
      name: 'chrome',
      use: { ...devices['Desktop Chrome'], channel: AUTOMATION.channel, viewport: { width: 1280, height: 720 }, ...SOFTWARE },
    },
  ],
  webServer: {
    // Call the vite shim directly: `pnpm exec` does not forward SIGTERM, which hangs teardown.
    // --bypass-lock: Vite 8.4 otherwise exits when this checkout already runs a dev server, on any port.
    command: `./node_modules/.bin/vite --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}`,
    // Never reuse: a server left running from another worktree would serve the wrong code.
    reuseExistingServer: false,
    timeout: 60_000,
    // The dev server's flight-report sink (D-084) writes here, not into playtests/inbox/.
    env: { ...process.env, RB2R_REPORTS_DIR: 'test-results/flight-reports' } as Record<string, string>,
  },
});
