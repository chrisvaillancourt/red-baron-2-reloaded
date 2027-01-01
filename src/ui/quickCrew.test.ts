import { describe, expect, it } from 'vitest';
import { buildQuickMission } from '../campaign/quickMission';
import { AIRCRAFT } from '../data/aircraft';
import { QUICK_DEFAULTS } from '../data/quickDefaults';
import { quickPlayerAircraft, sanitizeQuickOptions } from './quickCrew';

const me = (m: ReturnType<typeof buildQuickMission>) =>
  m.flights.flatMap((f) => f.members.map((x) => ({ f, x }))).find((e) => e.x.isPlayer)!;

describe('quick mission crew options', () => {
  it('offers bomb carriers for a raid and flyable types for everything else', () => {
    const raid = quickPlayerAircraft('bombing');
    expect(raid.map((s) => s.id)).toContain('dh4');
    expect(raid.every((s) => !!s.bombs?.length)).toBe(true);
    const fight = quickPlayerAircraft('dogfight');
    expect(fight.every((s) => s.flyable)).toBe(true);
  });

  it('does not bypass player availability for a bomb-carrying aircraft', () => {
    const spec = AIRCRAFT.dh4;
    const flyable = spec.flyable;
    try {
      spec.flyable = false;
      for (const type of ['bombing', 'dogfight'] as const) {
        expect(quickPlayerAircraft(type).map((s) => s.id)).not.toContain(spec.id);
      }
    } finally {
      spec.flyable = flyable;
    }
  });

  it('selects a suitable raid aircraft, preserves a valid aircraft and seat, and removes missing seats', () => {
    expect(sanitizeQuickOptions({ ...QUICK_DEFAULTS, type: 'bombing' }).playerAircraft).toBe('dh4');
    // Of the player's side and nearest his type's service: a Fokker D.VII pilot gets a German bomber of 1917-18.
    const german = AIRCRAFT[sanitizeQuickOptions({ ...QUICK_DEFAULTS, playerAircraft: 'fokker_dvii', type: 'bombing' }).playerAircraft];
    expect(german.nation).toBe('germany');
    expect(german.introduced >= '1917-01-01').toBe(true);
    // A Nieuport 11 pilot (1916) gets the Voisin of his day, not a 1917 type.
    expect(AIRCRAFT[sanitizeQuickOptions({ ...QUICK_DEFAULTS, playerAircraft: 'nieuport_11', type: 'bombing' }).playerAircraft].id).toBe(
      'voisin_iii',
    );
    const back = sanitizeQuickOptions({ ...QUICK_DEFAULTS, playerAircraft: 'dh4', playerStation: 'observer', type: 'dogfight' });
    expect(back.playerAircraft).toBe('dh4');
    expect(back.playerStation).toBe('observer');
    expect(
      sanitizeQuickOptions({ ...QUICK_DEFAULTS, type: 'bombing', playerAircraft: 'dh4', playerStation: 'observer' }).playerStation,
    ).toBe('observer');
    expect(sanitizeQuickOptions({ ...QUICK_DEFAULTS, playerStation: 'observer' }).playerStation).toBeUndefined(); // a Camel
    expect(sanitizeQuickOptions({ ...QUICK_DEFAULTS, playerAircraft: 'bristol_f2b', playerStation: 'observer' }).playerStation).toBe(
      'observer',
    );
  });

  it('the builder puts the player at the chosen seat, leaving the pilot seat unmarked', () => {
    const o = { ...QUICK_DEFAULTS, playerAircraft: 'bristol_f2b' as const };
    expect(me(buildQuickMission({ ...o, playerStation: 'observer' }, 1)).x.station).toBe('observer');
    expect(me(buildQuickMission({ ...o, playerStation: 'pilot' }, 1)).x.station).toBeUndefined();
  });

  it('the builder makes the raid: task bomb, a bomb waypoint over targets, the seat kept', () => {
    const m = buildQuickMission(sanitizeQuickOptions({ ...QUICK_DEFAULTS, type: 'bombing', playerStation: 'observer' }), 7);
    const { f, x } = me(m);
    expect(m.type).toBe('bombing');
    expect(f.task).toBe('bomb');
    expect(f.waypoints.some((w) => w.action === 'bomb' && !!w.targetIds?.length)).toBe(true);
    expect(m.groundTargets.length).toBeGreaterThan(0);
    expect(x.station).toBe('observer');
  });
});
