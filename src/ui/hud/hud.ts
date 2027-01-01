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
import { h } from '../dom';
import { formatClock, resolveUnits } from '../format';
import { onPadChange } from '../gamepad';
import { live, liveClass, liveList, liveStyle } from '../live';
import { createHudCards } from './cards';
import { createCrewOverlay } from './crewOverlay';
import { createDamage } from './damage';
import { createFlightReadout } from './flightReadout';
import { createGuns } from './guns';
import { createHeadingTape } from './headingTape';
import type { HudFrame } from './instrument';
import { createMarkers } from './markers';
import type { Hud, HudMessageOptions, HudWingman } from './types';

export function createHud(container: HTMLElement, settings: GameSettings): Hud {
  const root = h('div', { class: 'rb-hud' });
  container.append(root);
  const frame: HudFrame = {
    W: root.clientWidth || container.clientWidth || window.innerWidth,
    H: root.clientHeight || container.clientHeight || window.innerHeight,
    units: resolveUnits(settings.units, 'britain'),
  };
  const ro = new ResizeObserver(() => {
    frame.W = root.clientWidth;
    frame.H = root.clientHeight;
  });
  ro.observe(root);
  const setUnits = live((pref: GameSettings['units'], nation: Nation) => {
    frame.units = resolveUnits(pref, nation);
  });
  const setInCockpit = liveClass(root, 'in-cockpit');
  const setCrewView = liveClass(root, 'crew-view');
  const setWithCluster = liveClass(root, 'with-cluster');

  // ------------------------------------------------------ status, alerts and effects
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

  const crew = createCrewOverlay();
  const markers = createMarkers(settings);
  const tape = createHeadingTape();
  const damage = createDamage();
  const guns = createGuns(settings);
  const readout = createFlightReadout();
  const instruments = [crew, markers, tape, damage, guns, readout];

  root.append(
    sunGlare,
    gFx,
    flash,
    ...crew.elements,
    ...markers.elements,
    ...tape.elements,
    padlockEl,
    alert,
    messages,
    status,
    ...damage.elements,
    ...guns.elements,
    ...readout.elements,
    hint,
  );

  const cards = createHudCards(root, settings);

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
    showMessage(connected ? `${name} connected.` : `${name} disconnected — back to keyboard and mouse.`, {
      kind: connected ? 'info' : 'warning',
      duration: 4,
    });
  });

  return {
    element: root,
    get menuOpen() {
      return cards.menuOpen;
    },
    get menuKind() {
      return cards.menuKind;
    },
    setControllerOptions: cards.setControllerOptions,
    handleMenuBack: cards.handleMenuBack,
    showWingmanMenu: cards.showWingmanMenu,
    showPauseMenu: cards.showPauseMenu,
    hidePauseMenu: cards.hidePauseMenu,
    showEndFlightPrompt: cards.showEndFlightPrompt,
    hideEndFlightPrompt: cards.hideEndFlightPrompt,
    showMap: cards.showMap,

    update(v) {
      setUnits(settings.units, v.nation);
      cards.update();
      for (const instrument of instruments) instrument.update(v, frame);
      setInCockpit(v.view === 'cockpit' || v.view === 'padlock');
      setCrewView(v.view === 'gunner' || v.view === 'bombsight');
      setWithCluster(v.showInstruments);

      const sg = v.sunGlare;
      hideGlare(!sg);
      if (sg) {
        const d = 2 * sg.radius * frame.H;
        setGlareSize(`${d.toFixed(0)}px`);
        moveGlare(`translate(${(sg.x * frame.W - d / 2).toFixed(1)}px, ${(sg.y * frame.H - d / 2).toFixed(1)}px)`);
        setGlareOpacity((0.92 * sg.strength).toFixed(3));
      }

      setClock(Math.floor(v.missionTime));
      setCompression(v.timeCompression);
      setWingmen(v.wingmen);

      setPadlock(v.padlock.active, !!v.padlock.lost, v.padlock.name ?? '');
      setAlert(v.damage.onFire ? 'FIRE' : v.stalled && !v.onGround ? 'STALL' : v.damage.engineDead && !v.onGround ? 'ENGINE OUT' : '');
      setHint((settings.showTutorialHints && v.hint) || '');
    },

    showMessage,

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
      cards.dispose();
      root.remove();
    },
  };
}
