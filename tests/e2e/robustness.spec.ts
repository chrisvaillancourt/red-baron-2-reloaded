import {
  bootApp,
  drawing,
  expect,
  expectScreen,
  passFlyingSchool,
  test,
  waitAnimations,
  waitFlightClock,
  waitFlightTime,
  waitForFlightReady,
  waitFrames,
  type Page,
} from './fixtures';

/**
 * Failure handling in the real browser game (docs/game.md "Robustness"):
 *  - an exception inside a frame ends the flight with the "Flight interrupted"
 *    card, records nothing, and leaves a working app (a second flight flies);
 *  - a lost WebGL context is survived when the browser restores it, and ends
 *    the flight cleanly when it doesn't;
 *  - a missing aircraft model falls back to the procedural mesh;
 *  - no WebAudio still boots and flies (silent engine);
 *  - an uncaught error outside a flight shows the recoverable fatal overlay
 *    whose "Return to menu" remounts the menus.
 */

type Win = Window & { __result?: unknown; __error?: string };

function collectErrors(page: Page, allow: RegExp[] = []): string[] {
  const errors: string[] = [];
  const ok = (t: string) => t.startsWith('Failed to load resource') || allow.some((r) => r.test(t));
  page.on('console', (m) => {
    if (m.type() === 'error' && !ok(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => {
    if (!ok(e.message)) errors.push(e.message);
  });
  return errors;
}

async function fly(page: Page, aircraft = 'sopwith_camel'): Promise<void> {
  await page.evaluate((ac) => {
    const s = window.__rb2!.services!;
    const m = s.campaign.buildQuickMission({
      playerAircraft: ac as never,
      enemyAircraft: 'albatros_dv',
      enemyCount: 1,
      wingmen: 0,
      enemySkill: 'novice',
      wingmanSkill: 'regular',
      altitudeM: 1500,
      startPosition: 'head-on',
      timeOfDay: 'morning',
      cloudCover: 0.2,
      type: 'dogfight',
    });
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;z-index:1000';
    document.body.appendChild(host);
    const w = window as Win;
    w.__result = undefined;
    w.__error = undefined;
    s.launcher.fly(m, s.getSettings(), host).then(
      (r) => ((w.__result = r), host.remove()),
      (e) => ((w.__error = String(e)), host.remove()),
    );
  }, aircraft);
  await waitForFlightReady(page);
}

async function settled(page: Page): Promise<{ result?: unknown; error?: string }> {
  await page.waitForFunction(() => (window as Win).__result !== undefined || (window as Win).__error !== undefined, undefined, {
    timeout: 30_000,
  });
  return page.evaluate(() => ({ result: (window as Win).__result, error: (window as Win).__error }));
}

test('an error inside a frame interrupts the flight cleanly and the app stays usable', async ({ page }) => {
  const errors = collectErrors(page, [/Flight session failed/, /injected frame fault/]);
  await bootApp(page);
  await fly(page);
  await page.evaluate(() => window.__rb2!.session!.throwNextFrame('injected frame fault'));
  const r = await settled(page);
  expect(r.error).toContain('injected frame fault');
  const card = page.locator('#rb-flight-error');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Flight interrupted');
  await expect(page.locator('.rb-flight')).toHaveCount(0);
  await card.getByRole('button', { name: 'Return to menu' }).click();
  await expect(card).toHaveCount(0);
  // A second flight works after the failure.
  await fly(page);
  await page.evaluate(() => window.__rb2!.session!.abandon());
  expect((await settled(page)).result).toBeTruthy();
  expect(errors).toEqual([]);
});

test('a mid-flight error launched from the menus shows only the interrupted card, not the start-failure toast', async ({ page }) => {
  collectErrors(page, [/Flight session failed/, /injected frame fault/, /flight failed/]);
  await page.goto('/');
  await page.waitForFunction(() => document.querySelector('.rb-screen')?.getAttribute('data-screen') === 'title', undefined, {
    timeout: 30_000,
  });
  await page.click('text=Quick Mission');
  await page.click('text=To the briefing');
  await page.click('button:has-text("Take off")');
  await page.locator('.rb-modal:has-text("Flying School") button:has-text("Understood")').click();
  await waitForFlightReady(page);
  await page.evaluate(() => window.__rb2!.session!.throwNextFrame('injected frame fault'));
  const card = page.locator('#rb-flight-error');
  await expect(card).toContainText('Flight interrupted');
  await expect(page.locator('.rb-ui')).toBeVisible();
  await waitFrames(page, 10);
  // Counted once: a retrying expect() would pass when the toast times out on its own.
  expect(await page.locator('.rb-toast').count()).toBe(0);
});

/** Scroll over the middle of the flight; the throttle moves if the mouse still reaches the game. */
async function wheelMovesThrottle(page: Page): Promise<boolean> {
  const before = await page.evaluate(() => window.__rb2!.session!.player!.controls.throttle);
  const size = page.viewportSize()!;
  await page.mouse.move(size.width / 2, size.height / 2);
  await page.mouse.wheel(0, before > 0.5 ? 400 : -400);
  await waitFrames(page, 4);
  const after = await page.evaluate(() => window.__rb2!.session!.player!.controls.throttle);
  return Math.abs(after - before) > 0.02;
}

/** Lose the device, and wait until the flight flies again and shows a real picture, with the mouse working. */
async function loseAndRecover(page: Page, opts?: { loseNext?: number }): Promise<void> {
  await page.evaluate((o) => window.__rb2!.session!.simulateContextLoss(true, o), opts);
  await waitFrames(page);
  const lostAt = await page.evaluate(() => window.__rb2!.session!.time);
  await waitFlightClock(page, lostAt + 1); // simulation resumed
  const px = await drawing(page, () => page.evaluate(() => window.__rb2!.session!.samplePixels()));
  expect(px.nonBlack).toBeGreaterThan(px.total * 0.5); // and it draws again, where it can be seen
  expect(await wheelMovesThrottle(page)).toBe(true);
}

test('survives a lost graphics device twice, with the picture and the mouse back each time', async ({ page }) => {
  const errors = collectErrors(page, [/CONTEXT_LOST_WEBGL/i, /context lost/i, /device lost/i]);
  await bootApp(page);
  await fly(page);
  expect(await wheelMovesThrottle(page)).toBe(true);
  await loseAndRecover(page);
  await loseAndRecover(page);
  expect(await page.evaluate(() => window.__rb2!.session!.rendererStarts)).toBe(2);
  // One drawn canvas beneath the flight's own, which keeps the input and focus.
  expect(await page.locator('.rb-flight canvas').count()).toBe(2);
  await page.evaluate(() => window.__rb2!.session!.abandon());
  expect((await settled(page)).result).toBeTruthy();
  expect(errors).toEqual([]);
});

test('starts again when the new graphics device is lost while it loads', async ({ page }) => {
  const errors = collectErrors(page, [/CONTEXT_LOST_WEBGL/i, /context lost/i, /device lost/i]);
  await bootApp(page);
  await fly(page);
  await loseAndRecover(page, { loseNext: 1 });
  expect(await page.evaluate(() => window.__rb2!.session!.rendererStarts)).toBe(2);
  await page.evaluate(() => window.__rb2!.session!.abandon());
  expect((await settled(page)).result).toBeTruthy();
  expect(errors).toEqual([]);
});

test('when no new renderer can start, the flight ends there with its result and debrief', async ({ page }) => {
  collectErrors(page);
  await page.goto('/');
  await expectScreen(page, 'title');
  await page.click('text=Quick Mission');
  await page.click('text=To the briefing');
  await page.click('button:has-text("Take off")');
  await passFlyingSchool(page);
  await waitForFlightReady(page);
  await waitFlightTime(page, 1);
  await page.evaluate(() => window.__rb2!.session!.simulateContextLoss(false));
  const debrief = page.locator('[data-screen="debrief"]:not(.leaving)');
  await expect(debrief).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#rb-flight-error')).toHaveCount(0);
  await expect(page.locator('.rb-flight')).toHaveCount(0);
  // The debrief says why the flight stopped, on the page that reports it.
  for (let i = 0; i < 6 && !(await debrief.locator('.graphics-lost').isVisible()); i++) {
    await page.keyboard.press('Enter');
    await waitAnimations(page);
  }
  await expect(debrief.locator('.graphics-lost')).toContainText('graphics device failed');
});

test('a flight that cannot bring its graphics back keeps what it scored', async ({ page }) => {
  collectErrors(page);
  await bootApp(page);
  await fly(page);
  // A victory already in the log before the device goes.
  await page.evaluate(() => {
    const s = window.__rb2!.session!;
    const enemy = s.world.aircraft.find((a) => a.side !== s.player!.side)!;
    enemy.damage.lastAttackerId = s.player!.id;
    enemy.outcome = 'shot-down';
  });
  await waitFrames(page, 4);
  await page.evaluate(() => window.__rb2!.session!.simulateContextLoss(false));
  const r = (await settled(page)).result as { graphicsLost?: boolean; claims: unknown[]; enemyLosses: number };
  expect(r.graphicsLost).toBe(true);
  expect(r.enemyLosses).toBe(1);
  expect(r.claims.length).toBe(1);
});

test('Airfield Defense losing its device while it loads ends the battery, not a battery over black', async ({ page }) => {
  const errors = collectErrors(page, [/CONTEXT_LOST_WEBGL/i, /context lost/i, /device lost/i, /Graphics/]);
  await page.goto('/');
  await expectScreen(page, 'title');
  // Lose the device once the loading screen has begun building pipelines: on WebGPU its drawings ask for them
  // (D-156), on the fallback its compileAsync does.
  await page.evaluate(() => {
    type Device = { destroy(): void; createRenderPipelineAsync(d: unknown): Promise<unknown> };
    type R = { compileAsync(...a: unknown[]): Promise<unknown>; backend: { gl?: WebGL2RenderingContext; device?: Device } };
    type L = R & { onDeviceLost(info: object): void; domElement: HTMLCanvasElement };
    const t = setInterval(() => {
      const w = (window as unknown as { __rb2render?: { renderer: L } }).__rb2render;
      // The defense's own renderer, not one the menus may have made.
      if (!w?.renderer.domElement.classList.contains('defense-canvas')) return;
      clearInterval(t);
      const r = w.renderer;
      const lose = () => {
        (window as { __lostInLoad?: boolean }).__lostInLoad = true;
        const ext = r.backend.gl?.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
        else {
          r.onDeviceLost({ api: 'WebGPU', message: 'simulated', reason: null, originalEvent: null });
          r.backend.device?.destroy();
        }
      };
      const device = r.backend.device;
      if (device) {
        const make = device.createRenderPipelineAsync.bind(device);
        device.createRenderPipelineAsync = (d) => {
          device.createRenderPipelineAsync = make;
          const p = make(d);
          lose();
          return p;
        };
        return;
      }
      const compile = r.compileAsync.bind(r);
      r.compileAsync = (...a) => {
        r.compileAsync = compile;
        const p = compile(...a);
        lose();
        return p;
      };
    }, 5);
  });
  await page.getByRole('button', { name: /Airfield Defense/ }).click();
  await page.locator('[data-screen="defense-briefing"]:not(.leaving)').getByRole('button', { name: 'Man the guns', exact: true }).click();
  await page.waitForFunction(() => (window as { __lostInLoad?: boolean }).__lostInLoad === true, undefined, { timeout: 60_000 });
  // The battery goes away, with its canvas; at the reviewed commit it stayed, 'ready' over a black picture.
  await page.waitForFunction(() => !document.querySelector('.rb-defense, .defense-canvas'), undefined, { timeout: 60_000 });
  await expect(page.getByText('Battery ready. Man the guns.')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a missing aircraft model falls back to the procedural mesh', async ({ page }) => {
  const errors = collectErrors(page);
  await page.route('**/models/sopwith_camel.glb', (route) => route.fulfill({ status: 404, body: 'gone' }));
  await bootApp(page);
  await fly(page, 'sopwith_camel');
  const vis = await page.evaluate(() => {
    const s = window.__rb2!.session!;
    const v = s.visuals.get(s.player!.id)!;
    let meshes = 0;
    v.object.traverse((o) => {
      if ((o as { isMesh?: boolean }).isMesh) meshes++;
    });
    return { meshes };
  });
  expect(vis.meshes).toBeGreaterThan(5);
  await page.evaluate(() => window.__rb2!.session!.abandon());
  expect((await settled(page)).result).toBeTruthy();
  expect(errors).toEqual([]);
});

test('boots and flies with no WebAudio (silent engine)', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).AudioContext;
    delete (window as unknown as Record<string, unknown>).webkitAudioContext;
  });
  await bootApp(page);
  await page.mouse.click(10, 10); // first gesture: the UI tries to resume audio
  await fly(page);
  await page.keyboard.down('Space');
  await waitFlightTime(page, 0.8);
  await page.keyboard.up('Space');
  await page.evaluate(() => window.__rb2!.session!.abandon());
  expect((await settled(page)).result).toBeTruthy();
  expect(errors).toEqual([]);
});

