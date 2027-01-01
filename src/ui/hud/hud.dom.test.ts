/**
 * What the HUD shows for a given view, read off the laid-out page: text, which instruments
 * are up, and where the markers sit. Colours, sizes and fonts belong to hud.css.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../core/settings';
import type { GameSettings } from '../../core/types';
import { createHud } from './hud';
import type { Hud, HudBombsight, HudGun, HudScreenPoint, HudTarget, HudView, HudWaypoint } from './types';

const WIDTH = 1280;
const HEIGHT = 720;

const mounted: { host: HTMLElement; hud: Hud }[] = [];

function mount(change: Partial<GameSettings> = {}): { hud: Hud; host: HTMLElement } {
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:0;top:0;width:${WIDTH}px;height:${HEIGHT}px`;
  document.body.append(host);
  const hud = createHud(host, { ...structuredClone(DEFAULT_SETTINGS), ...change });
  mounted.push({ host, hud });
  return { hud, host };
}

afterEach(() => {
  for (const { hud, host } of mounted.splice(0)) {
    hud.dispose();
    host.remove();
  }
});

const at = (x: number, y: number): HudScreenPoint => ({ x, y, onScreen: true });
const off = (edgeAngle: number): HudScreenPoint => ({ x: 2, y: 2, onScreen: false, edgeAngle });

const vickers = (o: Partial<HudGun> = {}): HudGun => ({
  label: 'Vickers',
  roundsLeft: 400,
  capacity: 400,
  spares: 0,
  jammed: false,
  jamClearProgress: 0,
  reloading: 0,
  heat: 0,
  ...o,
});
const UNLIMITED = { roundsLeft: Infinity, spares: Infinity };
const lewis = (o: Partial<HudGun> = {}): HudGun => ({ ...vickers(), label: 'Lewis', roundsLeft: 97, capacity: 97, spares: 3, ...o });

const albatros = (o: Partial<HudTarget> = {}): HudTarget => ({
  name: 'Ltn. Weber',
  type: 'Albatros D.V',
  kind: 'aircraft',
  friendly: false,
  range: 420,
  closure: 8,
  screen: at(0.4, 0.3),
  damage: 0.25,
  isAce: false,
  ...o,
});
const patrol = (o: Partial<HudWaypoint> = {}): HudWaypoint => ({
  index: 1,
  total: 4,
  label: 'Patrol',
  distance: 5200,
  bearing: 0.2,
  screen: at(0.2, 0.4),
  ...o,
});

/** A British scout cruising with nothing in sight. */
function view(o: Partial<HudView> = {}): HudView {
  return {
    nation: 'britain',
    view: 'chase',
    showInstruments: true,
    airspeed: 45,
    altitude: 2400,
    heightAboveGround: 2350,
    verticalSpeed: 0,
    heading: Math.PI / 2,
    gLoad: 1,
    rpm: 1200,
    maxRpm: 1250,
    throttle: 0.8,
    blip: false,
    engineType: 'rotary',
    fuelL: 80,
    fuelCapacityL: 160,
    stalled: false,
    onGround: false,
    guns: [vickers()],
    damage: {
      engine: 0,
      fuselage: 0,
      leftWing: 0,
      rightWing: 0,
      tail: 0,
      controls: 0,
      fuelTank: 0,
      onFire: false,
      smoking: false,
      fuelLeak: false,
      engineDead: false,
      pilotWounded: false,
    },
    target: null,
    padlock: { active: false },
    threats: [],
    wingmen: [],
    waypoint: null,
    gunReticle: at(0.5, 0.5),
    mouseAim: null,
    timeCompression: 1,
    missionTime: 61,
    hint: null,
    seat: null,
    gunnerSight: null,
    bombsight: null,
    bombs: null,
    ...o,
  };
}
const damaged = (o: Partial<HudView['damage']>): HudView['damage'] => ({ ...view().damage, ...o });

