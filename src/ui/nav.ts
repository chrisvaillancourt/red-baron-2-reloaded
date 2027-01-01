/**
 * Keyboard + gamepad focus navigation for menu screens.
 *
 *  - Arrow keys / D-pad / left stick: spatial focus movement.
 *  - Enter / Space / A: activate focused control (native for buttons).
 *  - Escape / Backspace / B: back.
 *  - [ / ] / PageUp / PageDown / LB / RB: previous / next tab.
 *
 * Disabled while a flight is running (the game owns input then).
 */
import { connectedPad } from './gamepad';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface NavOptions {
  /** Current navigation scope (top-most modal, else the active screen). */
  scope: () => HTMLElement | null;
  onBack: () => void;
  onTab: (dir: -1 | 1) => void;
  /** Optional contextual controller gate; keyboard navigation is unaffected. */
  gamepadEnabled?: () => boolean;
  /** Contextual ownership filter; supplied filters supersede the default standard menu owner. */
  gamepadAllowed?: (pad: Gamepad) => boolean;
  /** Leave Escape/Backspace to a session's pause bindings instead of onBack. */
  keyboardBack?: boolean;
}

export interface Nav {
  setActive(active: boolean): void;
  /** Restore a focusable target only within the current owner; otherwise its default. */
  focusFirst(preferred?: HTMLElement | null): void;
  dispose(): void;
}

function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

export function focusables(scope: HTMLElement): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
}

type Dir = 'up' | 'down' | 'left' | 'right';

