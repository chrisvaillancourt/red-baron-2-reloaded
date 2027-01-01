/**
 * What opens over the flight: the pause, flight-action, end-flight and abandon cards, the
 * wingman orders and the paper map. Owns the keyboard and controller navigation of whichever is on top.
 */
import type { GameSettings } from '../../core/types';
import { isFlightPad, isFlightStick } from '../../game/flightStick';
import { stickButtonFor, stickButtons } from '../../game/stickButtons';
import { codeLabel } from '../bindings';
import { h } from '../dom';
import { ACTION_GROUPS } from '../flightActions';
import { live, liveText } from '../live';
import { drawMap } from '../map/mapRenderer';
import { createNav } from '../nav';
import type { Hud, HudControllerOptions, PauseCallbacks } from './types';

/** The cards' share of the HUD's contract (types.ts). */
type CardMethods =
  | 'menuOpen'
  | 'menuKind'
  | 'setControllerOptions'
  | 'handleMenuBack'
  | 'showWingmanMenu'
  | 'showPauseMenu'
  | 'hidePauseMenu'
  | 'showEndFlightPrompt'
  | 'hideEndFlightPrompt'
  | 'showMap';

export interface HudCards extends Pick<Hud, CardMethods> {
  /** Every frame: an open map's hint follows controllers being plugged in and out. */
  update(): void;
  dispose(): void;
}

export function createHudCards(root: HTMLElement, settings: GameSettings): HudCards {
  let backdrop: HTMLElement | null = null;
  let orders: HTMLElement | null = null;
  let map: ReturnType<typeof mapSheet> | null = null;

  let controllerOptions: HudControllerOptions | null = null;
  let activeCard: HTMLElement | null = null;
  let menuKind: Hud['menuKind'] = null;
  let cardBack: (() => void) | null = null;
  const nav = createNav({
    scope: () => controllerOptions?.foregroundOverlay() ?? activeCard ?? (controllerOptions?.mapCapturesInput() ? map?.host : null) ?? null,
    onBack: () => {
      handleMenuBack();
    },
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
      } catch {
        /* Keyboard close remains available without the Gamepad API. */
      }
    }
    // A map the pilot flies under keeps Close map out of pad and keyboard focus (mouse only).
    map.setTabIndex(controllerOptions?.mapCapturesInput() ? 0 : -1);
    const key = codeLabel(settings.controls.keyBindings.map?.[0] ?? 'KeyM');
    map.setHint(`${key}${controller} — close map`);
  }

  function showActions(cb: PauseCallbacks): void {
    const options = controllerOptions;
    if (!options || options.foregroundOverlay()) return;
    const back = h('button', { onClick: () => cards.showPauseMenu(cb) }, 'Back to pause');
    const groups = ACTION_GROUPS.map((group) =>
      h(
        'section',
        { class: 'hud-action-group' },
        h('h3', null, group.label),
        h(
          'div',
          { class: 'menu' },
          ...group.actions.map(([action, label]) =>
            h(
              'button',
              {
                dataset: { flightAction: action },
                onClick: () => {
                  const owner = controllerOptions;
                  if (!owner || owner.foregroundOverlay()) return;
                  closeCard();
                  owner.onAction(action);
                },
              },
              label,
            ),
          ),
        ),
      ),
    );
    const card = h(
      'div',
      { class: 'hud-card hud-actions', role: 'dialog', 'aria-label': 'Flight actions' },
      h('h2', null, 'Flight actions'),
      h('p', null, 'Flight paused. Choose a command to return to flight.'),
      ...groups,
      h('div', { class: 'row' }, back),
    );
    openCard(card, 'actions', () => cards.showPauseMenu(cb));
  }

  const cards: HudCards = {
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
    update: updateMapHint,

    showWingmanMenu(open) {
      orders?.remove();
      orders = null;
      if (!open) return;
      const b = settings.controls.keyBindings;
      const row = (label: string, action: string) =>
        h('div', { class: 'o' }, h('span', null, label), h('kbd', null, codeLabel(b[action]?.[0] ?? '?')));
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

    showPauseMenu(cb) {
      const card = h(
        'div',
        { class: 'hud-card', role: 'dialog', 'aria-label': 'Paused' },
        h('h2', null, 'Paused'),
        cb.reason ? h('p', null, cb.reason) : null,
        h(
          'div',
          { class: 'menu' },
          h('button', { class: 'primary', onClick: () => (closeCard(), cb.onResume()) }, 'Resume flight'),
          controllerOptions ? h('button', { onClick: () => showActions(cb) }, 'Flight actions') : null,
          cb.onPhotoMode
            ? h('button', { dataset: { testid: 'photo-mode-button' }, onClick: () => (closeCard(), cb.onPhotoMode!()) }, 'Photo mode')
            : null,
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

    showEndFlightPrompt(o) {
      const card = h(
        'div',
        { class: 'hud-card', role: 'dialog', 'aria-label': 'End flight' },
        h('h2', null, 'End the flight?'),
        o.safe
          ? h('p', null, 'You are over friendly ground with no enemy near. The flight will be recorded as returned safely.')
          : h(
              'p',
              { class: 'warn' },
              o.reason ?? 'It is not safe to end the flight here.',
              ' Ending now may be recorded as a forced landing — or worse.',
            ),
        h(
          'div',
          { class: 'row' },
          h('button', { onClick: () => (closeCard(), o.onCancel()) }, 'Keep flying'),
          h('button', { class: `primary ${o.safe ? '' : 'danger'}`, onClick: () => (closeCard(), o.onConfirm()) }, 'End flight'),
        ),
      );
      openCard(card, 'end-flight', () => (closeCard(), o.onCancel()), card.querySelector<HTMLButtonElement>('button')!);
    },
    hideEndFlightPrompt: closeCard,

    showMap(view) {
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

    dispose() {
      nav.dispose();
      window.removeEventListener('keydown', onCardKey, true);
      closeCard();
    },
  };
  return cards;
}