const OBSERVER = { label: 'Observer', index: 2, count: 2, aiFlying: true };
/** One view of each kind the HUD has to draw. */
const STATES: Record<string, HudView> = {
  cruise: view(),
  'cruise, metric': view({ nation: 'germany', maxRpm: 1400 }),
  cockpit: view({
    view: 'cockpit',
    showInstruments: false,
    gunReticle: at(0.5, 0.52),
    mouseAim: { aim: at(0.62, 0.4), nose: at(0.5, 0.5) },
  }),
  fight: view({
    airspeed: 61,
    altitude: 1810,
    heading: 4,
    gLoad: 4.1,
    rpm: 900,
    throttle: 1,
    blip: true,
    fuelL: 30,
    missionTime: 754.5,
    timeCompression: 2,
    guns: [vickers({ roundsLeft: 211, heat: 0.6, jammed: true, jamClearProgress: 0.7 })],
    damage: damaged({ engine: 0.2, leftWing: 0.6, tail: 1, onFire: true }),
    target: albatros({ friendly: false, isAce: true, screen: at(0.7, 0.5), lead: at(0.72, 0.48) }),
    padlock: { active: true, name: 'Ltn. Weber' },
    threats: [
      { angle: 3, distance: 300, danger: true },
      { angle: -1, distance: 2000, danger: false },
    ],
    wingmen: [
      { name: 'Pemberton', status: 'engaged' },
      { name: 'Hughes', status: 'down' },
    ],
    waypoint: patrol(),
    sunGlare: { x: 0.8, y: 0.1, radius: 0.3, strength: 0.7 },
    hint: 'Aim ahead',
  }),
  'target and waypoint out of view': view({
    target: albatros({ friendly: true, screen: off(2) }),
    waypoint: patrol({ screen: off(-1), bearing: -2 }),
    sunGlare: { x: 0.2, y: 0.3, radius: 0.3, strength: 0.2 },
  }),
  'waypoint under the target': view({
    target: albatros({ kind: 'balloon', damage: undefined }),
    waypoint: patrol({ screen: at(0.4, 0.31), index: 2 }),
  }),
  gunner: view({
    view: 'gunner',
    showInstruments: false,
    seat: OBSERVER,
    guns: [lewis({ roundsLeft: 40, reloading: 0.3 })],
    gunReticle: null,
    gunnerSight: {
      ring: at(0.4, 0.5),
      limited: true,
      arcEdges: [
        [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.9 },
        ],
      ],
    },
  }),
  'gunner, gun free': view({
    view: 'gunner',
    showInstruments: false,
    seat: OBSERVER,
    guns: [lewis()],
    gunReticle: null,
    gunnerSight: { ring: at(0.4, 0.5), limited: false, arcEdges: [] },
  }),
  'unlimited ammunition': view({ guns: [vickers(UNLIMITED), lewis(UNLIMITED)] }),
  "pilot's seat of a two-seater": view({ seat: { label: 'Pilot', index: 1, count: 2, aiFlying: false }, guns: [vickers(), lewis()] }),
  bombsight: view({
    view: 'bombsight',
    showInstruments: false,
    seat: OBSERVER,
    guns: [],
    gunReticle: null,
    bombs: { left: 2, total: 4, next: '20 lb Cooper' },
    bombsight: {
      impact: at(0.5, 0.6),
      driftAngle: 0.2,
      wire: [at(0.5, 0), at(0.52, 0.5), at(0.54, 1)],
      cue: 'release',
      timeToRelease: 0,
      crossM: 3,
      target: at(0.5, 0.58),
      releaseKey: 'R',
    },
  }),
  'bombsight without a wire': view({
    view: 'bombsight',
    showInstruments: false,
    seat: OBSERVER,
    gunReticle: null,
    bombs: { left: 0, total: 4, next: null },
    bombsight: { impact: null, driftAngle: -0.2, wire: [], cue: 'none', timeToRelease: null, crossM: 0, target: null, releaseKey: 'R' },
  }),
};

/** Not hidden by the style sheet (checkVisibility() counts an SVG group under `display: none` as visible). */
function isShown(e: Element): boolean {
  for (let a: Element | null = e; a; a = a.parentElement) if (getComputedStyle(a).display === 'none') return false;
  return true;
}
/** Visible elements in page order. */
function visible(host: HTMLElement, selector: string): Element[] {
  return [...host.querySelectorAll(selector)].filter(isShown);
}
/** The text of each visible element, with runs of white space as one space. */
function texts(host: HTMLElement, selector: string): string[] {
  return visible(host, selector).map((e) => e.textContent.replace(/\s+/g, ' ').trim());
}
/** Where a marker's mark is centred, in whole px of the host; null when it isn't shown. */
function centre(host: HTMLElement, selector: string): [number, number] | null {
  const [mark] = visible(host, selector);
  if (!mark) return null;
  const r = mark.getBoundingClientRect();
  return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
}
/** One frame plus the ResizeObserver callbacks after it. */
const layout = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done)));

