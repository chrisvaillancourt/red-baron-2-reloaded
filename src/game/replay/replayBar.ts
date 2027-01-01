/**
 * The replay's controls, a strip of paper along the foot of the screen: play and pause, back and
 * on ten seconds, the speed, the time bar with its marks, the camera, which aircraft, photo mode
 * and leaving. Plain buttons, so Tab, the arrows and a controller's D-pad move between them as
 * they do on the game's other cards (src/ui/nav.ts).
 */
import { h } from '../../ui/dom';
import { live, liveText } from '../../ui/live';
import type { TapeMark } from './marks';
import { REPLAY_VIEWS, VIEW_LABEL, type ReplayView } from './replayCameras';

export const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;
const SPEED_LABEL = ['¼×', '½×', '1×', '2×', '4×'];

export interface BarHandlers {
  toggle(): void;
  jump(seconds: number): void;
  speed(x: number): void;
  seek(t: number): void;
  view(v: ReplayView): void;
  focus(dir: -1 | 1): void;
  photo(): void;
  leave(): void;
}

export interface BarState {
  time: number;
  playing: boolean;
  speed: number;
  view: ReplayView;
  focusName: string;
}

export function clock(s: number): string {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

export class ReplayBar {
  readonly el: HTMLElement;
  private readonly track: HTMLInputElement;
  private readonly setTime: (text: string | number) => void;
  private readonly setFocus: (text: string | number) => void;
  private readonly setPlaying: (playing: boolean) => void;
  private readonly setSpeed: (x: number) => void;
  private readonly setView: (v: string) => void;
  private readonly setTrack: (t: number) => void;

  constructor(
    private readonly start: number,
    private readonly end: number,
    marks: readonly TapeMark[],
    on: BarHandlers,
  ) {
    const btn = (label: string, id: string, onClick: () => void, cls = '') =>
      h('button', { type: 'button', class: cls, dataset: { replay: id }, onClick }, label);
    const play = btn('Pause', 'play', () => on.toggle(), 'primary');
    const speeds = SPEEDS.map((x, i) => btn(SPEED_LABEL[i], `speed-${x}`, () => on.speed(x)));
    const views = REPLAY_VIEWS.map((v) => btn(VIEW_LABEL[v], `view-${v}`, () => on.view(v)));
    this.track = h('input', {
      type: 'range',
      class: 'rb-replay-range',
      min: String(start),
      max: String(end),
      step: 'any',
      value: String(start),
      'aria-label': 'Time in the flight',
      onInput: (e: Event) => on.seek(Number((e.target as HTMLInputElement).value)),
    });
    const time = h('span', { class: 'rb-replay-time', 'aria-live': 'off' });
    const focus = h('span', { class: 'rb-replay-focus' });
    this.el = h(
      'div',
      { class: 'rb-replay', role: 'group', 'aria-label': 'Replay', dataset: { testid: 'replay-bar' } },
      h(
        'div',
        { class: 'rb-replay-row' },
        btn('−10 s', 'back', () => on.jump(-10)),
        play,
        btn('+10 s', 'forward', () => on.jump(10)),
        h('div', { class: 'rb-replay-track' }, this.track, this.markStrip(marks)),
        time,
      ),
      h(
        'div',
        { class: 'rb-replay-row' },
        h('div', { class: 'rb-replay-group', role: 'group', 'aria-label': 'Speed' }, ...speeds),
        h('div', { class: 'rb-replay-group', role: 'group', 'aria-label': 'Camera' }, ...views),
        h(
          'div',
          { class: 'rb-replay-group', role: 'group', 'aria-label': 'Aircraft' },
          btn('‹', 'prev', () => on.focus(-1)),
          focus,
          btn('›', 'next', () => on.focus(1)),
        ),
        btn('Photo mode', 'photo', () => on.photo()),
        btn('Leave replay', 'leave', () => on.leave()),
      ),
    );
    this.setTime = liveText(time);
    this.setFocus = liveText(focus);
    this.setPlaying = live((p: boolean) => {
      play.textContent = p ? 'Pause' : 'Play';
    });
    this.setSpeed = live((x: number) => SPEEDS.forEach((s, i) => speeds[i].setAttribute('aria-pressed', String(s === x))));
    this.setView = live((v: string) => REPLAY_VIEWS.forEach((x, i) => views[i].setAttribute('aria-pressed', String(x === v))));
    this.setTrack = live((t: number) => {
      // Not while the player drags it.
      if (document.activeElement !== this.track || !this.track.matches(':active')) this.track.value = String(t);
    });
  }

  update(s: BarState): void {
    this.setTime(`${clock(s.time - this.start)} / ${clock(this.end - this.start)}`);
    this.setFocus(s.focusName);
    this.setPlaying(s.playing);
    this.setSpeed(s.speed);
    this.setView(s.view);
    this.setTrack(Math.round(s.time * 10) / 10);
  }

  private markStrip(marks: readonly TapeMark[]): HTMLElement {
    const span = Math.max(1e-3, this.end - this.start);
    return h(
      'div',
      { class: 'rb-replay-marks', 'aria-hidden': 'true' },
      ...marks.map((m) =>
        h('span', { class: `rb-mark rb-mark-${m.kind}`, title: m.label, style: { left: `${((m.t - this.start) / span) * 100}%` } }),
      ),
    );
  }
}
