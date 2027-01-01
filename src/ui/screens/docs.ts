import type { ScreenFactory } from '../context';
import { artBackground, h } from '../dom';
import { ACTION_GROUPS, ACTIONS, codeLabel } from '../bindings';
import { screenShell, withHints } from '../components';
import { showFlyingSchool } from '../flyingSchool';
import { PAD_PROMPTS, stickPrompts } from '../../game/flightPrompts';
import { stickButtons } from '../../game/stickButtons';
import { REPLAY_KEYS } from '../../game/replay/replayKeys';

/** The first key bound to an action, as the Manual prints it. */
const keyOf = (b: Record<string, string[]>, action: string) => (b[action]?.[0] ? codeLabel(b[action][0]) : 'unbound');

const BG = artBackground('art/briefing-desk.jpg', 'radial-gradient(ellipse at 50% 30%, #4a3421, #150e08 80%)');

const tactics = (key: (action: string) => string): [string, string][] => [
  ['Height is life', 'The pilot above chooses when to fight. Climb before you reach the lines, and dive on your foe out of the sun.'],
  ['Get close', 'Guns converge at about 150 metres. Hold fire until the enemy fills the ring — most kills are made from under 100.'],
  ['Short bursts', `Long bursts overheat the gun and invite a jam. If a gun jams, hammer the breech (${key('clearJam')}) until it clears.`],
  [
    'Watch your tail',
    `Use padlock view (${key('viewPadlock')}) to keep an enemy in sight while you manoeuvre. Check behind you (${key('lookBack')}) often.`,
  ],
  [
    'Know your machine',
    'A Camel turns right like nothing else, a SPAD dives away from anything, an Albatros must not be dived too steeply.',
  ],
  ['Balloons', 'Observation balloons are ringed with anti-aircraft guns. Come in fast and low, fire, and leave.'],
  [
    'Getting home',
    `Land at your aerodrome or, when no enemy is near and you are over friendly ground, end the flight (${key('endFlight')}).`,
  ],
  [
    'The gunner',
    `In a two-seater, ${key('stationNext')} takes you back to the observer's gun while your pilot flies on. Lead a crossing target by the outer ring of the sight. The dashed line is the edge of your field of fire: the tail, wings and propeller are inside it. ${key('stationPilot')} gives you the controls back.`,
  ],
  [
    'The bomb aimer',
    `${key('viewBombsight')} takes the bomb aimer's seat and looks down the sight line to where a bomb would fall. Your pilot flies the route; the cue counts down the run-in and calls left or right. Release (${key('releaseBomb')}) as the target meets the mark on the wire.`,
  ],
];