describe('HUD readouts', () => {
  const figures = (host: HTMLElement) => texts(host, '.hud-readout .r').slice(0, 2);

  it('gives speed and height in the units of the pilot’s service, or those of the settings', () => {
    const v = view({ view: 'cockpit', showInstruments: false });
    const auto = mount();
    auto.hud.update(v);
    expect(figures(auto.host)).toEqual(['SPEED MPH101', 'ALT FT7,850']);
    auto.hud.update({ ...v, nation: 'germany' });
    expect(figures(auto.host)).toEqual(['SPEED KM/H162', 'ALT M2,400']);
    const metric = mount({ units: 'metric' });
    metric.hud.update(v);
    expect(figures(metric.host)).toEqual(['SPEED KM/H162', 'ALT M2,400']);
  });

  it('follows heading, revs, load, mission time and time compression', () => {
    const { hud, host } = mount();
    const read = () =>
      [texts(host, '.hud-heading'), texts(host, '.hud-readout .r').slice(-1), texts(host, '.hud-status > :not(.hud-wingmen)')].flat();
    hud.update(view({ showInstruments: false }));
    expect(read()).toEqual(['090°', 'G1.0', '00:01:01']);
    hud.update(view({ showInstruments: false, heading: -0.001, gLoad: 3.24, missionTime: 3723.9, timeCompression: 4 }));
    expect(read()).toEqual(['000°', 'G3.2', '×4', '01:02:03']);
    hud.update(view({ showInstruments: false }));
    expect(read()).toEqual(['090°', 'G1.0', '00:01:01']);
  });

  it('turns the needles of the outside view’s gauges, and builds new gauges for other units', () => {
    const { hud, host } = mount();
    const needles = () => [...host.querySelectorAll('.gauge :is(.needle, .card)')].map((n) => n.getAttribute('transform'));
    hud.update(view());
    const cruise = needles();
    expect(visible(host, '.gauge')).toHaveLength(5);
    hud.update(view({ airspeed: 30, altitude: 900, rpm: 700, heading: 3, fuelL: 20 }));
    expect(needles().filter((n, i) => n === cruise[i])).toEqual([]);
    hud.update(view());
    expect(needles()).toEqual(cruise);
    hud.update(view({ showInstruments: false }));
    expect(visible(host, '.gauge')).toEqual([]);
    hud.update(view({ nation: 'france' }));
    expect(texts(host, '.gauge text')).toContain('km/h');
    expect(visible(host, '.gauge')).toHaveLength(5);
  });

  it('shows the blip switch only while it is held', () => {
    const { hud, host } = mount();
    for (const blip of [false, true, false]) {
      hud.update(view({ blip, showInstruments: false }));
      expect(texts(host, '.hud-readout .blip')).toEqual(blip ? ['BLIP'] : []);
    }
  });
});

