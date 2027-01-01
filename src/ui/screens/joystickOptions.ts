import {
  assignStickButton,
  DEFAULT_STICK_BUTTONS,
  STICK_ACTION_CHOICES,
  stickAction,
  stickActionLabel,
  stickButtonName,
  stickButtons,
  type StickAction,
} from '../../game/stickButtons';
import type { UiContext } from '../context';
import { h } from '../dom';
import { connectedFlightStick, padName } from '../gamepad';

/** "At a gun: previous crew station", for an action that changes with the seat or view. */
function contextNote(buttons: readonly StickAction[], button: number): string {
  const plain = stickAction(buttons, button, {});
  const notes: string[] = [];
  const add = (where: string, action: StickAction) => {
    if (action !== plain) notes.push(`${where}: ${stickActionLabel(action).toLowerCase()}`);
  };
  add('At a gun', stickAction(buttons, button, { stationMode: true }));
  add('In the bombsight', stickAction(buttons, button, { bombsightMode: true }));
  return notes.join(' · ');
}

/**
 * Options → Joystick: an action for each button of the Logitech Extreme 3D. Pressing a button
 * on the stick lights its row, so nobody has to read the numbers off the plastic.
 */
export function joystickOptions(ctx: Pick<UiContext, 'settings' | 'updateSettings' | 'toast' | 'confirm'>): HTMLElement {
  const buttons = () => stickButtons(ctx.settings().controls);
  const status = h('p', { class: 'typed joystick-status', role: 'status' });
  const rows = DEFAULT_STICK_BUTTONS.map((_, i) => {
    const name = i === 0 ? 'Trigger' : i === 1 ? '2 (thumb)' : stickButtonName(i);
    const select: HTMLSelectElement = h(
      'select',
      {
        class: 'input',
        'aria-label': `Joystick button ${name}`,
        onChange: () => choose(i, select.value as StickAction),
        onBlur: () => (editing = null),
      },
      h('option', { value: 'none' }, stickActionLabel('none')),
      ...STICK_ACTION_CHOICES.map((c) =>
        h('optgroup', { label: c.group }, ...c.actions.map((a) => h('option', { value: a }, stickActionLabel(a)))),
      ),
    );
    const note = h('td', { class: 'muted joystick-note' });
    return { select, note, row: h('tr', { dataset: { stickButton: String(i + 1) } }, h('td', null, name), h('td', null, select), note) };
  });

  // Values change in place: a redraw would drop the focus from the select being adjusted.
  function paint(): void {
    const b = buttons();
    rows.forEach((r, i) => {
      r.select.value = b[i] ?? 'none';
      if (r.select.selectedIndex === -1) r.select.value = 'none'; // an action this version doesn't have
      r.note.textContent = contextNote(b, i);
    });
  }
  /**
   * The layout as it was when this select was taken up. A D-pad or arrow key steps through the
   * options and changes the value at every one, so each step swaps from here: swapping from the
   * step before would scatter the actions passed on the way over the other buttons.
   */
  let editing: { button: number; from: readonly StickAction[] } | null = null;
  let toastTimer = 0;
  function choose(button: number, action: StickAction): void {
    if (editing?.button !== button) editing = { button, from: buttons() };
    const { from } = editing;
    ctx.updateSettings((g) => (g.controls.stickButtons = assignStickButton(from, button, action)));
    paint();
    clearTimeout(toastTimer);
    const other = action === 'none' ? -1 : from.indexOf(action);
    if (other === -1 || other === button) return;
    toastTimer = window.setTimeout(
      () => ctx.toast(`Button ${stickButtonName(other)} now has “${stickActionLabel(from[button] ?? 'none')}”.`),
      500,
    );
  }

  const el = h(
    'div',
    null,
    status,
    h(
      'div',
      { class: 'presets' },
      h(
        'span',
        { class: 'typed muted', style: 'font-size:.85em;flex:1' },
        'Press a button on the joystick to find its row. Choosing an action another button has swaps the two. The stick, twist, lever and hat are fixed; on the pause card the trigger always selects and 2 always goes back.',
      ),
      h(
        'button',
        {
          class: 'btn small',
          onClick: async () => {
            if (
              await ctx.confirm({
                title: 'Restore default buttons?',
                body: 'All joystick buttons return to the standard layout.',
                confirmLabel: 'Restore',
              })
            ) {
              editing = null;
              ctx.updateSettings((g) => delete g.controls.stickButtons);
              paint();
            }
          },
        },
        'Restore defaults',
      ),
    ),
    h(
      'table',
      { class: 'ledger binding-table' },
      h('thead', null, h('tr', null, h('th', null, 'Button'), h('th', null, 'Action'), h('th', null, 'Elsewhere'))),
      h('tbody', null, ...rows.map((r) => r.row)),
    ),
  );

  // Runs while the tab is on the page; removing it (another tab, leaving Options) ends it.
  const poll = (): void => {
    if (!el.isConnected) return;
    const stick = connectedFlightStick();
    const text = !stick
      ? 'No joystick seen yet. Plug in a Logitech Extreme 3D and press any button on it.'
      : ctx.settings().controls.gamepadEnabled
        ? `${padName(stick.id)} connected.`
        : `${padName(stick.id)} connected, but Gamepad is off under Controls, so it won’t fly.`;
    if (status.textContent !== text) status.textContent = text;
    rows.forEach((r, i) => r.row.classList.toggle('pressed', !!stick?.buttons[i]?.pressed));
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
  paint();
  return el;
}