export const controlsScreen: ScreenFactory = (ctx) => {
  const shell = screenShell({
    id: 'controls',
    title: 'Flying Manual',
    kicker: 'Controls & tactics',
    background: BG,
    onBack: () => ctx.router.back(),
  });
  const s = ctx.settings();
  const b = s.controls.keyBindings;
  const touch = window.matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  const touchActionLabels: Record<string, string> = {
    clearJam: 'Menu → Clear gun jam',
    viewPadlock: 'Menu → Padlock view',
    lookBack: 'Look pad',
    endFlight: 'Menu → End flight',
    stationNext: 'Menu → Next crew station',
    stationPilot: 'Menu → Pilot station',
    viewBombsight: 'Menu → Bombsight',
    releaseBomb: 'Menu → Release bomb',
  };
  const padHeading = s.controls.gamepadEnabled
    ? 'Enabled standard-mapped controller controls (when a recognized standard controller is connected)'
    : 'Standard-mapped controller controls (enable Gamepad in Options to use these when a recognized standard controller is connected)';
  const paper = h(
    'article',
    { class: 'doc-paper paper' },
    h('h2', null, 'Notes for pilots'),
    h(
      'p',
      { class: 'typed muted' },
      'Current key assignments. Change them under Options → Keys. Text entry, names, custom seeds and key capture use the keyboard. Native selects and ranges can be adjusted with a controller when its standard-mapped controls are enabled. ',
      h('button', { class: 'btn small', onClick: () => void showFlyingSchool(ctx) }, 'Flying School primer'),
    ),
    ctx.services.defense &&
      h(
        'p',
        { class: 'typed muted' },
        'Serving the airfield battery? ',
        h(
          'button',
          { class: 'btn small', dataset: { action: 'gunner-guide' }, onClick: () => ctx.router.push('gunner-guide') },
          'Gunner’s Guide',
        ),
      ),
    h('h3', null, 'Touch controls'),
    h(
      'p',
      { class: 'typed muted' },
      'Touch controls appear for a coarse pointer or touch-capable screen; no phone model is assumed. Use Touch controls / Hide touch controls to choose. The Menu button stays available when the decorative HUD is hidden.',
    ),
    h(
      'div',
      { class: 'key-grid' },
      ...[
        [
          'Stick / aim',
          'Move from the centre to pitch and bank; down pulls back, up pushes forward. At a gun, up raises the aim. Release to centre.',
        ],
        ['Rudder left / right', 'Hold for rudder; simultaneous opposite holds cancel out.'],
        ['Look', 'Hold away from the centre to look around; release to stop turning your head.'],
        ['Fire / Blip', 'Hold Fire for a burst; hold Blip to cut rotary ignition.'],
        ['Throttle slider', 'Set engine power; the displayed percentage follows the flight state.'],
        ['Menu', 'Opens the flight action sheet. Choose an action or return to flight; pause and action cards own input while open.'],
        ['Return to flight', 'Closes the action sheet without a command, or returns from a pause, map or crew dialog.'],
      ].map(([label, description]) => h('div', { class: 'k' }, h('span', null, description), h('strong', null, label))),
    ),
    h(
      'p',
      { class: 'typed muted' },
      'At a gun or bombsight your AI pilot flies. Use Menu → Pilot station to take the controls back. Opening a dialog, changing stations, rotating the screen or leaving the app releases held touch gestures; lift your fingers before starting again. Menus and the action sheet scroll normally.',
    ),
    h('h3', null, 'Keyboard assignments'),
    ...ACTION_GROUPS.flatMap((g) => [
      h('h3', null, g),
      h(
        'div',
        { class: 'key-grid' },
        ...ACTIONS.filter((a) => a.group === g).map((a) =>
          h(
            'div',
            { class: 'k' },
            h('span', null, a.label),
            h('span', null, ...(b[a.id] ?? []).flatMap((c, i) => [i ? ' / ' : '', h('kbd', null, codeLabel(c))])),
          ),
        ),
      ),
    ]),
    // Mirrors src/game/padMapping.ts (standard gamepad mapping); keep the two in step.
    h('h3', null, 'Mouse'),
    h(
      'div',
      { class: 'key-grid' },
      ...[
        ['Move mouse', 'Mouse-aim: point, and the aeroplane follows'],
        ['Left button', 'Fire guns'],
        ['Right button (hold)', 'Look around'],
        ['Wheel', 'Throttle'],
      ].map(([k, v]) => h('div', { class: 'k' }, h('span', null, v), h('kbd', null, k))),
    ),
    h('h3', null, padHeading),
    h(
      'div',
      { class: 'key-grid' },
      // Built from the prompt table that flightPrompts.test.ts checks against readGamepad.
      ...PAD_PROMPTS.map((p) => [p.glyph, p.doc]).map(([k, v]) => h('div', { class: 'k' }, h('span', null, v), h('kbd', null, k))),
    ),
    h(
      'p',
      { class: 'typed muted' },
      'In the gunner’s seat, LB / RB change crew station and B returns to the pilot; LS aims, RT fires, and A clears a jam. In bombsight view, X is not target selection: hold X to release a bomb. These are standard-mapped controls, not a promise that every aircraft or sortie carries bombs or has a gunner.',
    ),
    h(
      'p',
      { class: 'typed muted' },
      'Menu pauses the flight. On the pause card, B resumes and Flight actions lists the other commands; on that card B returns to pause, and choosing an action resumes the flight with it. B cancels a confirmation. View / Back opens and closes the map, and B also closes it.',
    ),
    h(
      'p',
      { class: 'typed muted' },
      'Controls outside this list are on the pause card’s Flight actions. Text fields, names, custom seeds and key-binding capture use the keyboard; controller navigation can adjust native selects and ranges. Keyboard bindings remain the assignments shown above; controller labels do not imply pad remapping.',
    ),
    h('h3', null, 'Replay and photo mode'),
    h(
      'p',
      { class: 'typed muted' },
      'Watch the flight on the debrief plays it again; Photo mode on the pause card or the replay stops the picture for a photograph, and Save picture downloads it. From a flight the camera stays near your own aircraft.',
    ),
    h('div', { class: 'key-grid' }, ...REPLAY_KEYS.map(([k, v]) => h('div', { class: 'k' }, h('span', null, v), h('kbd', null, k)))),
    h('h3', null, 'Joystick: Logitech Extreme 3D'),
    h(
      'div',
      { class: 'key-grid' },
      // Built from the prompt table that flightPrompts.test.ts checks against readFlightStick.
      ...stickPrompts(stickButtons(s.controls)).map((p) => h('div', { class: 'k' }, h('span', null, p.doc), h('kbd', null, p.glyph))),
    ),
    h(
      'p',
      { class: 'typed muted' },
      'Numbers are the ones printed on the stick; change what they do under Options → Joystick. On the pause card the stick moves, the trigger selects and 2 goes back. Press any button on it once so the browser reports it. The joystick works in flight, not in the menus or Airfield Defense. Chrome and other Chromium browsers read every control; Safari and Firefox do not report the throttle lever, so use the keys or the wheel there.',
    ),
    h(
      'p',
      { class: 'typed muted' },
      'Let go of the stick for a moment as a flight starts: the game learns where it rests. If your machine drifts with your hand off it, pause, resume, and keep your hand off it for three seconds. Once you move the stick it has the controls and the mouse only looks around, with the right button held; click the left button to fly by mouse again.',
    ),
    h('h3', null, 'At a gun or the bombsight'),
    h('p', { class: 'typed muted' }, 'Your pilot flies while you work a gun or the bombsight; the throttle and flight keys are his.'),
    h(
      'div',
      { class: 'key-grid' },
      ...[
        ['Move mouse', 'Swing the gun'],
        [
          `${keyOf(b, 'pitchUp')} ${keyOf(b, 'pitchDown')} ${keyOf(b, 'rollLeft')} ${keyOf(b, 'rollRight')} / left stick`,
          'Swing the gun: up, down, left, right',
        ],
        [`Left button / ${keyOf(b, 'fire')} / RT`, 'Fire the gun'],
        [`${keyOf(b, 'clearJam')} / A`, 'Hammer a jam (drums change by themselves)'],
        ['Right button (hold) and drag', 'Look away from the gun, until it swings'],
        [keyOf(b, 'viewCockpit'), 'Look back along the gun'],
        [
          `${keyOf(b, 'releaseBomb')} / hold X in bombsight view`,
          'Release a bomb from the bombsight; X is not a pilot target command in this view',
        ],
      ].map(([k, v]) => h('div', { class: 'k' }, h('span', null, v), h('kbd', null, k))),
    ),
    h('h3', null, 'Tactics'),
    ...tactics((a) => (touch ? (touchActionLabels[a] ?? keyOf(b, a)) : keyOf(b, a))).map(([t, d]) =>
      h('p', null, h('strong', { class: 'engraved' }, t, '. '), d),
    ),
  );
  shell.content.append(paper);
  withHints(shell);
  paper.tabIndex = 0;
  paper.setAttribute('data-autofocus', '');
  return { el: shell.el, music: 'menu' };
};

