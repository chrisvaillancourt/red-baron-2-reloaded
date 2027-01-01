import { describe, expect, it } from 'vitest';
import type { Nation } from '../core/types';
import { AIRCRAFT } from '../data/aircraft';
import { createCampaignService, memoryStorage } from './index';
import { chargeNames } from './aiFlights';
import { aircraftPool } from './squadronUtil';

describe('early-war two-seaters', () => {
  it('every date from mid-1915 has a period recon type on each side, except the German gap before the C.III', () => {
    for (const date of ['1915-08-01', '1916-03-01', '1916-07-10', '1916-12-01', '1917-05-01', '1917-10-01', '1918-06-01']) {
      for (const side of ['allied', 'central'] as const) {
        const pool = aircraftPool(side, 'recon', date);
        const live = pool.every((id) => AIRCRAFT[id].introduced <= date && date <= AIRCRAFT[id].retired);
        if (side === 'central' && date < '1915-12-01') expect(pool).toEqual(['albatros_ciii']);
        else expect(live, `${side} ${date}: ${pool.join(',')}`).toBe(true);
      }
    }
    expect(aircraftPool('allied', 'recon', '1916-07-10').sort()).toEqual(['be2c', 'farman_f40', 'fe2b']);
    expect(aircraftPool('central', 'recon', '1916-07-10')).toEqual(['albatros_ciii']);
  });

  const cases: [Nation, string, string][] = [
    ['britain', '1916-07-10', 'rfc24'],
    ['france', '1916-07-10', 'spa3'],
    ['germany', '1916-03-01', 'ffa62'],
  ];

  it('career missions fly two-seaters in service on the date, and escorts guard their own nation', () => {
    const s = createCampaignService(memoryStorage());
    for (const [nation, date, squadronId] of cases) {
      const p = s.createPilot({ firstName: 'Test', lastName: nation, nation, startDate: date, squadronId, difficulty: 'pilot' });
      let twoSeaters = 0;
      for (let i = 0; i < 40; i++) {
        p.missionsFlown = i;
        const m = s.generateMission(p);
        for (const f of m.flights) {
          const spec = AIRCRAFT[f.aircraftId];
          if (spec.role === 'fighter' || f.role === 'player-flight') continue;
          twoSeaters++;
          expect(spec.introduced <= m.date && m.date <= spec.retired, `${nation}: ${f.aircraftId} on ${m.date}`).toBe(true);
          if (f.role === 'friendly' && nation === 'france') expect(f.aircraftId).toBe('farman_f40');
          if (f.role === 'friendly' && nation === 'britain') expect(['be2c', 'fe2b']).toContain(f.aircraftId);
          expect(m.briefing).not.toMatch(/R\.E\.8|Rumpler/);
        }
      }
      expect(twoSeaters, `${nation} saw two-seaters`).toBeGreaterThan(0);
    }
  });

  it('career bomber flights fly a bomb run over targets behind the enemy lines', () => {
    const s = createCampaignService(memoryStorage());
    const p = s.createPilot({
      firstName: 'Test',
      lastName: 'Bomb',
      nation: 'britain',
      startDate: '1917-09-15',
      squadronId: 'rfc56',
      difficulty: 'pilot',
    });
    let runs = 0;
    // Fixed careers, so a failure repeats. In the first four, the front bends through the target area.
    for (const [rngSeed, mission] of [
      [4751400, 3],
      [5907574, 14],
      [28571752, 3],
      [40149330, 6],
      [7919, 0],
      [7919, 1],
      [7919, 2],
      [7919, 3],
      [7919, 4],
      [7919, 5],
    ]) {
      p.rngSeed = rngSeed;
      p.missionsFlown = mission;
      const m = s.generateMission(p);
      for (const f of m.flights.filter((x) => x.task === 'bomb' && x.role !== 'player-flight')) {
        const wp = f.waypoints.find((w) => w.action === 'bomb');
        expect(wp, `${f.aircraftId} on ${m.date}: a bomb waypoint`).toBeDefined();
        const targets = m.groundTargets.filter((g) => wp!.targetIds?.includes(g.id));
        expect(targets.length).toBeGreaterThanOrEqual(3);
        for (const g of targets) {
          expect(g.side).not.toBe(f.side);
          expect(Math.hypot(g.x - wp!.x, g.z - wp!.z)).toBeLessThan(250);
        }
        runs++;
      }
    }
    expect(runs, 'bomber flights seen').toBeGreaterThanOrEqual(4);
  });

  it('names period types in briefings', () => {
    expect(chargeNames('farman_f40', '1916-07-10')).toEqual({ plural: 'F.40s', long: 'Farman F.40 machines', inService: true });
    expect(chargeNames('be2c', '1916-07-10').plural).toBe('B.E.2cs');
  });
});
