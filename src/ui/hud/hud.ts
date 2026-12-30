/**
 * In-flight HUD. Created by the flight session inside its container:
 *
 *   const hud = createHud(container, settings);
 *   every frame: hud.update(view)
 *
 * The HUD never reads game state itself; see ./types.ts for the contract.
 */
import './hud.css';
import type { GameSettings, Nation } from '../../core/types';
import { h, setChildren, svg, type Child } from '../dom';
import { altitudeValue, formatClock, formatDistance, headingDegrees, resolveUnits, speedLabel, speedValue, altitudeLabel, type UnitPrefs } from '../format';
import { codeLabel } from '../bindings';
import { drawMap, type MapView } from '../map/mapRenderer';
import { compass, dial, type Gauge } from './gauges';
import { declutter, visibleThreats } from './declutter';
import { isFlightPad, isFlightStick } from '../../game/flightStick';
import { stickButtonFor, stickButtons } from '../../game/stickButtons';
import { onPadChange } from '../gamepad';
import { createCrewOverlay } from './crewOverlay';
import { createNav } from '../nav';
import { ACTION_GROUPS } from '../flightActions';
import { live, liveAttr, liveBar, liveClass, liveList, liveStyle, liveText } from '../live';
import type { EndFlightPromptOptions, Hud, HudControllerOptions, HudDamage, HudGun, HudMessageOptions, HudScreenPoint, HudThreat, HudView, HudWingman, PauseCallbacks } from './types';

const K_TAPE = 0.3; // em per degree on the heading tape

const DAMAGE_SVG = `<svg viewBox="0 0 100 90" aria-hidden="true">
  <g stroke="rgba(0,0,0,.6)" stroke-width="1">
    <path data-zone="leftWing" d="M4,22 H46 V36 H4 Q1,29 4,22 Z"/>
    <path data-zone="rightWing" d="M54,22 H96 Q99,29 96,36 H54 Z"/>
    <path data-zone="engine" d="M44,4 H56 V16 H44 Z"/>
    <path data-zone="fuelTank" d="M45,17 H55 V23 H45 Z"/>
    <path data-zone="fuselage" d="M44,24 H56 L53,70 H47 Z"/>
    <path data-zone="tail" d="M32,70 H68 V80 H32 Z M47,62 H53 V86 H47 Z"/>
  </g>
</svg>`;

/** The parts of the drawing. */
type DamageZone = 'leftWing' | 'rightWing' | 'engine' | 'fuelTank' | 'fuselage' | 'tail';

function damageColour(v: number): string {
  if (v < 0.08) return 'rgba(243,234,211,.55)';
  if (v < 0.35) return '#ffd27a';
  if (v < 0.7) return '#ff8a4a';
  if (v < 0.99) return '#ff4a3a';
  return '#5a0a05';
}