test('closing the tab mid-flight neither loses nor advances the career', async ({ page }) => {
  const errors = collectErrors(page);
  await bootApp(page);
  const before = await page.evaluate(() => {
    const s = window.__rb2!.services!;
    const p = s.campaign.createPilot({
      firstName: 'Interrupted',
      lastName: 'Flight',
      nation: 'germany',
      startDate: '1917-04-10',
      difficulty: 'pilot',
    });
    const m = s.campaign.generateMission(p);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;z-index:1000';
    document.body.appendChild(host);
    void s.launcher.fly(m, s.getSettings(), host);
    return { id: p.id, date: p.date, missions: p.missionsFlown, missionId: m.id };
  });
  await waitForFlightReady(page);
  await page.reload(); // the tab goes away mid-flight
  await page.waitForFunction(() => !!window.__rb2?.services, undefined, { timeout: 30_000 });
  const after = await page.evaluate((id) => {
    const s = window.__rb2!.services!;
    const p = s.campaign.loadPilot(id);
    return p ? { date: p.date, missions: p.missionsFlown, missionId: s.campaign.generateMission(p).id } : null;
  }, before.id);
  expect(after).not.toBeNull();
  expect(after!.date).toBe(before.date);
  expect(after!.missions).toBe(before.missions);
  // The same sortie is waiting: nothing was recorded, nothing skipped.
  expect(after!.missionId).toBe(before.missionId);
  expect(errors).toEqual([]);
});

test('an uncaught error outside a flight offers a working "Return to menu"', async ({ page }) => {
  collectErrors(page, [/injected menu fault/]);
  await bootApp(page);
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('injected menu fault');
    });
  });
  const overlay = page.locator('#rb-fatal');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText('injected menu fault');
  await overlay.getByRole('button', { name: 'Return to menu' }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('.rb-ui')).toHaveCount(1);
  await expect(page.locator('.rb-ui')).toBeVisible();
  // Benign browser noise is ignored.
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('ResizeObserver loop completed with undelivered notifications.');
    });
  });
  await waitFrames(page, 10);
  await expect(overlay).toHaveCount(0);
});
