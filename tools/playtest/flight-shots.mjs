// Playtest screenshot harness: launches a quick mission in the running dev
// server, flies a few seconds, then captures each requested view.
//
//   node tools/playtest/flight-shots.mjs --port 5301 --aircraft sopwith_camel \
//        --out /tmp/shots --views cockpit,chase,padlock --fly 4
//
// Extra: --enemy albatros_dv --count 2 --alt 1500 --start head-on --eval "<js>"
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { automationLaunchOptions, disableGamepads, waitFlightTime, waitForFlightReady, waitFrames } from './browser-automation.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);
const port = args.port ?? '5301';
const out = args.out ?? 'test-results/playtest';
const aircraft = args.aircraft ?? 'sopwith_camel';
// Views are comma-separated; use '|' instead when a view carries JS containing commas.
const views = (args.views ?? 'cockpit,chase').split((args.views ?? '').includes('|') ? '|' : ',');
const flySeconds = Number(args.fly ?? 4);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch(automationLaunchOptions());
const page = await browser.newPage({ viewport: { width: Number(args.w ?? 1280), height: Number(args.h ?? 720) } });
await disableGamepads(page.context());
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${port}/`);
await page.waitForFunction(() => !!window.__rb2?.services);
await page.evaluate(
  ({ aircraft, enemy, count, alt, start, wingmen, tod, realism }) => {
    const s = window.__rb2.services;
    const settings = s.getSettings();
    if (realism) settings.realism.flightModel = realism;
    const mission = s.campaign.buildQuickMission({
      playerAircraft: aircraft,
      enemyAircraft: enemy,
      enemyCount: count,
      wingmen,
      enemySkill: 'regular',
      wingmanSkill: 'regular',
      altitudeM: alt,
      startPosition: start,
      timeOfDay: tod,
      cloudCover: 0.3,
      type: 'dogfight',
    });
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;z-index:50';
    document.body.appendChild(host);
    window.__done = null;
    s.launcher.fly(mission, settings, host).then((r) => (window.__done = r));
  },
  {
    aircraft,
    enemy:
      args.enemy ??
      (aircraft.startsWith('fokker') || aircraft.startsWith('albatros') || aircraft.startsWith('pfalz') ? 'sopwith_camel' : 'albatros_dv'),
    count: Number(args.count ?? 1),
    alt: Number(args.alt ?? 1500),
    start: args.start ?? 'head-on',
    wingmen: Number(args.wingmen ?? 0),
    tod: args.tod ?? 'morning',
    realism: args.realism,
  },
);
await waitForFlightReady(page);
if (args.eval) await page.evaluate(args.eval);
// --keys Space,Equal : held for the last --hold seconds of the flight (default: all of it).
const keys = args.keys ? args.keys.split(',') : [];
const hold = Math.min(flySeconds, Number(args.hold ?? flySeconds));
await waitFlightTime(page, flySeconds - hold);
for (const k of keys) await page.keyboard.down(k);
await waitFlightTime(page, hold);
if (args.freeze !== 'no') await page.evaluate(() => window.__rb2.session.freeze(true));
const cmd = { cockpit: 'viewCockpit', chase: 'viewChase', padlock: 'viewPadlock', flyby: 'viewFlyby', target: 'viewTarget' };
for (const v of views) {
  const cut = v.indexOf(':');
  const name = cut < 0 ? v : v.slice(0, cut);
  const extra = cut < 0 ? '' : v.slice(cut + 1);
  await page.evaluate(({ c }) => window.__rb2.session.command(c), { c: cmd[name] ?? name });
  if (extra) await page.evaluate(extra);
  await waitFrames(page, 10, Number(args.settle ?? 700));
  await page.screenshot({ path: `${out}/${aircraft}-${name}.png` });
}
const state = await page.evaluate(() => {
  const p = window.__rb2.session.player;
  const others = window.__rb2.session.world.aircraft
    .filter((a) => a !== p)
    .map(
      (a) =>
        `${a.side === p?.side ? 'F' : 'E'}${Math.round(a.state.position.distanceTo(p.state.position))}m@${Math.round(a.state.altitude)}`,
    );
  return (
    p && {
      alt: Math.round(p.state.altitude),
      ias: Math.round(p.state.airspeed * 3.6),
      rpm: Math.round(p.state.engineRpm),
      g: +p.state.gLoad.toFixed(2),
      outcome: p.outcome,
      others,
    }
  );
});
console.log(JSON.stringify({ aircraft, state, errors: errors.slice(0, 5) }));
await browser.close();