export const creditsScreen: ScreenFactory = (ctx) => {
  const shell = screenShell({ id: 'credits', title: 'Credits', background: BG, onBack: () => ctx.router.back() });
  const role = (r: string, ...names: string[]) => [h('div', { class: 'role' }, r), ...names.map((n) => h('div', null, n))];
  const paper = h(
    'article',
    { class: 'doc-paper paper credits' },
    h('h2', null, 'Red Baron II: Reloaded'),
    h('p', { class: 'muted' }, 'A non-commercial fan rebuild of Dynamix’s Red Baron II (1997).'),
    ...role('Built by', 'Claude agents, directed by Chris Vaillancourt'),
    ...role('Engine', 'TypeScript · Three.js · Vite'),
    ...role('Aircraft', 'Parametric models generated in Blender from historical specifications'),
    ...role('Sound & music', 'Synthesised live in the Web Audio API'),
    ...role('Historical sources', 'Standard aircraft performance references; the published victory lists of the aces'),
    h(
      'p',
      { class: 'muted', style: 'margin-top:2em;font-size:.8em' },
      'No original Dynamix or Sierra assets or code are used. “Red Baron” is in the title only to refer to the original game.',
    ),
  );
  paper.tabIndex = 0;
  paper.setAttribute('data-autofocus', '');
  shell.content.append(paper);
  withHints(shell);
  return { el: shell.el, music: 'menu' };
};
