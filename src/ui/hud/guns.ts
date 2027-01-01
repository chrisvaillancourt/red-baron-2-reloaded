/** The guns: rounds and spare drums, barrel heat, jams and drum changes, one panel each. */
import type { GameSettings } from '../../core/types';
import { codeLabel } from '../bindings';
import { h, setChildren } from '../dom';
import { live, liveBar, liveClass, liveText } from '../live';
import type { Instrument } from './instrument';
import type { HudGun } from './types';

export function createGuns(settings: GameSettings): Instrument {
  const gunsWrap = h('div', { class: 'hud-guns' });
  function gunPanel(gun: HudGun) {
    const fill = h('div', { class: 'fill' });
    const heat = h('div', { class: 'heat' });
    const n = h('div', { class: 'n' });
    const state = h('div', { class: 'state' });
    const clearFill = h('div');
    const clear = h('div', { class: 'clear hidden' }, clearFill);
    const el = h(
      'div',
      { class: 'hud-gun' },
      state,
      clear,
      h('div', { class: 'bar' }, fill, heat),
      n,
      h('div', { class: 'lbl' }, gun.label),
    );
    const setFill = liveBar(fill, 'height');
    const setHeat = liveBar(heat, 'height');
    const setRounds = live((left: number, spares: number) => {
      n.textContent = left === Infinity ? '∞' : spares > 0 ? `${left}+${spares}` : String(left);
    });
    const setUnlimited = liveClass(n, 'unlimited');
    const setJammed = liveClass(el, 'jammed');
    const setReloading = liveClass(el, 'reloading');
    const setEmpty = liveClass(el, 'empty');
    const setObserver = liveClass(el, 'observer');
    const setState = liveText(state);
    const hideClear = liveClass(clear, 'hidden');
    const setClear = liveBar(clearFill, 'width');
    return {
      el,
      label: gun.label,
      update(g: HudGun): void {
        setFill(Math.round(Math.min(1, g.roundsLeft / Math.max(1, g.capacity)) * 100));
        setHeat(Math.round((g.heat ?? 0) * 100));
        setRounds(g.roundsLeft, g.spares);
        setUnlimited(g.roundsLeft === Infinity);
        const empty = g.roundsLeft <= 0 && g.spares <= 0;
        setJammed(g.jammed);
        setReloading(g.reloading > 0);
        setEmpty(empty);
        setObserver(!!g.observer);
        setState(
          g.jammed
            ? `JAMMED — ${codeLabel(settings.controls.keyBindings.clearJam?.[0] ?? 'KeyU')}`
            : g.reloading > 0
              ? 'NEW DRUM'
              : empty
                ? 'EMPTY'
                : '',
        );
        hideClear(!g.jammed && g.reloading <= 0);
        setClear(Math.round((g.jammed ? g.jamClearProgress : g.reloading) * 100));
      },
    };
  }
  let gunPanels: ReturnType<typeof gunPanel>[] = [];

  return {
    elements: [gunsWrap],
    update({ guns }) {
      if (guns.length !== gunPanels.length || guns.some((g, i) => g.label !== gunPanels[i].label)) {
        gunPanels = guns.map(gunPanel);
        setChildren(gunsWrap, ...gunPanels.map((p) => p.el));
      }
      guns.forEach((g, i) => gunPanels[i].update(g));
    },
  };
}
