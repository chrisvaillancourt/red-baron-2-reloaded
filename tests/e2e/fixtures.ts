import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { disableGamepads, waitAnimations, waitFrames } from '../../tools/playtest/browser-automation.mjs';

export { expect, type CDPSession, type Page } from '@playwright/test';
export {
  FLIGHT_READY_TIMEOUT_MS,
  GAME_TIME_TIMEOUT_MS,
  waitAnimations,
  waitDefenseTime,
  waitFlightClock,
  waitFlightTime,
  waitForDefenseReady,
  waitForFlightReady,
  waitFrames,
} from '../../tools/playtest/browser-automation.mjs';

// Override the context, not just the initial page: new pages and reloads must also
// see no physical controller before any app code reads its buttons or axes (F-60).
export const test = base.extend({
  context: async ({ context }, use) => {
    await disableGamepads(context);
    await use(context);
  },
});

/** Boot the app for service-launched flights without depending on the menu layout. */
export async function bootApp(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: 30_000 });
}

/** First take-off on a fresh profile shows the Flying School primer. */
export async function passFlyingSchool(page: Page): Promise<void> {
  const ok = page.locator('.rb-modal:has-text("Flying School") button:has-text("Understood")');
  await expect(ok).toBeVisible({ timeout: 5_000 });
  await ok.click();
}

/** Wait until the menus show this screen and its entrance has ended. */
export async function expectScreen(page: Page, id: string): Promise<void> {
  await page.waitForFunction((want) => document.querySelector('.rb-screen:not(.leaving)')?.getAttribute('data-screen') === want, id, {
    timeout: 15_000,
  });
  await waitAnimations(page);
}

/**
 * Press a stubbed pad's button for one frame, then let the game see it up again. The release
 * happens in the page: a round trip per step could span enough slow frames to count as a hold.
 */
export async function tapPad(page: Page, button: number, controller = 0): Promise<void> {
  await page.evaluate(
    ({ button, controller }) =>
      new Promise<void>((done) => {
        const set = (pressed: boolean) =>
          Object.assign(navigator.getGamepads()[controller]!.buttons[button], { pressed, value: pressed ? 1 : 0 });
        set(true);
        requestAnimationFrame(() =>
          setTimeout(() => {
            // after every callback of that frame
            set(false);
            done();
          }),
        );
      }),
    { button, controller },
  );
  await waitFrames(page);
}

/**
 * Move the focus. A new screen, card or menu takes the focus itself on its next frame, so that
 * has to pass first or it takes the focus back.
 */
export async function focusOn(target: Locator): Promise<void> {
  await waitFrames(target.page());
  await target.focus();
}