export function createHud(container: HTMLElement, settings: GameSettings): Hud {
  let units: UnitPrefs = resolveUnits(settings.units, 'britain');

  const root = h('div', { class: 'rb-hud' });
  container.append(root);
  let W = root.clientWidth || container.clientWidth || window.innerWidth;
  let H = root.clientHeight || container.clientHeight || window.innerHeight;
  const ro = new ResizeObserver(() => {
    W = root.clientWidth;
    H = root.clientHeight;
  });
  ro.observe(root);
  const setInCockpit = liveClass(root, 'in-cockpit');
  const setCrewView = liveClass(root, 'crew-view');
  const setWithCluster = liveClass(root, 'with-cluster');

  // ------------------------------------------------------ heading tape
  const tape = h('div', { class: 'hud-tape' });
  const strip = h('div', { class: 'strip' });
  for (let d = -360; d <= 720; d += 5) {
    const x = (d + 360) * K_TAPE;
    const major = d % 15 === 0;
    strip.append(h('div', { class: `tick ${major ? 'major' : ''}`, style: `left:${x}em` }));
    if (d % 30 === 0) {
      const n = ((d % 360) + 360) % 360;
      const card = n === 0 ? 'N' : n === 90 ? 'E' : n === 180 ? 'S' : n === 270 ? 'W' : null;
      strip.append(h('div', { class: `lbl ${card ? 'card' : ''}`, style: `left:${x}em` }, h('span', null, card ?? String(n / 10).padStart(2, '0'))));
    }
  }
  tape.append(strip);
  const headingBox = h('div', { class: 'hud-heading' }, '000°');
  const setHeading = live((degrees: number) => {
    strip.style.transform = `translateX(${(13 - (degrees + 360) * K_TAPE).toFixed(2)}em)`;
    headingBox.textContent = `${String(degrees).padStart(3, '0')}°`;
  });
  // Waypoint caret on the heading tape (an unmasked overlay with the tape's geometry).
  const wpTapeDist = h('div', { class: 'd' });
  const wpTape = h('div', { class: 'hud-wp-tape hidden' }, wpTapeDist);
  const tapeOverlay = h('div', { class: 'hud-tape-overlay' }, wpTape);
  const hideCaret = liveClass(wpTape, 'hidden');
  const moveCaret = liveStyle(wpTape, 'transform');
  const pinCaretLeft = liveClass(wpTape, 'pin-left');
  const pinCaretRight = liveClass(wpTape, 'pin-right');

  /** Waypoint caret on the tape; pinned to the tape's end when outside its ±40° span. */
  function placeTapeCaret(bearing: number | undefined, hdg: number): void {
    hideCaret(bearing === undefined);
    if (bearing === undefined) return;
    let rel = ((bearing * 180) / Math.PI - hdg) % 360;
    if (rel > 180) rel -= 360;
    if (rel < -180) rel += 360;
    const pinned = Math.abs(rel) > 40;
    const shown = Math.max(-40, Math.min(40, rel));
    moveCaret(`translateX(${(13 + shown * K_TAPE).toFixed(2)}em)`);
    pinCaretLeft(pinned && rel < 0);
    pinCaretRight(pinned && rel > 0);
  }

  // ------------------------------------------------------ readout strip
  const ro_spd = h('span', { class: 'v' });
  const ro_alt = h('span', { class: 'v' });
  const ro_rpm = h('span', { class: 'v' });
  const ro_g = h('span', { class: 'v' });
  const throttleFill = h('div');
  const blipTag = h('span', { class: 'k blip hidden' }, 'BLIP');
  const r = (k: string, v: HTMLElement) => h('div', { class: 'r' }, h('span', { class: 'k' }, k), v);
  const spdKey = h('span', { class: 'k' }, 'SPEED');
  const altKey = h('span', { class: 'k' }, 'ALT');
  const readout = h(
    'div',
    { class: 'hud-readout' },
    h('div', { class: 'r' }, spdKey, ro_spd),
    h('div', { class: 'r' }, altKey, ro_alt),
    h('div', { class: 'r' }, h('span', { class: 'k' }, 'THR'), h('div', { class: 'hud-throttle' }, throttleFill), blipTag),
    r('RPM', ro_rpm),
    r('G', ro_g),
  );
  const setSpeed = liveText(ro_spd);
  const setAltitude = live((height: number) => {
    ro_alt.textContent = height.toLocaleString('en-GB');
  });
  const setRpm = liveText(ro_rpm);
  const setG = liveText(ro_g);
  const setThrottle = liveBar(throttleFill, 'height');
  const hideBlip = liveClass(blipTag, 'hidden');

  // ------------------------------------------------------ gauges (lazy)
  const cluster = h('div', { class: 'hud-cluster hidden' });
  const hideCluster = liveClass(cluster, 'hidden');
  let gAsi: Gauge | null = null;
  let gAlt: Gauge | null = null;
  let gRpm: Gauge | null = null;
  let gCmp: Gauge | null = null;
  let gFuel: Gauge | null = null;
  let rpmMax = 0;
  function buildCluster(maxRpm: number): void {
    const metric = units.system === 'metric';
    gAsi = metric
      ? dial({ label: 'Speed', unit: 'km/h', max: 250, numerals: [50, 100, 150, 200, 250], minorStep: 10 })
      : dial({ label: 'Air speed', unit: 'm.p.h.', max: 160, numerals: [40, 80, 120, 160], minorStep: 10 });
    gAlt = metric
      ? dial({ label: 'Höhe', unit: 'km', max: 7000, numerals: [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000], fmt: (v) => String(v / 1000), minorStep: 250 })
      : dial({ label: 'Altitude', unit: '× 1000 ft', max: 20000, numerals: [0, 5000, 10000, 15000, 20000], fmt: (v) => String(v / 1000), minorStep: 1000 });
    rpmMax = Math.ceil((maxRpm * 1.2) / 200) * 200;
    const step = rpmMax > 1000 ? 400 : 200;
    const nums: number[] = [];
    for (let v = 0; v <= rpmMax; v += step) nums.push(v);
    gRpm = dial({ label: 'R.P.M.', unit: '× 100', max: rpmMax, numerals: nums, fmt: (v) => String(v / 100), minorStep: 100, redline: maxRpm * 1.05 });
    gCmp = compass();
    gFuel = dial({ label: 'Fuel', max: 1, numerals: [0, 0.5, 1], fmt: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : '½'), minorStep: 0.125, sweep: 180, small: true });
    setChildren(cluster, h('div', { class: 'panel' }, gAsi.el, gAlt.el, gRpm.el), h('div', { class: 'panel' }, gCmp.el, gFuel.el));
  }
  const setUnits = live((pref: GameSettings['units'], nation: Nation, maxRpm: number) => {
    units = resolveUnits(pref, nation);
    spdKey.textContent = `SPEED ${speedLabel(units.speed).toUpperCase()}`;
    altKey.textContent = `ALT ${altitudeLabel(units.system).toUpperCase()}`;
    buildCluster(maxRpm);
  });

  // ------------------------------------------------------ guns
  const gunsWrap = h('div', { class: 'hud-guns' });
  function gunPanel(gun: HudGun) {
    const fill = h('div', { class: 'fill' });
    const heat = h('div', { class: 'heat' });
    const n = h('div', { class: 'n' });
    const state = h('div', { class: 'state' });
    const clearFill = h('div');
    const clear = h('div', { class: 'clear hidden' }, clearFill);
    const el = h('div', { class: `hud-gun ${gun.observer ? 'observer' : ''}` }, state, clear, h('div', { class: 'bar' }, fill, heat), n, h('div', { class: 'lbl' }, gun.label));
    const setFill = liveBar(fill, 'height');
    const setHeat = liveBar(heat, 'height');
    const setRounds = live((left: number, spares: number) => {
      n.textContent = spares > 0 ? `${left}+${spares}` : String(left);
    });
    const setJammed = liveClass(el, 'jammed');
    const setReloading = liveClass(el, 'reloading');
    const setEmpty = liveClass(el, 'empty');
    const setState = liveText(state);
    const hideClear = liveClass(clear, 'hidden');
    const setClear = liveBar(clearFill, 'width');
    return {
      el,
      label: gun.label,
      update(g: HudGun): void {
        setFill(Math.round((g.roundsLeft / Math.max(1, g.capacity)) * 100));
        setHeat(Math.round((g.heat ?? 0) * 100));
        setRounds(g.roundsLeft, g.spares);
        const empty = g.roundsLeft <= 0 && g.spares <= 0;
        setJammed(g.jammed);
        setReloading(g.reloading > 0);
        setEmpty(empty);
        setState(g.jammed ? `JAMMED — ${codeLabel(settings.controls.keyBindings.clearJam?.[0] ?? 'KeyU')}` : g.reloading > 0 ? 'NEW DRUM' : empty ? 'EMPTY' : '');
        hideClear(!g.jammed && g.reloading <= 0);
        setClear(Math.round((g.jammed ? g.jamClearProgress : g.reloading) * 100));
      },
    };
  }
  let gunPanels: ReturnType<typeof gunPanel>[] = [];
  function renderGuns(guns: HudGun[]): void {
    if (guns.length !== gunPanels.length || guns.some((g, i) => g.label !== gunPanels[i].label)) {
      gunPanels = guns.map(gunPanel);
      setChildren(gunsWrap, ...gunPanels.map((p) => p.el));
    }
    guns.forEach((g, i) => gunPanels[i].update(g));
  }

  // ------------------------------------------------------ damage
  const damageSvg = svg(DAMAGE_SVG);
  const damageFlags = h('div', { class: 'flags' });
  const damageWrap = h('div', { class: 'hud-damage' }, damageSvg, damageFlags);
  const zones = [...damageSvg.querySelectorAll<SVGElement>('[data-zone]')].map((z) => ({ id: z.dataset.zone as DamageZone, fill: liveAttr(z, 'fill') }));
  const setFlags = live((fire: boolean, engineOut: boolean, leak: boolean, wounded: boolean) => {
    const flags = [fire && 'FIRE', engineOut && 'ENGINE OUT', leak && 'FUEL LEAK', wounded && 'WOUNDED'];
    setChildren(damageFlags, ...flags.map((f) => f && h('span', null, f)));
  });
  function renderDamage(d: HudDamage): void {
    for (const { id, fill } of zones) fill(damageColour(id === 'fuselage' ? Math.max(d.fuselage, d.controls * 0.8) : d[id]));
    setFlags(d.onFire, d.engineDead, d.fuelLeak, d.pilotWounded);
  }

  // ------------------------------------------------------ messages & status
  const messages = h('div', { class: 'hud-messages', 'aria-live': 'polite' });
  const clock = h('div', { class: 'clock' });
  const tc = h('div', { class: 'tc hidden' });
  const wingmenEl = h('div', { class: 'hud-wingmen' });
  const status = h('div', { class: 'hud-status' }, tc, clock, wingmenEl);
  const setClock = live((seconds: number) => {
    clock.textContent = formatClock(seconds);
  });
  const setCompression = live((times: number) => {
    tc.classList.toggle('hidden', times <= 1);
    tc.textContent = `×${times}`;
  });
  const setWingmen = liveList<HudWingman>(wingmenEl, () => {
    const el = h('div');
    const set = live((name: string, status: HudWingman['status']) => {
      el.className = `w ${status}`;
      el.textContent = name;
    });
    return { el, update: (w) => set(w.name, w.status) };
  });

  // ------------------------------------------------------ markers
  /** A mark somewhere on the screen; `move` takes its CSS transform, or null to hide it. */
  function marker(...mark: Child[]) {
    const el = h('div', { class: 'hud-marker hidden' }, ...mark);
    const hide = liveClass(el, 'hidden');
    const setTransform = liveStyle(el, 'transform');
    const move = (transform: string | null) => {
      hide(transform === null);
      if (transform !== null) setTransform(transform);
    };
    return { el, move };
  }
  type Marker = ReturnType<typeof marker>;

  /** Put a marker on a point in view, or else its `edge` arrow at the edge of the screen; neither without a point. */
  function place(m: Marker, p: HudScreenPoint | null | undefined, edge?: Marker): void {
    m.move(p?.onScreen ? `translate(${(p.x * W).toFixed(1)}px, ${(p.y * H).toFixed(1)}px)` : null);
    if (!edge) return;
    const a = p && !p.onScreen ? p.edgeAngle : undefined;
    if (a === undefined) return edge.move(null);
    const x = W / 2 + Math.sin(a) * W * 0.44;
    const y = H / 2 - Math.cos(a) * H * 0.42;
    edge.move(`translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${a.toFixed(3)}rad)`);
  }

  const boxInfo = h('div', { class: 'info' });
  const boxHpFill = h('div');
  const boxHp = h('div', { class: 'hp' }, boxHpFill);
  const box = h('div', { class: 'hud-box' }, boxInfo, boxHp);
  const targetArrow = h('div', { class: 'hud-edge' });
  const targetMarker = marker(box);
  const targetEdge = marker(targetArrow);
  const setFriendly = live((friendly: boolean) => {
    box.classList.toggle('friendly', friendly);
    targetArrow.classList.toggle('friendly', friendly);
  });
  const setInfoLeft = liveClass(box, 'info-left');
  const setPadlocked = liveClass(box, 'padlocked');
  const boxRange = h('div');
  const setTargetName = live((name: string, type: string, ace: boolean) => {
    setChildren(boxInfo, h('div', { class: `nm ${ace ? 'ace' : ''}` }, name), name !== type ? h('div', null, type) : null, boxRange);
  });
  const setTargetRange = live((range: string, closure: number, closing: boolean) => {
    boxRange.textContent = `${range}  ${closing ? '▼' : '▲'}${Math.abs(closure)}`;
  });
  const hideHp = liveClass(boxHp, 'hidden');
  const setHp = liveBar(boxHpFill, 'width');
  const leadMarker = marker(h('div', { class: 'hud-lead' }));

  const wpLabel = h('div', { class: 'hud-wp-label' });
  const wpMarker = marker(h('div', { class: 'hud-wp' }), wpLabel);
  const wpEdge = marker(h('div', { class: 'hud-edge wp' }));
  const setWaypoint = live((index: number, total: number, label: string, distance: string) => {
    wpLabel.textContent = `${index + 1}/${total} ${label} · ${distance}`;
    wpTapeDist.textContent = `${index + 1} ${label} · ${distance}`;
  });
  const hideWpLabel = liveClass(wpLabel, 'hidden');
  const setWpOpacity = live((opacity: number) => {
    wpMarker.el.style.opacity = String(opacity);
    wpEdge.el.style.opacity = opacity > 0 ? String(opacity) : '0.35';
  });

  const reticle = marker(h('div', { class: 'hud-reticle' }));
  const aimRing = h('div', { class: 'hud-aim' });
  const aimMarker = marker(aimRing);
  const setAligned = liveClass(aimRing, 'aligned');
  const noseMarker = marker(h('div', { class: 'hud-nose' }));

  const threats = h('div', { class: 'hud-threats' });
  const setThreats = liveList<HudThreat>(threats, () => {
    const el = h('div', { class: 'hud-threat' });
    const setDanger = liveClass(el, 'danger');
    const turn = liveStyle(el, 'transform');
    return {
      el,
      update(t) {
        setDanger(t.danger);
        turn(`rotate(${t.angle.toFixed(3)}rad) translateY(${-(Math.min(W, H) * 0.2).toFixed(0)}px)`);
      },
    };
  });

  const padlockEl = h('div', { class: 'hud-padlock hidden' });
  const setPadlock = live((active: boolean, lost: boolean, name: string) => {
    padlockEl.classList.toggle('hidden', !active);
    padlockEl.classList.toggle('lost', lost);
    padlockEl.textContent = lost ? 'PADLOCK LOST' : `PADLOCK · ${name}`;
  });
  const alert = h('div', { class: 'hud-alert hidden' });
  const setAlert = live((text: string) => {
    alert.classList.toggle('hidden', !text);
    alert.classList.toggle('blink', !!text);
    alert.textContent = text;
  });
  const hint = h('div', { class: 'hud-hint hidden' });
  const setHint = live((text: string) => {
    hint.classList.toggle('hidden', !text);
    hint.textContent = text;
  });
  const gFx = h('div', { class: 'hud-g' });
  const setRedOut = liveClass(gFx, 'red');
  const setGOpacity = liveStyle(gFx, 'opacity');
  // Sun glare: washes out an aircraft close to the sun, as it did for real pilots.
  const sunGlare = h('div', { class: 'hud-sunglare hidden' });
  const hideGlare = liveClass(sunGlare, 'hidden');
  const setGlareSize = live((px: string) => {
    sunGlare.style.width = sunGlare.style.height = px;
  });
  const moveGlare = liveStyle(sunGlare, 'transform');
  const setGlareOpacity = liveStyle(sunGlare, 'opacity');
  const flash = h('div', { class: 'hud-flash' });

  // Crew stations: seat plate, gunner's ring sight, bombsight, bomb count.
  const crew = createCrewOverlay();

  root.append(sunGlare, gFx, flash, ...crew.elements, reticle.el, aimMarker.el, noseMarker.el, leadMarker.el, wpMarker.el, wpEdge.el, targetMarker.el, targetEdge.el, threats, tape, tapeOverlay, headingBox, padlockEl, alert, messages, status, damageWrap, gunsWrap, cluster, readout, hint);

  // ------------------------------------------------------ menus
  let backdrop: HTMLElement | null = null;
  let orders: HTMLElement | null = null;
  let map: ReturnType<typeof mapSheet> | null = null;

  let controllerOptions: HudControllerOptions | null = null;
  let activeCard: HTMLElement | null = null;
  let menuKind: Hud['menuKind'] = null;
  let cardBack: (() => void) | null = null;
  const nav = createNav({
    scope: () => controllerOptions?.foregroundOverlay() ?? activeCard ?? (controllerOptions?.mapCapturesInput() ? map?.host : null) ?? null,
    onBack: () => { handleMenuBack(); },
    onTab: () => {},
    gamepadEnabled: () => settings.controls.gamepadEnabled && controllerOptions !== null,
    gamepadAllowed: (pad) => controllerOptions?.gamepadAllowed(pad) ?? false,
    keyboardBack: false,
  });

  function handleMenuBack(): boolean {
    if (controllerOptions?.foregroundOverlay()) return true;
    if (cardBack) {
      cardBack();
      return true;
    }
    if (map && controllerOptions) {
      controllerOptions.onAction('map');
      return true;
    }
    return false;
  }

  // Navigation owns arrows and native activation. Keep flight bindings out of cards;
  // a foreground error card always receives input instead of this underlying owner.
  function onCardKey(e: KeyboardEvent): void {
    if (!activeCard || controllerOptions?.foregroundOverlay()) return;
    if (e.key === 'Escape') {
      handleMenuBack();
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Enter', ' ', 'Tab', '[', ']', 'PageUp', 'PageDown'].includes(e.key)) {
      e.stopImmediatePropagation();
    }
  }
  window.addEventListener('keydown', onCardKey, true);

  function openCard(card: HTMLElement, kind: NonNullable<Hud['menuKind']>, onBack: () => void, preferred?: HTMLElement): void {
    closeCard();
    activeCard = card;
    menuKind = kind;
    cardBack = onBack;
    backdrop = h('div', { class: 'hud-menu-backdrop' }, card);
    root.append(backdrop);
    nav.focusFirst(preferred);
  }
  function closeCard(): void {
    backdrop?.remove();
    backdrop = null;
    activeCard = null;
    menuKind = null;
    cardBack = null;
  }

  function mapSheet() {
    const canvas = document.createElement('canvas');
    const hint = h('div', { class: 'close-hint' });
    const close = h('button', { class: 'map-close', onClick: () => handleMenuBack() }, 'Close map');
    return {
      host: h('div', { class: 'hud-map' }, canvas, close, hint),
      canvas,
      close,
      setHint: liveText(hint),
      setTabIndex: live((index: number) => {
        close.tabIndex = index;
      }),
    };
  }

  function updateMapHint(): void {
    if (!map) return;
    let controller = '';
    if (settings.controls.gamepadEnabled && controllerOptions) {
      try {
        const pads = navigator.getGamepads?.() ?? [];
        for (const pad of pads) {
          if (pad?.connected && isFlightPad(pad) && controllerOptions.gamepadAllowed(pad)) {
            const button = stickButtonFor(stickButtons(settings.controls), 'map');
            controller = !isFlightStick(pad) ? ' / View / B' : button ? ` / stick ${button}` : '';
            break;
          }
        }
      } catch { /* Keyboard close remains available without the Gamepad API. */ }
    }
    // A map the pilot flies under keeps Close map out of pad and keyboard focus (mouse only).
    map.setTabIndex(controllerOptions?.mapCapturesInput() ? 0 : -1);
    const key = codeLabel(settings.controls.keyBindings.map?.[0] ?? 'KeyM');
    map.setHint(`${key}${controller} — close map`);
  }

  function showActions(cb: PauseCallbacks): void {
    const options = controllerOptions;
    if (!options || options.foregroundOverlay()) return;
    const back = h('button', { onClick: () => hud.showPauseMenu(cb) }, 'Back to pause');
    const groups = ACTION_GROUPS.map((group) => h('section', { class: 'hud-action-group' },
      h('h3', null, group.label),
      h('div', { class: 'menu' }, ...group.actions.map(([action, label]) =>
        h('button', {
          dataset: { flightAction: action },
          onClick: () => {
            const owner = controllerOptions;
            if (!owner || owner.foregroundOverlay()) return;
            closeCard();
            owner.onAction(action);
          },
        }, label)))));
    const card = h('div', { class: 'hud-card hud-actions', role: 'dialog', 'aria-label': 'Flight actions' },
      h('h2', null, 'Flight actions'),
      h('p', null, 'Flight paused. Choose a command to return to flight.'),
      ...groups, h('div', { class: 'row' }, back));
    openCard(card, 'actions', () => hud.showPauseMenu(cb));
  }

  // ------------------------------------------------------ messages
  function showMessage(text: string, o: HudMessageOptions = {}): void {
    const el = h('div', { class: `hud-msg ${o.kind ?? 'info'}` }, o.from ? h('span', { class: 'from' }, `${o.from}:`) : null, text);
    messages.append(el);
    while (messages.children.length > 6) messages.firstElementChild?.remove();
    const dur = (o.duration ?? 6) * 1000;
    setTimeout(() => el.classList.add('fade'), dur);
    setTimeout(() => el.remove(), dur + 700);
  }

  let flashTimer = 0;
  const unsubPad = onPadChange((name, connected) => {
    if (!settings.controls.gamepadEnabled) return;
    showMessage(connected ? `${name} connected.` : `${name} disconnected — back to keyboard and mouse.`, { kind: connected ? 'info' : 'warning', duration: 4 });
  });

  const hud: Hud = {
    element: root,
    get menuOpen() {
      return !!backdrop;
    },
    get menuKind() {
      return menuKind;
    },
    setControllerOptions(options) {
      controllerOptions = options;
      if (map) map.close.hidden = !options;
      nav.setActive(false);
      nav.setActive(true);
      updateMapHint();
    },
    handleMenuBack,

    update(v: HudView) {
      setUnits(settings.units, v.nation, v.maxRpm);
      updateMapHint();
      const sg = v.sunGlare;
      hideGlare(!sg);
      if (sg) {
        const d = 2 * sg.radius * H;
        setGlareSize(`${d.toFixed(0)}px`);
        moveGlare(`translate(${(sg.x * W - d / 2).toFixed(1)}px, ${(sg.y * H - d / 2).toFixed(1)}px)`);
        setGlareOpacity((0.92 * sg.strength).toFixed(3));
      }
      setInCockpit(v.view === 'cockpit' || v.view === 'padlock');
      setCrewView(v.view === 'gunner' || v.view === 'bombsight');
      crew.update(v, W, H, units.system);
      const hdg = headingDegrees(v.heading);
      setHeading(hdg);

      const step = units.system === 'metric' ? 10 : 50;
      setSpeed(Math.round(speedValue(v.airspeed, units.speed)));
      setAltitude(Math.round(altitudeValue(v.altitude, units.system) / step) * step);
      setRpm(Math.round(v.rpm / 10) * 10);
      setG(v.gLoad.toFixed(1));
      setThrottle(Math.round(v.throttle * 100));
      hideBlip(!v.blip);

      hideCluster(!v.showInstruments);
      setWithCluster(v.showInstruments);
      if (v.showInstruments) {
        gAsi?.set(speedValue(v.airspeed, units.speed));
        gAlt?.set(altitudeValue(v.altitude, units.system));
        gRpm?.set(v.rpm);
        gCmp?.set(hdg);
        gFuel?.set(v.fuelCapacityL > 0 ? v.fuelL / v.fuelCapacityL : 0);
      }

      renderGuns(v.guns);
      renderDamage(v.damage);

      // Status
      setClock(Math.floor(v.missionTime));
      setCompression(v.timeCompression);
      setWingmen(v.wingmen);

      const labels = settings.realism.targetLabels;
      const t = v.target;
      const combat = (!!t && !t.friendly && t.kind === 'aircraft') || v.threats.some((x) => x.danger);
      const dc = declutter({
        w: W,
        h: H,
        target: t && labels ? t.screen : null,
        waypoint: v.waypoint?.screen ?? null,
        aim: v.mouseAim?.aim ?? null,
        nose: v.mouseAim?.nose ?? null,
        reticle: v.gunReticle && v.view !== 'cockpit' ? v.gunReticle : null,
        combat,
      });

      // Target box
      if (t && labels) {
        setFriendly(t.friendly);
        setInfoLeft(dc.targetInfoLeft);
        setPadlocked(v.padlock.active && !v.padlock.lost);
        setTargetName(t.name, t.type, !!t.isAce);
        setTargetRange(formatDistance(t.range, units.system), Math.round(speedValue(t.closure, units.speed)), t.closure >= 0);
        setHp(Math.round((1 - (t.damage ?? 0)) * 100));
        hideHp(t.damage === undefined);
        place(targetMarker, t.screen, targetEdge);
        place(leadMarker, settings.realism.flightModel === 'relaxed' ? t.lead : null);
      } else {
        place(targetMarker, null, targetEdge);
        place(leadMarker, null);
      }

      // Waypoint
      const wp = v.waypoint;
      if (wp) {
        setWaypoint(wp.index, wp.total, wp.label, formatDistance(wp.distance, units.system));
        hideWpLabel(!dc.waypointLabel);
        setWpOpacity(dc.waypointOpacity);
      }
      place(wpMarker, wp && dc.waypointOpacity > 0 ? wp.screen : null, wpEdge);
      placeTapeCaret(wp?.bearing, hdg);

      place(reticle, dc.showReticle ? v.gunReticle : null);
      place(aimMarker, v.mouseAim?.aim);
      setAligned(dc.aimAligned);
      place(noseMarker, dc.showNose ? v.mouseAim?.nose : null);

      setThreats(labels ? visibleThreats(v.threats) : v.threats.filter((x) => x.danger));

      // Padlock & alerts
      setPadlock(v.padlock.active, !!v.padlock.lost, v.padlock.name ?? '');
      setAlert(v.damage.onFire ? 'FIRE' : v.stalled && !v.onGround ? 'STALL' : v.damage.engineDead && !v.onGround ? 'ENGINE OUT' : '');
      setHint((settings.showTutorialHints && v.hint) || '');
    },

    showMessage,

    showWingmanMenu(open) {
      orders?.remove();
      orders = null;
      if (!open) return;
      const b = settings.controls.keyBindings;
      const row = (label: string, action: string) => h('div', { class: 'o' }, h('span', null, label), h('kbd', null, codeLabel(b[action]?.[0] ?? '?')));
      orders = h(
        'div',
        { class: 'hud-orders' },
        h('h3', null, 'Orders to the flight'),
        row('Attack my target', 'wingmenAttack'),
        row('Engage at will', 'wingmenEngage'),
        row('Form up on me', 'wingmenFormUp'),
        row('Cover me', 'wingmenCover'),
        row('Return to base', 'wingmenHome'),
      );
      root.append(orders);
    },

    showPauseMenu(cb: PauseCallbacks) {
      const card = h(
        'div',
        { class: 'hud-card', role: 'dialog', 'aria-label': 'Paused' },
        h('h2', null, 'Paused'),
        h(
          'div',
          { class: 'menu' },
          h('button', { class: 'primary', onClick: () => (closeCard(), cb.onResume()) }, 'Resume flight'),
          controllerOptions ? h('button', { onClick: () => showActions(cb) }, 'Flight actions') : null,
          cb.onRestart ? h('button', { onClick: () => (closeCard(), cb.onRestart!()) }, 'Restart mission') : null,
          h('button', { onClick: () => (closeCard(), cb.onEndFlight()) }, 'End flight'),
          h('button', { class: 'danger', onClick: () => confirmAbandon() }, 'Abandon mission'),
        ),
      );
      // Abandoning can end a career (capture behind the lines), so it takes a second, explicit step.
      const confirmAbandon = () => {
        closeCard();
        const confirm = h(
          'div',
          { class: 'hud-card', role: 'dialog', 'aria-label': 'Abandon mission' },
          h('h2', null, 'Abandon the mission?'),
          h(
            'p',
            { class: 'warn' },
            'The sortie will be recorded as a failure. If you are over the enemy side of the lines, you will come down there and be taken prisoner.',
          ),
          h(
            'div',
            { class: 'row' },
            h('button', { class: 'primary', onClick: () => (closeCard(), cb.onResume()) }, 'Keep flying'),
            h('button', { class: 'danger', onClick: () => (closeCard(), cb.onQuit()) }, 'Abandon'),
          ),
        );
        openCard(confirm, 'abandon', () => (closeCard(), cb.onResume()));
      };
      openCard(card, 'pause', () => (closeCard(), cb.onResume()));
    },
    hidePauseMenu: closeCard,

    showEndFlightPrompt(o: EndFlightPromptOptions) {
      const card = h(
        'div',
        { class: 'hud-card', role: 'dialog', 'aria-label': 'End flight' },
        h('h2', null, 'End the flight?'),
        o.safe
          ? h('p', null, 'You are over friendly ground with no enemy near. The flight will be recorded as returned safely.')
          : h('p', { class: 'warn' }, o.reason ?? 'It is not safe to end the flight here.', ' Ending now may be recorded as a forced landing — or worse.'),
        h('div', { class: 'row' }, h('button', { onClick: () => (closeCard(), o.onCancel()) }, 'Keep flying'), h('button', { class: `primary ${o.safe ? '' : 'danger'}`, onClick: () => (closeCard(), o.onConfirm()) }, 'End flight')),
      );
      openCard(card, 'end-flight', () => (closeCard(), o.onCancel()), card.querySelector<HTMLButtonElement>('button')!);
    },
    hideEndFlightPrompt: closeCard,

    showMap(view: MapView | null) {
      if (!view) {
        map?.host.remove();
        map = null;
        return;
      }
      if (!map) {
        map = mapSheet();
        map.close.hidden = !controllerOptions;
        root.append(map.host);
      }
      drawMap(map.canvas, { ...view, style: 'overlay' });
      updateMapHint();
    },

    setGEffect(v) {
      setRedOut(v < 0);
      setGOpacity(Math.min(1, Math.abs(v)).toFixed(3));
    },

    setDamageFlash(intensity) {
      flash.style.transition = 'none';
      flash.style.opacity = String(Math.min(1, intensity));
      cancelAnimationFrame(flashTimer);
      flashTimer = requestAnimationFrame(() => {
        flash.style.transition = 'opacity .6s ease-out';
        flash.style.opacity = '0';
      });
    },

    setVisible(visible) {
      root.hidden = !visible;
    },

    dispose() {
      ro.disconnect();
      unsubPad();
      nav.dispose();
      window.removeEventListener('keydown', onCardKey, true);
      closeCard();
      root.remove();
    },
  };
  return hud;
}