describe('HUD guns and damage', () => {
  it('counts rounds and spare drums, and calls jams, drum changes and an empty gun', () => {
    const { hud, host } = mount();
    const read = (guns: HudGun[]) => {
      hud.update(view({ guns }));
      return visible(host, '.hud-gun').map((g) =>
        ['.lbl', '.n', '.state']
          .map((s) => g.querySelector(s)!.textContent)
          .join(' ')
          .trim(),
      );
    };
    expect(read([vickers(), lewis()])).toEqual(['Vickers 400', 'Lewis 97+3']);
    expect(read([vickers({ roundsLeft: 388, jammed: true, jamClearProgress: 0.4 }), lewis({ roundsLeft: 0, reloading: 0.5 })])).toEqual([
      'Vickers 388 JAMMED — U',
      'Lewis 0+3 NEW DRUM',
    ]);
    expect(visible(host, '.hud-gun .clear')).toHaveLength(2);
    expect(read([vickers({ roundsLeft: 0 }), lewis({ spares: 2 })])).toEqual(['Vickers 0 EMPTY', 'Lewis 97+2']);
    expect(visible(host, '.hud-gun .clear')).toEqual([]);
    expect(read([lewis()])).toEqual(['Lewis 97+3']);
    expect(read([vickers(UNLIMITED), lewis(UNLIMITED)])).toEqual(['Vickers ∞', 'Lewis ∞']);
    expect(read([])).toEqual([]);
  });

  it('fills the ammunition bar from the rounds left', () => {
    const { hud, host } = mount();
    const share = () => visible(host, '.hud-gun .fill').map((f) => f.getBoundingClientRect().height / f.parentElement!.clientHeight);
    hud.update(view({ guns: [vickers({ roundsLeft: 100 })] }));
    expect(share()[0]).toBeCloseTo(0.25, 1);
    hud.update(view({ guns: [vickers({ roundsLeft: 300 })] }));
    expect(share()[0]).toBeCloseTo(0.75, 1);
    hud.update(view({ guns: [vickers(UNLIMITED)] }));
    expect(share()[0]).toBeCloseTo(1, 1);
  });

  it('marks each hit part, names what is failing, and clears both again', () => {
    const { hud, host } = mount();
    const colours = () =>
      Object.fromEntries(visible(host, '.hud-damage [data-zone]').map((z) => [(z as SVGElement).dataset.zone, z.getAttribute('fill')]));
    const flags = () => texts(host, '.hud-damage .flags span');
    hud.update(view());
    const sound = colours();
    expect(flags()).toEqual([]);
    hud.update(view({ damage: damaged({ leftWing: 0.5, controls: 1, fuelLeak: true, pilotWounded: true }) }));
    const hit = colours();
    expect(
      Object.keys(sound)
        .filter((z) => hit[z] !== sound[z])
        .sort(),
    ).toEqual(['fuselage', 'leftWing']);
    expect(hit.leftWing).not.toBe(hit.fuselage);
    expect(flags()).toEqual(['FUEL LEAK', 'WOUNDED']);
    hud.update(view({ damage: damaged({ onFire: true, engineDead: true }) }));
    expect(flags()).toEqual(['FIRE', 'ENGINE OUT']);
    hud.update(view());
    expect([colours(), flags()]).toEqual([sound, []]);
  });

  it('warns of fire, then a stall, then a dead engine, one at a time', () => {
    const { hud, host } = mount();
    const alert = (o: Partial<HudView>) => {
      hud.update(view(o));
      return texts(host, '.hud-alert');
    };
    expect(alert({})).toEqual([]);
    expect(alert({ stalled: true, damage: damaged({ engineDead: true }) })).toEqual(['STALL']);
    expect(alert({ stalled: true, damage: damaged({ engineDead: true, onFire: true }) })).toEqual(['FIRE']);
    expect(alert({ damage: damaged({ engineDead: true }) })).toEqual(['ENGINE OUT']);
    expect(alert({ onGround: true, stalled: true, damage: damaged({ engineDead: true }) })).toEqual([]);
  });
});

