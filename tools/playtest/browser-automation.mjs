import { chromium } from '@playwright/test';

// Browser-only automation policy; never change the human app's controller handling.
export const FLIGHT_READY_TIMEOUT_MS = 90_000;

/** One native automation policy; extra flags are fixed requirements of repo tools. */
export function automationLaunchOptions(extraArgs = []) {
  return {
    channel: process.env.PW_CHANNEL ?? 'chrome',
    headless: true,
    args: [
      ...(process.env.E2E_SWIFTSHADER
        ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu']),
      ...extraArgs,
    ],
  };
}

/** Reuse one owned native page for a bounded callback, never a regression server. */
export async function withAutomationPage(run, { viewport = { width: 1280, height: 720 } } = {}) {
  const browser = await chromium.launch(automationLaunchOptions());
  let result;
  let operationFailed = false;
  let operationError;
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    await disableGamepads(context);
    const page = await context.newPage();
    result = await run({ browser, context, page });
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }
  try {
    await browser.close();
  } catch (closeError) {
    if (operationFailed) {
      throw new AggregateError([operationError, closeError], 'Automation failed and browser cleanup failed', { cause: operationError });
    }
    throw closeError;
  }
  if (operationFailed) throw operationError;
  return result;
}

/** Install before navigation; covers every page, popup and reload in this context. */
export async function disableGamepads(context) {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'getGamepads', { value: () => [] });
  });
}

/** Wait for the real session to render, including cold dev-server flight-chunk compilation. */
export async function waitForFlightReady(page, minFrames = 5) {
  await page.waitForFunction((frames) => (window.__rb2?.session?.frames ?? 0) > frames, minFrames, { timeout: FLIGHT_READY_TIMEOUT_MS });
}

/** Ready remains paused until a trusted capture or keyboard-mode gesture. */
export async function waitForDefenseReady(page) {
  await page.waitForFunction(() => !!window.__rb2Defense?.scene, undefined, { timeout: FLIGHT_READY_TIMEOUT_MS });
}

/**
 * Wait for the page to draw `frames` more frames, and for at least `ms` on its clock. The game
 * and its menus read input once a frame, so a fixed wait can end before a slow frame has seen
 * it. Give `ms` only where the page itself counts time, as a held menu button does (400 ms).
 */
export async function waitFrames(page, frames = 4, ms = 0) {
  await page.evaluate(
    ([frames, ms]) =>
      new Promise((done) => {
        const start = performance.now();
        let drawn = 0;
        const count = () => (++drawn >= frames && performance.now() - start >= ms ? done() : requestAnimationFrame(count));
        requestAnimationFrame(count);
      }),
    [frames, ms],
  );
}

/** How long to wait for something the game's own time brings. Without a GPU that time runs slower than ours. */
export const GAME_TIME_TIMEOUT_MS = process.env.E2E_SWIFTSHADER ? 240_000 : 90_000;

/** Wait until the flight's clock reads `time` seconds. */
export async function waitFlightClock(page, time) {
  await page.waitForFunction((t) => (window.__rb2?.session?.time ?? 0) >= t, time, { timeout: GAME_TIME_TIMEOUT_MS });
}

/** Let the flight fly on for `seconds` of its own time, however long that takes to draw. */
export async function waitFlightTime(page, seconds) {
  await waitFlightClock(page, await page.evaluate((s) => window.__rb2.session.time + s, seconds));
}

/** The same for an airfield defense. */
export async function waitDefenseTime(page, seconds) {
  const until = await page.evaluate((s) => window.__rb2Defense.state.time + s, seconds);
  await page.waitForFunction((t) => window.__rb2Defense.state.time >= t, until, { timeout: GAME_TIME_TIMEOUT_MS });
}

/** Wait for fades and slides to end, and for a screen that is leaving to be gone. */
export async function waitAnimations(page) {
  await waitFrames(page, 2); // a change made just now starts its transition on the next frame
  await page.waitForFunction(
    () =>
      !document.querySelector('.rb-screen.leaving') &&
      !document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)),
  );
}
