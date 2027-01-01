import { composeLivery } from '../../data/liveries';
import type { QuickMissionOptions } from '../../core/campaignTypes';
import type { AircraftId, AircraftSpec, SkillLevel } from '../../core/types';
import { AIRCRAFT, AIRCRAFT_LIST, servedTogether } from '../../data/aircraft';
import { crewStations } from '../../data/crew';
import { quickPlayerAircraft, sanitizeQuickOptions } from '../quickCrew';
import { QUICK_DEFAULTS } from '../../data/quickDefaults';
import type { ScreenFactory } from '../context';
import { artBackground, h, setChildren, svg } from '../dom';
import { formatAltitude, resolveUnits } from '../format';
import { getUiCatalog } from '../catalog';
import { insigniaFor, nationalInsignia } from '../insignia';
import { rangeInput, roveTabStop, screenShell, segmented, withHints } from '../components';
import { specSheet } from '../aircraftCards';
import { SKILL_LABEL } from '../labels';

const STORE = 'rb2r.quick.v1';
const SKILLS: SkillLevel[] = ['novice', 'regular', 'veteran', 'ace'];

const sideOf = (s: AircraftSpec) => (s.nation === 'germany' ? 'central' : 'allied');

// First-visit setup, shared with the soaks (src/data/quickDefaults.ts).
const defaults = (): QuickMissionOptions => ({ ...QUICK_DEFAULTS });

function load(): QuickMissionOptions {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) {
      const o = { ...defaults(), ...(JSON.parse(raw) as Partial<QuickMissionOptions>) };
      if (AIRCRAFT[o.playerAircraft] && AIRCRAFT[o.enemyAircraft]) return sanitizeQuickOptions(o);
    }
  } catch {
    /* ignore */
  }
  return defaults();
}

function aircraftSelect(list: AircraftSpec[], value: AircraftId, onChange: (id: AircraftId) => void, label: string): HTMLSelectElement {
  const sel = h('select', {
    class: 'input',
    'aria-label': label,
    onChange: (e: Event) => onChange((e.target as HTMLSelectElement).value as AircraftId),
  });
  const groups: [string, AircraftSpec[]][] = [
    ['Central Powers', list.filter((s) => sideOf(s) === 'central')],
    ['Allies', list.filter((s) => sideOf(s) === 'allied')],
  ];
  for (const [g, specs] of groups) {
    if (!specs.length) continue;
    const og = h('optgroup', { label: g });
    for (const s of specs) og.append(h('option', { value: s.id }, `${s.name} (${s.introduced.slice(0, 4)})`));
    sel.append(og);
  }
  sel.value = value;
  return sel;
}

