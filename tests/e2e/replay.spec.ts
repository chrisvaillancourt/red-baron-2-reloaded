import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Browser, Download } from '@playwright/test';
import {
  drawing,
  expect,
  expectScreen,
  focusOn,
  passFlyingSchool,
  tapPad,
  test,
  waitFlightClock,
  waitForFlightReady,
  waitFrames,
  type Page,
} from './fixtures';

/**
 * The replay and photo mode (docs/game.md "Replay and photo mode"): photo mode from the pause card
 * comes back to the same moment, "Save picture" downloads a PNG of the picture alone at the screen's
 * resolution, and "Watch the flight" on the debrief plays the flight with its cameras and leaves
 * back to the debrief. With REPLAY_SHOTS=<dir>, the specs keep their pictures there.
 */

const SHOTS = process.env.REPLAY_SHOTS ?? '';
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** Width and height from a PNG's header. */
function pngSize(bytes: Uint8Array): { width: number; height: number } {
  expect(String.fromCharCode(bytes[1], bytes[2], bytes[3])).toBe('PNG');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

async function savedPicture(page: Page, name: string): Promise<{ width: number; height: number }> {
  const download: Promise<Download> = page.waitForEvent('download');
  await drawing(page, async () => {
    await page.locator('[data-photo="save"]').click();
    await download;
  });
  const d = await download;
  expect(d.suggestedFilename()).toMatch(/^red-baron-\d{4}-\d\d-\d\d-\d{6}\.png$/);
  const bytes = readFileSync(await d.path());
  if (SHOTS) writeFileSync(`${SHOTS}/${name}.png`, bytes);
  const size = pngSize(bytes);
  const want = await page.evaluate(() => ({ w: Math.round(innerWidth * devicePixelRatio), h: Math.round(innerHeight * devicePixelRatio) }));
  expect(Math.abs(size.width - want.w)).toBeLessThanOrEqual(1);
  expect(Math.abs(size.height - want.h)).toBeLessThanOrEqual(1);
  return size;
}

async function takeOff(page: Page, seconds: number): Promise<void> {
  await page.goto('/');
  await expectScreen(page, 'title');
  await page.click('text=Quick Mission');
  await expectScreen(page, 'quick');
  await page.click('text=To the briefing');
  await expectScreen(page, 'briefing');
  await page.click('button:has-text("Take off")');
  await passFlyingSchool(page);
  await waitForFlightReady(page);
  await waitFlightClock(page, seconds);
}

async function watchFlight(page: Page): Promise<void> {
  await page.evaluate(() => window.__rb2!.session!.abandon());
  await expectScreen(page, 'debrief');
  await page.getByTestId('watch-flight').click();
  await page.waitForFunction(() => (window.__rb2Replay?.frames ?? 0) > 5, undefined, { timeout: 90_000 });
}

test('photo mode from the pause card: still world, no HUD, a saved picture, and back to the same moment', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await takeOff(page, 6);
  await page.keyboard.press('Escape');
  const paused = page.locator('.hud-card[aria-label="Paused"]');
  await expect(paused).toBeVisible();
  await shot(page, 'desktop-pause-card');
  const before = await page.evaluate(() => {
    const s = window.__rb2!.session!;
    const p = s.player!.state.position;
    return { time: s.time, x: p.x, y: p.y, z: p.z, mode: s.cameraMode };
  });
  await paused.getByRole('button', { name: 'Photo mode' }).click();
  const panel = page.getByTestId('photo-mode');
  await expect(panel).toBeVisible();
  await expect(page.locator('.rb-hud')).toBeHidden();
  // Turn and zoom the camera, and roll it; the world holds still.
  const canvas = page.locator('.rb-flight canvas').first();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 - 40, { steps: 8 });
  await page.mouse.up();
  await page.mouse.wheel(0, -300);
  await panel.getByRole('slider', { name: 'Roll' }).fill('12');
  await waitFrames(page, 6);
  // The camera stays near his own aircraft (photoMode.ts LIVE_REACH_M, 80 m).
  const reach = await page.evaluate(() => {
    const s = window.__rb2!.session!;
    return s.photoCamera!.position.distanceTo(s.player!.state.position);
  });
  expect(reach).toBeGreaterThan(5);
  expect(reach).toBeLessThanOrEqual(80);
  await shot(page, 'desktop-flight-photo-mode');
  await savedPicture(page, 'saved-photo-flight');
  // Tab order in the panel: Save picture, then Back.
  await focusOn(panel.getByRole('button', { name: 'Save picture' }));
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Back' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toBeHidden();
  await expect(paused).toBeVisible();
  const after = await page.evaluate(() => {
    const s = window.__rb2!.session!;
    const p = s.player!.state.position;
    return { time: s.time, x: p.x, y: p.y, z: p.z, mode: s.cameraMode, paused: s.paused };
  });
  expect(after).toEqual({ ...before, paused: true });
  expect(errors).toEqual([]);
});