describe('HUD markers', () => {
  it('boxes the target with its name, type, range and closing speed', () => {
    const { hud, host } = mount();
    const info = () => visible(host, '.hud-box .info > div').map((d) => d.textContent);
    hud.update(view({ target: albatros() }));
    expect(centre(host, '.hud-box')).toEqual([512, 216]);
    expect(info()).toEqual(['Ltn. Weber', 'Albatros D.V', '460 yd  ▼18']);
    // The arrow has the sign even when the speed rounds to nothing.
    hud.update(view({ target: albatros({ closure: 0.1 }) }));
    expect(info()[2]).toBe('460 yd  ▼0');
    hud.update(view({ target: albatros({ closure: -0.1 }) }));
    expect(info()[2]).toBe('460 yd  ▲0');
    hud.update(
      view({
        nation: 'germany',
        target: albatros({ name: 'Supply dump', type: 'Supply dump', kind: 'ground', closure: -5, range: 1500, damage: undefined }),
      }),
    );
    expect(info()).toEqual(['Supply dump', '1.5 km  ▲18']);
    expect(visible(host, '.hud-box .hp')).toEqual([]);
    hud.update(view());
    expect(info()).toEqual([]);
  });

  it('points at a target outside the view from the edge of the screen', () => {
    const { hud, host } = mount();
    hud.update(view({ target: albatros({ screen: off(Math.PI / 2) }) }));
    expect(visible(host, '.hud-box')).toEqual([]);
    const [x, y] = centre(host, '.hud-edge')!;
    expect(x).toBeGreaterThan(WIDTH * 0.85);
    expect(Math.abs(y - HEIGHT / 2)).toBeLessThan(10);
    hud.update(view({ target: albatros() }));
    expect(visible(host, '.hud-edge')).toEqual([]);
  });

  it('leaves target boxes and harmless threats out when labels are off', () => {
    const { hud, host } = mount({ realism: { ...DEFAULT_SETTINGS.realism, targetLabels: false } });
    hud.update(
      view({
        target: albatros(),
        threats: [
          { angle: 1, distance: 900, danger: false },
          { angle: 3, distance: 300, danger: true, onScreen: true },
        ],
      }),
    );
    expect(visible(host, '.hud-box')).toEqual([]);
    expect(host.querySelectorAll('.hud-threat')).toHaveLength(1);
  });

  it('draws one threat mark for each enemy out of view or dangerous', () => {
    const { hud, host } = mount();
    const marks = (...threats: HudView['threats']) => {
      hud.update(view({ threats }));
      return [...host.querySelectorAll('.hud-threat')].map((e) => e.classList.contains('danger'));
    };
    expect(
      marks(
        { angle: 1, distance: 900, danger: false },
        { angle: 2, distance: 700, danger: false, onScreen: true },
        { angle: 3, distance: 300, danger: true, onScreen: true },
      ),
    ).toEqual([false, true]);
    expect(marks({ angle: 3, distance: 300, danger: true })).toEqual([true]);
    expect(marks()).toEqual([]);
  });

  it('fades the sun glare out before the rim of its disc, so that no ring shows', () => {
    const { hud, host } = mount();
    hud.update(view({ sunGlare: { x: 0.5, y: 0.5, radius: 0.3, strength: 1 } }));
    const glare = host.querySelector<HTMLElement>('.hud-sunglare')!;
    expect(glare.getBoundingClientRect().width).toBeCloseTo(0.6 * HEIGHT, 0);
    const css = getComputedStyle(glare).backgroundImage;
    const stops = [...css.matchAll(/rgba?\(([^)]+)\) ([\d.]+)%/g)].map((m) => ({
      alpha: Number(m[1].split(',')[3] ?? 1),
      at: Number(m[2]),
    }));
    expect(stops.length).toBeGreaterThan(3);
    // The disc is clipped to the circle inside its box; a gradient without a size runs on to the box's corners.
    const rim = css.includes('closest-side') ? 100 : 100 / Math.SQRT2;
    const next = stops.findIndex((s) => s.at >= rim);
    const [a, b] = [stops[next - 1], stops[next]];
    expect(a.alpha + ((b.alpha - a.alpha) * (rim - a.at)) / (b.at - a.at)).toBeLessThan(0.01);
    expect(stops[0].alpha).toBe(1);
  });

  it('thins the waypoint out in combat and drops it under the target box', () => {
    const { hud, host } = mount();
    const waypoint = patrol();
    const opacity = () => (host.querySelector('.hud-wp')!.parentElement as HTMLElement).style.opacity;
    hud.update(view({ waypoint }));
    expect([centre(host, '.hud-wp'), texts(host, '.hud-wp-label'), texts(host, '.hud-wp-tape')]).toEqual([
      [256, 288],
      ['2/4 Patrol · 3.2 mi'],
      ['2 Patrol · 3.2 mi'],
    ]);
    const full = Number(opacity());
    hud.update(view({ waypoint, target: albatros() }));
    expect(texts(host, '.hud-wp-label')).toEqual([]);
    expect(visible(host, '.hud-wp')).toHaveLength(1);
    expect(Number(opacity())).toBeLessThan(full);
    hud.update(view({ waypoint, target: albatros({ screen: at(0.21, 0.41) }) }));
    expect(visible(host, '.hud-wp')).toEqual([]);
    hud.update(view({ waypoint }));
    expect([Number(opacity()), texts(host, '.hud-wp-label')]).toEqual([full, ['2/4 Patrol · 3.2 mi']]);
    hud.update(view());
    expect(visible(host, '.hud-wp, .hud-wp-tape')).toEqual([]);
  });

  it('merges the aim ring, nose cross and gun reticle where they meet', () => {
    const { hud, host } = mount();
    const marks = (aim: HudScreenPoint | null, nose: HudScreenPoint | null) => {
      hud.update(view({ mouseAim: aim && nose ? { aim, nose } : null }));
      return visible(host, '.hud-aim, .hud-nose, .hud-reticle').map((e) => e.className);
    };
    expect(marks(null, null)).toEqual(['hud-reticle']);
    expect(marks(at(0.7, 0.3), at(0.6, 0.6))).toEqual(['hud-reticle', 'hud-aim', 'hud-nose']);
    expect(marks(at(0.7, 0.3), at(0.5, 0.5))).toEqual(['hud-reticle', 'hud-aim']);
    expect(marks(at(0.5, 0.5), at(0.5, 0.5))).toEqual(['hud-aim aligned']);
  });

  it('keeps the markers in place on the page when the window changes size', async () => {
    const { hud, host } = mount();
    const v = view({ target: albatros({ screen: at(0.5, 0.5) }), threats: [{ angle: 0, distance: 800, danger: false }] });
    hud.update(v);
    const threatY = centre(host, '.hud-threat')![1];
    host.style.width = '800px';
    host.style.height = '400px';
    await layout();
    hud.update(v);
    expect(centre(host, '.hud-box')).toEqual([400, 200]);
    expect(centre(host, '.hud-reticle')).toEqual([400, 200]);
    expect(200 - centre(host, '.hud-threat')![1]).toBeLessThan(HEIGHT / 2 - threatY);
  });

  it('names the padlocked aircraft and says when it is lost', () => {
    const { hud, host } = mount();
    const label = (padlock: HudView['padlock']) => {
      hud.update(view({ view: 'padlock', showInstruments: false, padlock }));
      return texts(host, '.hud-padlock');
    };
    expect(label({ active: true, name: 'Ltn. Weber' })).toEqual(['PADLOCK · Ltn. Weber']);
    expect(label({ active: true, name: 'Ltn. Weber', lost: true })).toEqual(['PADLOCK LOST']);
    expect(label({ active: false, name: 'Ltn. Weber' })).toEqual([]);
  });
});

