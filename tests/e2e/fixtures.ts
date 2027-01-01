import { expect, test as base, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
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

type DrawWindow = Window & { __drawing?: boolean };

/**
 * Leave out every draw of the picture unless `__drawing` is set. The game's own code still runs, and its shaders are still
 * compiled. The picture is what goes to the screen, and what goes frame after frame into a target with a depth buffer:
 * the scene pass, which the post effects read, and the shadow maps. Other draws into a texture stay on, because the
 * game does those once and keeps the result (the painted ground, the sky's reflections).
 */
const DRAW_ON_DEMAND = () => {
  const gl = WebGL2RenderingContext.prototype;
  /** What is bound for drawing; null is the screen. */
  const bound = new WeakMap<WebGL2RenderingContext, WebGLFramebuffer | null>();
  /** Targets with a depth buffer: in how many frames each was drawn into, and the last of them. */
  const withDepth = new WeakMap<WebGLFramebuffer, { frames: number; last: number }>();
  let frame = 0;
  const count = () => {
    frame++;
    requestAnimationFrame(count);
  };
  requestAnimationFrame(count);
  const methods = gl as unknown as Record<string, (...args: unknown[]) => void>;
  const bind = gl.bindFramebuffer;
  gl.bindFramebuffer = function (target, framebuffer) {
    if (target !== this.READ_FRAMEBUFFER) bound.set(this, framebuffer);
    bind.call(this, target, framebuffer);
  };
  for (const name of ['framebufferRenderbuffer', 'framebufferTexture2D', 'framebufferTextureLayer']) {
    const attach = methods[name];
    methods[name] = function (this: WebGL2RenderingContext, ...args) {
      const into = bound.get(this);
      const depth = args[1] === this.DEPTH_ATTACHMENT || args[1] === this.DEPTH_STENCIL_ATTACHMENT;
      if (into && depth && !withDepth.has(into)) withDepth.set(into, { frames: 0, last: -1 });
      attach.apply(this, args);
    };
  }
  const kept = (into: WebGLFramebuffer | null | undefined): boolean => {
    if (!into) return false;
    const seen = withDepth.get(into);
    if (!seen) return true;
    if (seen.last !== frame) {
      seen.last = frame;
      seen.frames++;
    }
    return seen.frames <= 3;
  };
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) {
    const draw = methods[name];
    methods[name] = function (this: WebGL2RenderingContext, ...args) {
      if ((window as DrawWindow).__drawing || kept(bound.get(this))) draw.apply(this, args);
    };
  }
};

/**
 * Run something that looks at the picture. Without a GPU the processor draws every pixel, which was a third or more of
 * the browser tests' time, and almost no frame is looked at. So the page draws only in here, and for `page.screenshot`.
 * Any other picture, such as `locator.screenshot`, has to be taken in here, or it comes out blank. On a GPU every frame is
 * drawn anyway.
 */
export async function drawing<T>(page: Page, look: () => Promise<T>): Promise<T> {
  if (!process.env.E2E_SWIFTSHADER) return look();
  // Says whether it was on, so that a picture taken inside another `drawing` leaves it on.
  const set = (on: boolean) =>
    page.evaluate((on) => {
      const was = !!(window as DrawWindow).__drawing;
      (window as DrawWindow).__drawing = on;
      return was;
    }, on);
  const was = await set(true);
  await waitFrames(page, 2);
  try {
    return await look();
  } finally {
    await set(was).catch(() => {}); // The page may be gone; the error that closed it is the one to see.
  }
}

/** Set up every context of this browser, and every page in it: the specs' own ones too, not only the `page` fixture's. */
function everywhere(browser: Browser, context: (c: BrowserContext) => Promise<void>, page: (p: Page) => void): void {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const c = await newContext(options);
    await context(c);
    c.on('page', page);
    return c;
  };
}

function drawOnDemand(browser: Browser): void {
  everywhere(
    browser,
    (c) => c.addInitScript(DRAW_ON_DEMAND).then(() => {}),
    (page) => {
      const screenshot = page.screenshot.bind(page);
      page.screenshot = (options) => drawing(page, () => screenshot(options));
    },
  );
}

/**
 * E2E_RENDERER=webgpu|webgl forces one of WebGPURenderer's backends (src/render/gpuRenderer.ts), however and in whatever
 * context a spec opens the game: one that wrote goto('/') itself, or made its own context, once passed for the
 * fallback without ever running it. The game throws when it can't have the one asked for.
 */
function forceRenderer(browser: Browser, renderer: string): void {
  everywhere(
    browser,
    async () => {},
    (page) => {
      const goto = page.goto.bind(page);
      page.goto = (url, options) =>
        goto(/^\/(\?|$)/.test(url) ? `${url}${url.includes('?') ? '&' : '?'}renderer=${renderer}` : url, options);
    },
  );
}

// Override the context, not just the initial page: new pages and reloads must also
// see no physical controller before any app code reads its buttons or axes (F-60).
export const test = base.extend<object, { browser: Browser }>({
  browser: [
    async ({ browser }, use) => {
      if (process.env.E2E_SWIFTSHADER) drawOnDemand(browser);
      if (process.env.E2E_RENDERER) forceRenderer(browser, process.env.E2E_RENDERER);
      await use(browser);
    },
    { scope: 'worker' },
  ],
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