test('watch the flight from the debrief: play, cameras, jumps, photo mode, and back to the debrief', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await takeOff(page, 12);
  await watchFlight(page);
  const bar = page.getByTestId('replay-bar');
  await expect(bar).toBeVisible();
  const replay = () => page.evaluate(() => ({ ...window.__rb2Replay! }));
  const r0 = await replay();
  expect(r0.end).toBeGreaterThanOrEqual(11);
  await page.waitForFunction((t) => window.__rb2Replay!.time > t + 0.5, r0.time);
  await shot(page, 'desktop-replay-orbit');
  // A quarter speed: on a slow machine these frames would otherwise outlast the twelve seconds, and the replay stops at its end.
  await bar.getByRole('button', { name: '¼×' }).click();
  for (const [label, view] of [
    ['Chase', 'chase'],
    ['Fly-by', 'flyby'],
    ['Cockpit', 'cockpit'],
    ['Free', 'free'],
    ['Orbit', 'orbit'],
  ] as const) {
    await bar.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(async () => (await replay()).view).toBe(view);
    await waitFrames(page, 50);
    await shot(page, `desktop-replay-${view}`);
  }
  await bar.getByRole('button', { name: '1×', exact: true }).click();
  // Pause, jump to the end and back ten seconds; the keys work as the bar does.
  await bar.getByRole('button', { name: 'Pause' }).click();
  expect((await replay()).playing).toBe(false);
  await page.evaluate(() => window.__rb2Replay!.seek(window.__rb2Replay!.end));
  await bar.getByRole('button', { name: '−10 s' }).click();
  await expect.poll(async () => (await replay()).time).toBeLessThan(r0.end - 9);
  await page.keyboard.press('KeyK');
  await expect.poll(async () => (await replay()).playing).toBe(true);
  await bar.getByRole('button', { name: '¼×' }).click();
  await expect(bar.getByRole('button', { name: '¼×' })).toHaveAttribute('aria-pressed', 'true');
  // Tab walks the bar in order.
  await focusOn(bar.getByRole('button', { name: '−10 s' }));
  await page.keyboard.press('Tab');
  await expect(bar.getByRole('button', { name: 'Pause' })).toBeFocused();
  // Photo mode from the replay, a saved picture, and back to the bar.
  await bar.getByRole('button', { name: 'Photo mode' }).click();
  await expect(page.getByTestId('photo-mode')).toBeVisible();
  await expect(bar).toBeHidden();
  expect((await replay()).photo).toBe(true);
  await shot(page, 'desktop-replay-photo-mode');
  await savedPicture(page, 'saved-photo-replay');
  await page.keyboard.press('Escape');
  await expect(bar).toBeVisible();
  // A phone-sized window.
  await page.setViewportSize({ width: 390, height: 844 });
  await waitFrames(page, 20);
  await shot(page, 'phone-replay');
  await bar.getByRole('button', { name: 'Photo mode' }).click();
  await waitFrames(page, 10);
  await shot(page, 'phone-replay-photo-mode');
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: 'Leave replay' }).click();
  await expectScreen(page, 'debrief');
  await expect(page.getByTestId('watch-flight')).toBeVisible();
  await shot(page, 'phone-debrief');
  await page.setViewportSize({ width: 1280, height: 720 });
  await waitFrames(page, 4);
  await shot(page, 'desktop-debrief');
  expect(errors).toEqual([]);
});

async function controllerContext(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL });
  await context.addInitScript(() => {
    const pad = {
      index: 0,
      id: 'replay controller',
      connected: true,
      mapping: 'standard',
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    };
    Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] });
  });
  return context;
}

test('the replay follows a controller: D-pad along the bar, Y changes camera, B leaves', async ({ browser, baseURL }) => {
  const context = await controllerContext(browser, baseURL);
  try {
    const page = await context.newPage();
    await takeOff(page, 4);
    await watchFlight(page);
    const bar = page.getByTestId('replay-bar');
    await expect(bar.getByRole('button', { name: 'Pause' })).toBeFocused();
    await waitFrames(page);
    await tapPad(page, 15); // D-pad right
    await expect(bar.getByRole('button', { name: '+10 s' })).toBeFocused();
    const view = await page.evaluate(() => window.__rb2Replay!.view);
    await tapPad(page, 3); // Y
    await expect.poll(() => page.evaluate(() => window.__rb2Replay!.view)).not.toBe(view);
    await tapPad(page, 1); // B
    await expectScreen(page, 'debrief');
  } finally {
    await context.close();
  }
});