export const quickScreen: ScreenFactory = (ctx) => {
  const o = load();
  const save = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify(o));
    } catch {
      /* ignore */
    }
  };

  const shell = screenShell({
    id: 'quick',
    title: 'Quick Mission',
    kicker: 'Instant action',
    background: artBackground('art/debrief-sky.jpg', 'radial-gradient(ellipse at 50% 20%, #56402a, #150e08 80%)'),
    onBack: () => ctx.router.back(),
  });

  const units = () => resolveUnits(ctx.settings().units, AIRCRAFT[o.playerAircraft].nation);

  // --- Seat picker: the stations of a multi-crew type (hidden for a single-seater).
  const seatField = h('div', { class: 'field' });
  const renderSeat = () => {
    const stations = crewStations(AIRCRAFT[o.playerAircraft]);
    if (o.playerStation && !stations.some((s) => s.id === o.playerStation)) delete o.playerStation;
    seatField.hidden = stations.length < 2;
    if (seatField.hidden) return setChildren(seatField);
    setChildren(
      seatField,
      h('span', { class: 'field-label' }, 'Your seat'),
      segmented(
        stations.map((s) => ({ value: s.id, label: s.label })),
        o.playerStation ?? 'pilot',
        (v) => {
          if (v === 'pilot') delete o.playerStation;
          else o.playerStation = v;
          save();
        },
      ),
    );
  };

  // --- Player column
  const playerHead = h('h3');
  const playerSpec = h('div');
  const renderPlayer = () => {
    const s = AIRCRAFT[o.playerAircraft];
    setChildren(playerHead, svg(nationalInsignia(insigniaFor(s.nation, s.introduced), 28)), 'Your flight');
    setChildren(playerSpec, specSheet(s, units(), composeLivery({ aircraftId: s.id, nation: s.nation, date: s.introduced })));
  };
  // The aircraft list follows the mission type: a raid offers the bomb carriers (quickCrew.ts).
  const playerSelHost = h('div', { class: 'field' });
  const onPlayerAircraft = (id: AircraftId) => {
    const wasSide = sideOf(AIRCRAFT[o.playerAircraft]);
    o.playerAircraft = id;
    if (sideOf(AIRCRAFT[id]) !== wasSide) {
      // Pick a contemporary enemy from the other side.
      const mine = AIRCRAFT[id];
      const foes = AIRCRAFT_LIST.filter((s) => sideOf(s) !== sideOf(mine) && s.role === 'fighter');
      foes.sort(
        (a, b) =>
          Math.abs(Date.parse(a.introduced) - Date.parse(mine.introduced)) -
          Math.abs(Date.parse(b.introduced) - Date.parse(mine.introduced)),
      );
      o.enemyAircraft = foes[0]?.id ?? o.enemyAircraft;
      o.enemyAceId = undefined;
      rebuildEnemySelect();
    }
    renderPlayer();
    renderEnemy();
    renderSeat();
    save();
  };
  function rebuildPlayerSelect(): void {
    const sel = aircraftSelect(quickPlayerAircraft(o.type), o.playerAircraft, onPlayerAircraft, 'Your aircraft');
    sel.setAttribute('data-autofocus', '');
    setChildren(playerSelHost, h('label', null, 'Aircraft'), sel);
  }
  rebuildPlayerSelect();

  const countSeg = (value: number, max: number, min: number, onChange: (n: number) => void) =>
    segmented(
      Array.from({ length: max - min + 1 }, (_, i) => ({ value: String(i + min), label: String(i + min) })),
      String(value),
      (v) => (onChange(Number(v)), save()),
    );
  const skillSeg = (value: SkillLevel, onChange: (s: SkillLevel) => void) =>
    segmented(
      SKILLS.map((s) => ({ value: s, label: SKILL_LABEL[s] })),
      value,
      (v) => (onChange(v), save()),
    );

  const playerCol = h(
    'div',
    { class: 'paper tilt-l' },
    playerHead,
    playerSelHost,
    seatField,
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Wingmen'),
      countSeg(o.wingmen, 3, 0, (n) => (o.wingmen = n)),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Wingman skill'),
      skillSeg(o.wingmanSkill, (s) => (o.wingmanSkill = s)),
    ),
    playerSpec,
  );

  const acePick = h('div', { class: 'ace-pick' });
  const anachronism = h('p', { class: 'quick-note', role: 'status' }, 'These machines never met in service; the flight is dated by yours.');

  // --- Mission column
  const altVal = h('span', { class: 'typed' });
  const paintAlt = () => (altVal.textContent = formatAltitude(o.altitudeM, units().system));
  const cloudVal = h('span', { class: 'typed' });
  const paintCloud = () =>
    (cloudVal.textContent =
      o.cloudCover < 0.15 ? 'Clear' : o.cloudCover < 0.45 ? 'Scattered' : o.cloudCover < 0.75 ? 'Broken' : 'Overcast');
  paintAlt();
  paintCloud();
  // Bombing raids only: fighters escorting the player's flight.
  const escortField = h(
    'div',
    { class: 'field' },
    h('span', { class: 'field-label' }, 'Escort fighters'),
    countSeg(o.escortCount ?? 0, 4, 0, (n) => (o.escortCount = n)),
  );
  escortField.hidden = o.type !== 'bombing';
  const missionCol = h(
    'div',
    { class: 'paper' },
    h('h3', null, 'The engagement'),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Mission'),
      segmented(
        [
          { value: 'dogfight', label: 'Dogfight' },
          { value: 'intercept', label: 'Intercept' },
          { value: 'escort', label: 'Escort' },
          { value: 'balloon-attack', label: 'Balloons' },
          { value: 'ground-attack', label: 'Strafe' },
          { value: 'bombing', label: 'Bombing raid' },
        ],
        o.type,
        (v) => {
          o.type = v;
          escortField.hidden = v !== 'bombing';
          // Keep the aircraft and seat when offered; a raid additionally requires bombs.
          const fixed = sanitizeQuickOptions(o);
          if (fixed.playerAircraft !== o.playerAircraft) onPlayerAircraft(fixed.playerAircraft);
          rebuildPlayerSelect();
          save();
        },
      ),
    ),
    escortField,
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Starting position'),
      segmented(
        [
          { value: 'head-on', label: 'Head-on' },
          { value: 'advantage', label: 'Advantage' },
          { value: 'disadvantage', label: 'Bounced' },
          { value: 'random', label: 'Random' },
        ],
        o.startPosition,
        (v) => ((o.startPosition = v), save()),
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'row', style: 'justify-content:space-between' }, h('span', { class: 'field-label' }, 'Altitude'), altVal),
      rangeInput({
        min: 300,
        max: 5500,
        step: 100,
        value: o.altitudeM,
        label: 'Altitude',
        onInput: (v) => ((o.altitudeM = v), paintAlt(), save()),
      }),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Time of day'),
      segmented(
        [
          { value: 'dawn', label: 'Dawn' },
          { value: 'morning', label: 'Morning' },
          { value: 'midday', label: 'Noon' },
          { value: 'afternoon', label: 'Afternoon' },
          { value: 'dusk', label: 'Dusk' },
        ],
        o.timeOfDay,
        (v) => ((o.timeOfDay = v), save()),
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'row', style: 'justify-content:space-between' }, h('span', { class: 'field-label' }, 'Cloud'), cloudVal),
      rangeInput({
        min: 0,
        max: 1,
        step: 0.05,
        value: o.cloudCover,
        label: 'Cloud cover',
        onInput: (v) => ((o.cloudCover = v), paintCloud(), save()),
      }),
    ),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Face a famous ace (leads the enemy flight)'), acePick),
  );

  // --- Enemy column
  const enemyHead = h('h3');
  const enemySelHost = h('div', { class: 'field' });
  const enemySpec = h('div');
  function rebuildEnemySelect(): void {
    const mySide = sideOf(AIRCRAFT[o.playerAircraft]);
    const foes = AIRCRAFT_LIST.filter((s) => sideOf(s) !== mySide);
    if (!foes.some((f) => f.id === o.enemyAircraft)) o.enemyAircraft = foes[0].id;
    setChildren(
      enemySelHost,
      h('label', null, 'Enemy aircraft'),
      aircraftSelect(foes, o.enemyAircraft, (id) => ((o.enemyAircraft = id), renderEnemy(), save()), 'Enemy aircraft'),
    );
  }
  function renderEnemy(): void {
    const s = AIRCRAFT[o.enemyAircraft];
    // The mission is dated by the shared service window, or by the player's type if there is none.
    anachronism.hidden = servedTogether(AIRCRAFT[o.playerAircraft], s);
    setChildren(enemyHead, svg(nationalInsignia(insigniaFor(s.nation, s.introduced), 28)), 'The enemy');
    setChildren(
      enemySpec,
      specSheet(s, units(), composeLivery({ aircraftId: s.id, nation: s.nation, date: s.introduced, aceId: o.enemyAceId })),
    );
    const enemyGerman = s.nation === 'germany';
    const aces = getUiCatalog().aces.filter((a) => (a.nation === 'germany') === enemyGerman);
    // The list is rebuilt on every pick; keep keyboard focus on the chosen entry.
    const hadFocus = acePick.contains(document.activeElement);
    const choices = [
      h(
        'button',
        {
          type: 'button',
          class: 'choice',
          'aria-pressed': String(!o.enemyAceId),
          onClick: () => ((o.enemyAceId = undefined), renderEnemy(), save()),
        },
        h('span', null, 'No named ace'),
        h('span', { class: 'muted' }, ''),
      ),
      ...aces.map((a) =>
        h(
          'button',
          {
            type: 'button',
            class: 'choice',
            'aria-pressed': String(o.enemyAceId === a.id),
            onClick: () => ((o.enemyAceId = a.id), renderEnemy(), save()),
          },
          h('span', null, a.name),
          h('span', { class: 'muted typed' }, `${a.victories} victories`),
        ),
      ),
    ];
    const current = o.enemyAceId ? aces.findIndex((a) => a.id === o.enemyAceId) + 1 : 0;
    roveTabStop(choices, current);
    setChildren(acePick, ...choices);
    if (hadFocus) choices[Math.max(0, current)].focus({ preventScroll: true });
  }
  rebuildEnemySelect();
  const enemyCol = h(
    'div',
    { class: 'paper tilt-r' },
    enemyHead,
    enemySelHost,
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Number of enemies'),
      countSeg(o.enemyCount, 8, 1, (n) => (o.enemyCount = n)),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'field-label' }, 'Enemy skill'),
      skillSeg(o.enemySkill, (s) => (o.enemySkill = s)),
    ),
    enemySpec,
  );

  renderPlayer();
  renderEnemy();
  renderSeat();

  const fly = h(
    'button',
    {
      class: 'btn light primary big',
      onClick: () => {
        try {
          const mission = ctx.services.campaign.buildQuickMission({ ...o });
          // The options ride along to the debrief for the flight report.
          ctx.router.push('briefing', { mission, quickOptions: { ...o } });
        } catch (e) {
          console.error('[ui] buildQuickMission failed', e);
          ctx.toast('Could not build that mission.');
        }
      },
    },
    'To the briefing →',
  );

  shell.content.append(h('div', { class: 'quick' }, playerCol, missionCol, enemyCol), h('div', { class: 'quick-foot' }, anachronism, fly));
  withHints(shell);
  return { el: shell.el, music: 'menu' };
};