describe('HUD crew stations', () => {
  const sight: HudBombsight = {
    impact: at(0.5, 0.7),
    driftAngle: 0.1,
    wire: [],
    cue: 'run-in',
    timeToRelease: 12.3,
    crossM: -62,
    target: at(0.5, 0.2),
    releaseKey: 'R',
  };

  it('changes instruments with the seat and puts the pilot’s back afterwards', () => {
    const { hud, host } = mount();
    const seen = () => texts(host, '.hud-seat, .hud-bombs, .hud-cue, .hud-gun .lbl');
    const drawn = () => visible(host, '.hud-crew > *').map((e) => e.getAttribute('class'));
    const seat = (label: string, index: number) => ({ label, index, count: 2, aiFlying: index > 1 });
    const bombs = { left: 4, total: 4, next: '112 lb R.L.' };
    const pilot = view({ seat: seat('Pilot', 1), bombs, guns: [vickers(), lewis({ observer: true })] });
    hud.update(pilot);
    expect([seen(), drawn()]).toEqual([['PILOT 1/2', 'BOMBS 4/4 · 112 lb R.L.', 'Vickers', 'Lewis'], []]);

    const gunnerSight = {
      ring: at(0.5, 0.5),
      limited: false,
      arcEdges: [
        [
          { x: 0, y: 0.6 },
          { x: 1, y: 0.6 },
        ],
      ],
    };
    hud.update(view({ view: 'gunner', showInstruments: false, seat: seat('Observer', 2), guns: [lewis()], gunnerSight, gunReticle: null }));
    expect([seen(), drawn()]).toEqual([
      ['OBSERVER 2/2 · PILOT FLYING', 'Lewis'],
      ['arc', 'ring'],
    ]);
    expect(centre(host, '.hud-crew .ring .outer')).toEqual([640, 360]);

    hud.update(
      view({
        view: 'bombsight',
        showInstruments: false,
        seat: seat('Observer', 2),
        bombs: { ...bombs, left: 3 },
        guns: [],
        bombsight: sight,
        gunReticle: null,
      }),
    );
    expect([seen(), drawn()]).toEqual([
      ['OBSERVER 2/2 · PILOT FLYING', 'BOMBS 3/4 · 112 lb R.L.', 'RUN-IN · 12 s · STEER LEFT 200 ft'],
      ['wire', 'impact', 'target'],
    ]);

    hud.update(pilot);
    expect([seen(), drawn()]).toEqual([['PILOT 1/2', 'BOMBS 4/4 · 112 lb R.L.', 'Vickers', 'Lewis'], []]);
  });

  it('dims a gun only while another seat works it, when the pilot has no gun of his own', () => {
    const { hud, host } = mount();
    const dimmed = (observer: boolean) => {
      hud.update(view({ guns: [lewis({ observer })] }));
      return getComputedStyle(host.querySelector('.hud-gun')!).opacity;
    };
    expect([dimmed(true), dimmed(false), dimmed(true)]).toEqual(['0.6', '1', '0.6']);
  });

  it('calls the release and lights the impact mark', () => {
    const { hud, host } = mount();
    const cue = (change: Partial<HudBombsight>) => {
      hud.update(view({ view: 'bombsight', bombsight: { ...sight, ...change } }));
      return [...texts(host, '.hud-cue'), visible(host, '.hud-crew .impact.on').length];
    };
    expect(cue({ cue: 'release' })).toEqual(['RELEASE — R', 1]);
    expect(cue({ cue: 'past', target: null, impact: null })).toEqual(['OVERSHOT — COME ROUND AGAIN', 0]);
    expect(visible(host, '.hud-crew > *').map((e) => e.getAttribute('class'))).toEqual(['wire']);
  });
});

