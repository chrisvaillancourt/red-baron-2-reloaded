import { describe, expect, it } from 'vitest';
import { EDGE_ACTIONS } from './actions';
import {
  assignStickButton,
  DEFAULT_STICK_BUTTONS,
  STICK_ACTION_CHOICES,
  stickAction,
  stickActionLabel,
  stickButtonFor,
  stickButtons,
  type StickAction,
} from './stickButtons';

const at = (n: number) => n - 1; // the number printed on the stick
const PILOT = {};
const GUN = { stationMode: true };
const SIGHT = { bombsightMode: true };

describe('stick button layout', () => {
  it('offers every edge action, fire and blip, once each and with a real label', () => {
    const offered = STICK_ACTION_CHOICES.flatMap((c) => c.actions);
    expect([...offered].sort()).toEqual([...EDGE_ACTIONS, 'fire', 'blip'].sort());
    for (const a of offered) expect(stickActionLabel(a), a).not.toBe(a);
  });

  it('is the default until the player sets one, and survives a mangled setting', () => {
    expect(stickButtons({})).toBe(DEFAULT_STICK_BUTTONS);
    expect(stickButtons({ stickButtons: 'fire' as never })).toBe(DEFAULT_STICK_BUTTONS);
    const mine = [...DEFAULT_STICK_BUTTONS].reverse();
    expect(stickButtons({ stickButtons: mine })).toBe(mine);
    expect(stickAction(['fire'], 5, PILOT)).toBe('none');
  });

  it('swaps with the button that had the action, and leaves its input alone', () => {
    const next = assignStickButton(DEFAULT_STICK_BUTTONS, at(2), 'nextTarget');
    expect(next[at(2)]).toBe('nextTarget');
    expect(next[at(7)]).toBe('viewToggle');
    expect(DEFAULT_STICK_BUTTONS[at(2)]).toBe('viewToggle');
    expect(assignStickButton(next, at(2), 'nextTarget')).toEqual(next);
    // An action no button had replaces this one's; "nothing" can be on any number of buttons.
    const more = assignStickButton(assignStickButton(next, at(3), 'none'), at(4), 'none');
    expect(more.filter((a) => a === 'none')).toHaveLength(2);
    expect(stickButtonFor(more, 'blip')).toBeNull();
    expect(stickButtonFor(more, 'fire')).toBe('trigger');
  });

  it('gun and bombsight meanings follow the action to its new button', () => {
    const next = assignStickButton(assignStickButton(DEFAULT_STICK_BUTTONS, at(12), 'viewPadlock'), at(11), 'viewToggle');
    expect(stickAction(next, at(12), PILOT)).toBe('viewPadlock');
    expect(stickAction(next, at(12), GUN)).toBe('stationPrev');
    expect(stickAction(next, at(11), SIGHT)).toBe('releaseBomb');
    expect(stickAction(next, at(2), SIGHT)).toBe('timeNormal');
  });

  it('an action with a button of its own is not also put on another', () => {
    const next: StickAction[] = assignStickButton(assignStickButton(DEFAULT_STICK_BUTTONS, at(3), 'releaseBomb'), at(4), 'stationPilot');
    expect(stickAction(next, at(2), SIGHT)).toBe('viewToggle');
    expect(stickAction(next, at(3), SIGHT)).toBe('releaseBomb');
    expect(stickAction(next, at(8), GUN)).toBe('viewChase');
    expect(stickAction(next, at(5), GUN)).toBe('stationPrev');
  });
});
