import { describe, expect, it } from 'vitest';
import type { Side } from '../core/types';
import { getAerodrome } from '../data/aerodromes';
import { sideOfFrontAt } from '../world/frontline';
import { planCareerMission } from './careerPlanners';
import { newCtx, PLAYER_FLIGHT_ID } from './missionBuilder';
import { dist, frontAnchor } from './placement';

type CareerMissionType = Parameters<typeof planCareerMission>[1];

/** The kind of a type's primary objective, and the player's task. */
const EXPECTED: Record<CareerMissionType, [string, string]> = {
  patrol: ['patrol-area', 'fighter-sweep'],
  'free-hunt': ['destroy-aircraft', 'fighter-sweep'],
  escort: ['protect-flight', 'escort'],
  intercept: ['destroy-aircraft', 'fighter-sweep'],
  'balloon-attack': ['destroy-balloons', 'balloon-attack'],
  'balloon-defense': ['protect-balloons', 'defend'],
  'ground-attack': ['destroy-ground', 'ground-attack'],
  'airfield-attack': ['destroy-ground', 'ground-attack'],
};
const TYPES = Object.keys(EXPECTED) as CareerMissionType[];

function plan(type: CareerMissionType, side: Side, date: string, baseId: string, seed: number) {
  const base = getAerodrome(baseId)!;
  const ctx = newCtx(seed, {
    date,
    side,
    nation: side === 'allied' ? 'britain' : 'germany',
    playerAircraft: side === 'allied' ? 'se5a' : 'albatros_dv',
    difficulty: 'pilot',
  });
  ctx.playerFlightSize = 3;
  return { ctx, base, plan: planCareerMission(ctx, type, base, frontAnchor(base, date, 0)) };
}

describe('career mission planners', () => {
  it.each(TYPES)('%s: lays out a mission of its type for either side', (type) => {
    for (const [side, baseId] of [
      ['allied', 'filescamp'],
      ['central', 'valenciennes'],
    ] as const) {
      for (let seed = 1; seed <= 12; seed++) {
        const { ctx, base, plan: p } = plan(type, side, '1917-10-01', baseId, seed);
        const at = `${side} ${seed}`;
        expect(p.type, at).toBe(type);
        expect(p.task, at).toBe(EXPECTED[type][1]);
        // The player starts over his own ground and ends by landing at his own field.
        expect(sideOfFrontAt(p.start.x, p.start.z, ctx.date), at).toBe(side);
        expect(p.waypoints.at(-1), at).toMatchObject({ action: 'land', label: base.name });
        const [primary, ...rest] = ctx.objectives;
        expect(primary, at).toMatchObject({ kind: EXPECTED[type][0], primary: true });
        expect(
          rest.every((o) => !o.primary),
          at,
        ).toBe(true);
        const known = new Set([...ctx.flights, ...ctx.balloons, ...ctx.groundTargets].map((t) => t.id));
        p.waypoints.forEach((_, i) => known.add(`${PLAYER_FLIGHT_ID}:${i}`));
        for (const o of ctx.objectives) for (const id of o.targetIds) expect(known.has(id), `${at} ${o.kind} ${id}`).toBe(true);
        // Allied and German flights alike come from the side their role says.
        for (const f of ctx.flights) expect(f.side, `${at} ${f.id}`).toBe(f.role === 'enemy' ? ctx.enemySide : side);
      }
    }
  });

  it('strafes the trenches when no enemy aerodrome is in reach', () => {
    // By the Armistice the lines have left the Allied fields 90 km behind.
    const { ctx, base, plan: p } = plan('airfield-attack', 'central', '1918-11-09', 'chievres', 1);
    const nearest = Math.min(...ctx.groundTargets.map((g) => dist(g, frontAnchor(base, ctx.date, 0))));
    expect(p.type).toBe('ground-attack');
    expect(p.title).toMatch(/^Infantry Support /);
    expect(nearest).toBeLessThan(5000);
    expect(ctx.groundTargets.some((g) => g.type === 'hangar')).toBe(false);
  });
});