describe('HUD messages and cards', () => {
  it('lists messages with their speaker and keeps the last six', () => {
    const { hud, host } = mount();
    hud.showMessage('Enemy scouts, two o’clock high!', { from: 'Weber', kind: 'radio' });
    expect(texts(host, '.hud-msg.radio')).toEqual(['Weber:Enemy scouts, two o’clock high!']);
    for (let i = 1; i <= 6; i++) hud.showMessage(`Message ${i}`);
    expect(texts(host, '.hud-msg')).toEqual([1, 2, 3, 4, 5, 6].map((i) => `Message ${i}`));
  });

  it('lists the flight with the state of each wingman, and the current hint', () => {
    const { hud, host } = mount();
    const wingmen = () => visible(host, '.hud-wingmen .w').map((e) => `${e.textContent}: ${[...e.classList].filter((c) => c !== 'w')}`);
    hud.update(
      view({
        wingmen: [
          { name: 'Pemberton', status: 'ok' },
          { name: 'Hughes', status: 'engaged' },
        ],
        hint: 'Mouse to steer',
      }),
    );
    expect([wingmen(), texts(host, '.hud-hint')]).toEqual([['Pemberton: ok', 'Hughes: engaged'], ['Mouse to steer']]);
    hud.update(view({ wingmen: [{ name: 'Hughes', status: 'down' }] }));
    expect([wingmen(), texts(host, '.hud-hint')]).toEqual([['Hughes: down'], []]);
  });

  it('keeps tutorial hints off when the pilot turned them off', () => {
    const { hud, host } = mount({ showTutorialHints: false });
    hud.update(view({ hint: 'Mouse to steer' }));
    expect(texts(host, '.hud-hint')).toEqual([]);
  });

  it('opens and closes the pause card, the orders and the map over a running HUD', () => {
    const { hud, host } = mount();
    const calls: string[] = [];
    const cards = () => visible(host, '.hud-card, .hud-orders, .hud-map').map((e) => e.className.split(' ')[0]);
    const press = (label: string) =>
      visible(host, 'button')
        .find((b): b is HTMLButtonElement => b.textContent === label)!
        .click();
    hud.update(view());
    hud.showPauseMenu({ onResume: () => calls.push('resume'), onEndFlight: () => calls.push('end'), onQuit: () => calls.push('quit') });
    hud.update(view());
    expect([hud.menuOpen, hud.menuKind, cards()]).toEqual([true, 'pause', ['hud-card']]);
    press('Abandon mission');
    expect([hud.menuKind, calls]).toEqual(['abandon', []]);
    press('Keep flying');
    expect([hud.menuOpen, hud.menuKind, cards(), calls]).toEqual([false, null, [], ['resume']]);
    hud.showWingmanMenu(true);
    hud.showMap({ date: '1917-04-14', units: 'imperial' });
    hud.update(view());
    expect(cards()).toEqual(['hud-orders', 'hud-map']);
    expect(texts(host, '.hud-map .close-hint')).toEqual(['M — close map']);
    hud.showWingmanMenu(false);
    hud.showMap(null);
    expect(cards()).toEqual([]);
  });

  it('hides as a whole and comes back up to date', () => {
    const { hud, host } = mount();
    hud.update(view());
    hud.setVisible(false);
    hud.update(view({ heading: Math.PI }));
    expect(visible(host, '.hud-heading')).toEqual([]);
    hud.setVisible(true);
    expect(texts(host, '.hud-heading')).toEqual(['180°']);
  });
});