/** Pick the best candidate in `dir` from `from` (spatial navigation). */
export function pickSpatial(from: DOMRect, candidates: { el: HTMLElement; r: DOMRect }[], dir: Dir): HTMLElement | null {
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const { el, r } of candidates) {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    let primary: number;
    let ortho: number;
    switch (dir) {
      case 'up':
        primary = -dy;
        ortho = Math.abs(dx);
        break;
      case 'down':
        primary = dy;
        ortho = Math.abs(dx);
        break;
      case 'left':
        primary = -dx;
        ortho = Math.abs(dy);
        break;
      case 'right':
        primary = dx;
        ortho = Math.abs(dy);
        break;
    }
    if (primary <= 2) continue;
    const score = primary + ortho * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

interface PadAction {
  id: string;
  button: number;
  /** The left stick does the same, pushed this way. */
  stick?: (x: number, y: number) => boolean;
  /** Once a press, however long it is held. */
  once?: boolean;
  act: (scope: HTMLElement) => void;
}

export function createNav(opts: NavOptions): Nav {
  let active = true;
  let raf = 0;
  const lastPress = new Map<string, number>();
  const heldSince = new Map<string, number>();
  const pads = new Map<number, { id: string; armed: boolean }>();
  let padScope: HTMLElement | null = null;
  let generation = 0;
  let highlighted: HTMLElement | null = null;
  let observedScope: HTMLElement | null = null;
  const observer = new MutationObserver((records) => structuralChange(records));

  function structuralChange(records: MutationRecord[]): boolean {
    for (const record of records) {
      for (const nodes of [record.addedNodes, record.removedNodes]) {
        for (const node of nodes) {
          if (node instanceof HTMLElement && (node.matches(FOCUSABLE) || node.querySelector(FOCUSABLE))) {
            const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            resetGamepads();
            // Partial widget redraws retain surviving/consumer-restored focus.
            // Persistent header/tab controls instead yield to a rebuilt panel.
            restoreFocus(focused?.closest('[role="tab"], .rb-header') ? null : focused);
            return true;
          }
        }
      }
    }
    return false;
  }

  function observeScope(scope: HTMLElement): void {
    if (scope === observedScope) return;
    observer.disconnect();
    observedScope = scope;
    observer.observe(scope, { childList: true, subtree: true });
  }

  function restoreFocus(preferred?: HTMLElement | null): void {
    const scope = opts.scope();
    if (!active || !scope) return;
    const all = focusables(scope);
    const auto = scope.querySelector<HTMLElement>('[data-autofocus]');
    const target =
      preferred && all.includes(preferred)
        ? preferred
        : auto && all.includes(auto)
          ? auto
          : (all.find((e) => e.closest('.tab-panel')) ?? all.find((e) => !e.closest('.rb-header')) ?? all[0]);
    if (target) focusElement(target, true);
    else clearFocus();
  }

  function ownerChanged(scope: HTMLElement, owner: number): boolean {
    if (!active || opts.scope() !== scope || generation !== owner || opts.gamepadEnabled?.() === false) {
      resetGamepads();
      return true;
    }
    return false;
  }

  function clearFocus(): void {
    highlighted?.classList.remove('nav-focus');
    highlighted = null;
  }

  function focusElement(el: HTMLElement, preventScroll = false): void {
    el.focus({ preventScroll });
    if (document.activeElement !== el) return;
    clearFocus();
    el.classList.add('nav-focus');
    highlighted = el;
  }

  function onFocusOut(event: FocusEvent): void {
    if (event.target === highlighted) clearFocus();
  }

  function resetGamepads(): void {
    lastPress.clear();
    heldSince.clear();
    pads.clear();
    padScope = null;
    generation++;
  }

  function forgetPad(index: number): void {
    const prefix = `${index}:`;
    for (const key of heldSince.keys()) if (key.startsWith(prefix)) heldSince.delete(key);
    for (const key of lastPress.keys()) if (key.startsWith(prefix)) lastPress.delete(key);
    pads.delete(index);
  }

  function onConnectionChange(): void {
    resetGamepads();
  }

  function onBlur(): void {
    clearFocus();
    resetGamepads();
  }

  function move(dir: Dir): void {
    const scope = opts.scope();
    if (!scope) return;
    const items = focusables(scope);
    if (!items.length) return;
    const cur = document.activeElement as HTMLElement | null;
    if (!cur || !scope.contains(cur) || cur === document.body) {
      focusElement(items[0]);
      return;
    }
    if ((dir === 'left' || dir === 'right') && adjustNative(cur, dir === 'right' ? 1 : -1)) return;
    // Left/right inside a segmented group steps through it in order, even where it wraps onto
    // two rows (spatially the button below can be nearer than the next one along).
    const seg = dir === 'left' || dir === 'right' ? cur.closest<HTMLElement>('.seg') : null;
    if (seg && scope.contains(seg)) {
      const btns = focusables(seg);
      const sib = btns[btns.indexOf(cur) + (dir === 'right' ? 1 : -1)];
      if (sib) {
        focusElement(sib);
        return;
      }
    }
    const cands = items.filter((e) => e !== cur).map((el) => ({ el, r: el.getBoundingClientRect() }));
    const next = pickSpatial(cur.getBoundingClientRect(), cands, dir);
    if (next) {
      focusElement(next);
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    // Nothing further that way: scroll the nearest scrollable ancestor instead.
    const dy = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
    if (!dy) return;
    for (let el: HTMLElement | null = cur; el && el !== scope.parentElement; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 4 && getComputedStyle(el).overflowY !== 'visible') {
        el.scrollBy({ top: dy * el.clientHeight * 0.35, behavior: 'smooth' });
        return;
      }
    }
  }

  function adjustNative(el: HTMLElement, dir: -1 | 1): boolean {
    if (el instanceof HTMLSelectElement) {
      let next = el.selectedIndex + dir;
      while (next >= 0 && next < el.options.length) {
        const option = el.options[next];
        if (!option.disabled && !(option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)) {
          el.selectedIndex = next;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          break;
        }
        next += dir;
      }
      return true;
    }
    if (el instanceof HTMLInputElement && el.type === 'range') {
      const before = el.value;
      // stepUp/Down implements native min/max/step snapping.
      if (el.step === 'any') {
        el.valueAsNumber += dir * ((Number(el.max || 100) - Number(el.min || 0)) / 100);
      } else if (dir > 0) el.stepUp();
      else el.stepDown();
      if (el.value !== before) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    }
    return false;
  }

  function isTextEntry(el: Element | null): boolean {
    if (!el) return false;
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) return ['text', 'search', 'email', 'number', 'password'].includes(el.type);
    return false;
  }

  function onKey(e: KeyboardEvent): void {
    if (!active || !opts.scope() || e.defaultPrevented) return;
    if (opts.keyboardBack === false && (e.key === 'Escape' || e.key === 'Backspace')) return;
    const t = document.activeElement;
    const text = isTextEntry(t);
    const range = t instanceof HTMLInputElement && t.type === 'range';
    const select = t instanceof HTMLSelectElement;
    switch (e.key) {
      case 'ArrowUp':
      case 'ArrowDown':
        if (select || text) return;
        e.preventDefault();
        move(e.key === 'ArrowUp' ? 'up' : 'down');
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (text || range || select) return;
        e.preventDefault();
        move(e.key === 'ArrowLeft' ? 'left' : 'right');
        break;
      case 'Escape':
        e.preventDefault();
        if (text) (t as HTMLElement).blur();
        opts.onBack();
        break;
      case 'Backspace':
        if (text) return;
        e.preventDefault();
        opts.onBack();
        break;
      case 'PageUp':
        e.preventDefault();
        opts.onTab(-1);
        break;
      case 'PageDown':
        e.preventDefault();
        opts.onTab(1);
        break;
      default:
        if (!text && (e.key === '[' || e.key === ']')) {
          opts.onTab(e.key === '[' ? -1 : 1);
        }
    }
  }

  function press(id: string, now: number, held: boolean, action: () => void, repeat = true): void {
    if (!held) {
      heldSince.delete(id);
      return;
    }
    const since = heldSince.get(id);
    if (since === undefined) {
      heldSince.set(id, now);
      lastPress.set(id, now);
      action();
      structuralChange(observer.takeRecords());
      return;
    }
    // Direction/tab holds repeat after 400 ms, every 120 ms; activation is an edge.
    if (repeat && now - since > 400 && now - (lastPress.get(id) ?? 0) > 120) {
      lastPress.set(id, now);
      action();
      structuralChange(observer.takeRecords());
    }
  }

  /** What the pad's buttons and left stick do. Directions and tabs repeat while held. */
  const padActions: PadAction[] = [
    { id: 'up', button: 12, stick: (_, y) => y < -0.6, act: () => move('up') },
    { id: 'down', button: 13, stick: (_, y) => y > 0.6, act: () => move('down') },
    { id: 'left', button: 14, stick: (x) => x < -0.6, act: () => move('left') },
    { id: 'right', button: 15, stick: (x) => x > 0.6, act: () => move('right') },
    { id: 'a', button: 0, once: true, act: clickFocused },
    { id: 'b', button: 1, once: true, act: () => opts.onBack() },
    { id: 'lb', button: 4, act: () => opts.onTab(-1) },
    { id: 'rb', button: 5, act: () => opts.onTab(1) },
  ];

  function clickFocused(scope: HTMLElement): void {
    const el = document.activeElement as HTMLElement | null;
    if (el && scope.contains(el)) el.click();
    else move('down');
  }

  function adoptScope(scope: HTMLElement): void {
    resetGamepads();
    padScope = scope;
    if (highlighted && !scope.contains(highlighted)) clearFocus();
    // An initially unfocused owner consumes the first A to acquire focus.
    // Do not pre-focus loading Abandon and turn that first press into a click.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && scope.contains(focused)) focusElement(focused, true);
  }

  function pollGamepads(now: number): void {
    raf = requestAnimationFrame(pollGamepads);
    const scope = opts.scope();
    if (!active || !scope || document.hidden || !document.hasFocus() || opts.gamepadEnabled?.() === false || !navigator.getGamepads) {
      resetGamepads();
      return;
    }
    observeScope(scope);
    if (scope !== padScope) adoptScope(scope);
    const connected = navigator.getGamepads();
    const primary = opts.gamepadAllowed ? null : connectedPad();
    const navigates = (gp: Gamepad | null | undefined): gp is Gamepad => {
      if (!gp?.connected) return false;
      return opts.gamepadAllowed ? opts.gamepadAllowed(gp) : gp.index === primary?.index && gp.id === primary.id;
    };
    for (const [index, state] of pads) {
      const gp = connected[index];
      if (!navigates(gp) || gp.id !== state.id) forgetPad(index);
    }
    for (const gp of connected) if (navigates(gp) && !pollPad(gp, scope, now)) return;
  }

  /** Act on one pad's buttons. Returns false once an action has handed the menu to another owner. */
  function pollPad(gp: Gamepad, scope: HTMLElement, now: number): boolean {
    const x = gp.axes[0] ?? 0;
    const y = gp.axes[1] ?? 0;
    let state = pads.get(gp.index);
    if (!state) {
      state = { id: gp.id, armed: false };
      pads.set(gp.index, state);
    }
    // A held activation/direction cannot cross a menu, modal or session handoff.
    if (!state.armed) {
      const busy = gp.buttons.some((button) => button.pressed || button.value > 0.4);
      state.armed = !busy && Math.abs(x) < 0.6 && Math.abs(y) < 0.6;
      return true;
    }
    const owner = generation;
    for (const a of padActions) {
      const held = gp.buttons[a.button]?.pressed || a.stick?.(x, y) === true;
      press(`${gp.index}:${a.id}`, now, held, () => a.act(scope), !a.once);
      if (ownerChanged(scope, owner)) return false;
    }
    return true;
  }

  window.addEventListener('keydown', onKey);
  window.addEventListener('focusout', onFocusOut);
  window.addEventListener('pointerdown', clearFocus);
  window.addEventListener('blur', onBlur);
  window.addEventListener('gamepaddisconnected', onConnectionChange);
  window.addEventListener('gamepadconnected', onConnectionChange);
  raf = requestAnimationFrame(pollGamepads);

  return {
    setActive(a) {
      active = a;
      resetGamepads();
      if (!a) clearFocus();
    },
    focusFirst(preferred) {
      const scope = opts.scope();
      if (!active || !scope) return;
      observeScope(scope);
      structuralChange(observer.takeRecords());
      resetGamepads();
      restoreFocus(preferred);
    },
    dispose() {
      active = false;
      resetGamepads();
      clearFocus();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('pointerdown', clearFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('gamepaddisconnected', onConnectionChange);
      window.removeEventListener('gamepadconnected', onConnectionChange);
      cancelAnimationFrame(raf);
      observer.disconnect();
    },
  };
}
