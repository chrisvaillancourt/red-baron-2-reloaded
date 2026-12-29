import { expect, test, waitForFlightReady, type Page } from './fixtures';

/**
 * The Logitech Extreme 3D in the real flight: axes as Chromium reports them, resting off
 * centre as the real one does. A button gets a new action in Options, which survives a reload;
 * then the stick flies, sets the throttle, works the pause card and shows its own hint. The stub is not hardware evidence (docs/PLAYTEST.md has that checklist).
 */
const REST = { 0: 0.126, 1: -0.232, 5: -0.012, 6: -1, 9: 9 / 7 };

async function axes(page: Page, change: Record<number, number>) {
  await page.evaluate((c) => Object.assign(navigator.getGamepads()[0]!.axes as number[], c), change);
  await page.waitForTimeout(150);
}
/** `n` is the number printed on the stick. */
async function tap(page: Page, n: number) {
  for (const pressed of [true, false]) {
    await page.evaluate(({ n, pressed }) => Object.assign(navigator.getGamepads()[0]!.buttons[n - 1], { pressed, value: pressed ? 1 : 0 }), { n, pressed });
    await page.waitForTimeout(120);
  }
}
const flight = (page: Page) => page.evaluate(() => {
  const s = window.__rb2!.session!;
  const c = s.player!.controls;
  return { paused: s.paused, mode: s.cameraMode, roll: c.roll, pitch: c.pitch, throttle: c.throttle };
});

test('flight stick: button choice in Options, flies from its resting place, lever, hat, pause card and hint', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  const errors: string[] = [];
  try {
    await context.addInitScript((rest) => {
      const pad = { index: 0, id: 'Logitech Extreme 3D (Vendor: 046d Product: c215)', connected: true, mapping: '', timestamp: 0,
        axes: Object.assign(new Array(10).fill(0), rest), buttons: Array.from({ length: 12 }, () => ({ pressed: false, touched: false, value: 0 })) };
      Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] });
    }, REST);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: 30_000 });

    await page.getByRole('button', { name: /Options/ }).click();
    const options = page.locator('[data-screen="options"]:not(.leaving)');
    await options.getByRole('tab', { name: 'Joystick', exact: true }).click();
    await expect(options.getByRole('status')).toHaveText('Logitech Extreme 3D connected.');
    await page.evaluate(() => Object.assign(navigator.getGamepads()[0]!.buttons[2], { pressed: true, value: 1 }));
    await expect(options.locator('tr.pressed')).toHaveCount(1);
    await expect(options.locator('tr.pressed td').first()).toHaveText('3');
    await options.getByRole('combobox', { name: 'Joystick button 3' }).selectOption('viewFlyby');
    await page.waitForTimeout(500); // The screen's entrance fade.
    await page.screenshot({ path: 'test-results/flight-stick-options.png' });
    await page.reload();
    await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: 30_000 });
    await page.evaluate(() => {
      const s = window.__rb2!.services!;
      const m = s.campaign.buildQuickMission({ type: 'dogfight', playerAircraft: 'sopwith_camel', enemyAircraft: 'albatros_dv',
        enemySkill: 'regular', wingmanSkill: 'regular', wingmen: 0, enemyCount: 1, altitudeM: 2000, timeOfDay: 'midday',
        cloudCover: 0.1, startPosition: 'head-on' } as never);
      (document.querySelector('.rb-ui') as HTMLElement).hidden = true;
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;z-index:1000';
      document.body.appendChild(host);
      void s.launcher.fly(m, s.getSettings(), host); // default settings: mouse-aim on
    });
    await waitForFlightReady(page);
    await page.waitForTimeout(900); // The stick's centre is learned.
    const start = await flight(page);

    await axes(page, { 0: 1 });
    expect((await flight(page)).roll).toBeGreaterThan(0.9);
    await axes(page, REST);
    // Centred is centred: neither the resting offset nor the mouse-aim pilot moves the controls.
    expect(await flight(page)).toMatchObject({ roll: 0, pitch: 0, throttle: start.throttle });
    await expect(page.locator('.hud-hint')).toContainText('Pilot: stick flies; twist steers rudder; lever sets throttle');
    await expect(page.locator('.hud-hint')).toContainText('3 selects fly-by view');

    await axes(page, { 6: 0.004 }); // the middle: 128 of 255
    expect((await flight(page)).throttle).toBeCloseTo(0.5, 2);
    expect(start.mode).toBe('cockpit');
    await tap(page, 2);
    expect((await flight(page)).mode).toBe('chase');
    await tap(page, 8); // chase again: orbit
    expect((await flight(page)).mode).toBe('orbit');
    await tap(page, 2);
    expect((await flight(page)).mode).toBe('cockpit');
    await tap(page, 3); // the button changed in Options
    expect((await flight(page)).mode).toBe('flyby');
    await tap(page, 2);
    expect((await flight(page)).mode).toBe('cockpit');
    await axes(page, { 9: norm(6) }); // hat left
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'test-results/flight-stick-hat-left.png' });
    await axes(page, { 9: 9 / 7 });

    await tap(page, 9);
    await expect(page.locator('.hud-map')).toContainText('stick 9 — close map');
    await tap(page, 9);
    await expect(page.locator('.hud-map')).toHaveCount(0);

    // Pause card: the stick moves, the trigger selects, 2 backs out.
    await tap(page, 10);
    const card = page.locator('.hud-card[aria-label="Paused"]');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Flight actions' }).focus();
    await tap(page, 1);
    await expect(page.locator('.hud-actions')).toBeVisible();
    await tap(page, 2);
    await expect(card).toBeVisible();
    await tap(page, 2);
    await expect(card).toHaveCount(0);
    await expect.poll(async () => (await flight(page)).paused).toBe(false);
    await page.screenshot({ path: 'test-results/flight-stick.png' });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

/** A hat direction in eighths clockwise, as Chromium scales it. */
function norm(eighth: number): number {
  return (2 * eighth) / 7 - 1;
}