/**
 * Whatever a HUD showed before, a view must give the page a new HUD gives for it: nothing
 * left over from an earlier frame, and nothing skipped because it "had not changed".
 */
describe('HUD history', () => {
  /** The visible page as an outline: classes, attributes and text, without the gauges' random gradient ids. */
  function outline(el: Element, depth = 0): string {
    if (getComputedStyle(el).display === 'none') return '';
    const attrs = [...el.attributes]
      .filter((a) => a.name !== 'class')
      .map((a) => `${a.name}=${a.value.replace(/gz\w*(?=[bfg]\b)/g, 'gz')}`);
    const own = [...el.childNodes]
      .filter((n) => n instanceof Text)
      .map((n) => n.textContent)
      .join('');
    return `${' '.repeat(depth)}${el.tagName} .${[...el.classList].sort().join('.')} ${attrs.sort().join(' ')} "${own}"\n${[...el.children].map((c) => outline(c, depth + 1)).join('')}`;
  }

  it.each(Object.keys(STATES))('shows "%s" the same after any other view', (name) => {
    const fresh = mount();
    fresh.hud.update(STATES[name]);
    const expected = outline(fresh.host);
    const used = mount();
    for (const before of Object.keys(STATES)) {
      used.hud.update(STATES[before]);
      used.hud.update(STATES[name]);
      expect(outline(used.host), `after "${before}"`).toBe(expected);
    }
  });
});

describe('HUD writes', () => {
  /** The classes of the elements `run` writes to. */
  function changed(host: HTMLElement, run: () => void): (string | null)[] {
    const observer = new MutationObserver(() => {});
    observer.observe(host, { subtree: true, childList: true, attributes: true, characterData: true });
    run();
    const targets = observer.takeRecords().map((r) => (r.target as Element).getAttribute('class'));
    observer.disconnect();
    return [...new Set(targets)];
  }

  it.each(Object.keys(STATES))('leaves the page alone while "%s" lasts', (name) => {
    const { hud, host } = mount();
    hud.update(STATES[name]);
    hud.setGEffect(0.2);
    expect(
      changed(host, () => {
        hud.update(structuredClone(STATES[name]));
        hud.setGEffect(0.2);
      }),
    ).toEqual([]);
  });

  it('touches only the figures that changed', () => {
    const { hud, host } = mount();
    const v = view({ view: 'cockpit', showInstruments: false, target: albatros(), waypoint: patrol() });
    const next = (o: Partial<HudView>) => changed(host, () => hud.update({ ...v, ...o }));
    hud.update(v);
    expect(next({ missionTime: 62.5 })).toEqual(['clock']);
    expect(next({ missionTime: 62.9 })).toEqual([]);
    hud.update(v);
    expect(next({ guns: [vickers({ roundsLeft: 399 })] })).toEqual(['n']);
    hud.update(v);
    // Closer by more than the range is rounded to, on the same spot of the screen: one line of the box.
    expect(next({ target: albatros({ range: 350 }) })).toHaveLength(1);
  });
});
