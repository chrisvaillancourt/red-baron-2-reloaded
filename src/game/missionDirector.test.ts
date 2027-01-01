import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createEventBus } from '../core/events';
import { DEFAULT_SETTINGS } from '../core/settings';
import type { MissionDefinition } from '../core/types';
import { getAerodrome } from '../data/aerodromes';
import { sideOfFrontAt } from '../world/frontline';
import { terrainHeightAt } from '../world/terrain';
import { recordBomb } from '../sim/bombs';
import { clockPosition, MissionDirector } from './missionDirector';
import { stubBuildQuickMission } from './stubs/campaign';
import { stubCreateFlightEnvironment, stubSim } from './stubs/sim';
import { buildWorld } from './world';

function setup(mutate?: (m: MissionDefinition) => void, onRecall?: () => void) {
  const mission = stubBuildQuickMission({
    playerAircraft: 'sopwith_camel',
    enemyAircraft: 'albatros_dv',
    enemyCount: 2,
    wingmen: 1,
    enemySkill: 'regular',
    wingmanSkill: 'regular',
    altitudeM: 1500,
    startPosition: 'head-on',
    timeOfDay: 'morning',
    cloudCover: 0,
    type: 'dogfight',
  });
  mission.balloons.push({ id: 'b1', side: 'central', x: 6000, z: 0, altitude: 800 });
  mission.groundTargets.push({ id: 'g1', type: 'truck', side: 'central', x: 5000, z: 500, heading: 0 });
  mutate?.(mission);
  const env = stubCreateFlightEnvironment(terrainHeightAt, mission.weather);
  const world = buildWorld({ mission, modules: { sim: stubSim, sideOfFrontAt }, env, realism: DEFAULT_SETTINGS.realism });
  const bus = createEventBus();
  const radio: string[] = [];
  const director = new MissionDirector(world, bus, (_f, t) => radio.push(t), { crashEndDelay: 1, landedEndDelay: 0.5, onRecall });
  const player = world.player!;
  const wingman = world.flightMembers.get('player')![1];
  const enemies = world.flightMembers.get('enemy')!;
  return { mission, world, bus, director, player, wingman, enemies, radio };
}

function kill(
  bus: ReturnType<typeof createEventBus>,
  victimId: number,
  killerId: number,
  pos: Vector3,
  world: ReturnType<typeof setup>['world'],
) {
  const v = world.getEntity(victimId);
  if (v?.kind === 'aircraft') v.outcome = 'shot-down';
  bus.emit({ type: 'aircraft-destroyed', victimId, killerId, outcome: 'shot-down', position: pos });
}

describe('MissionDirector', () => {
  it('credits the player with a witnessed claim when a wingman is near', () => {
    const t = setup();
    const e = t.enemies[0];
    t.wingman.state.position.copy(e.state.position).add(new Vector3(500, 0, 0));
    kill(t.bus, e.id, t.player.id, e.state.position.clone(), t.world);
    expect(t.director.claims).toHaveLength(1);
    expect(t.director.claims[0]).toMatchObject({ victimAircraftId: 'albatros_dv', witnessed: true, shared: false, victimSide: 'central' });
  });

  it('marks unwitnessed claims deep over enemy lines and shared kills', () => {
    const t = setup();
    const e = t.enemies[0];
    const pos = new Vector3(20000, 1500, 0); // well east of the line
    e.state.position.copy(pos);
    t.wingman.state.position.set(-20000, 1500, 0);
    t.bus.emit({ type: 'bullet-hit', targetId: e.id, shooterId: t.wingman.id, position: pos, zone: 'engine' });
    kill(t.bus, e.id, t.player.id, pos, t.world);
    expect(t.director.claims[0]).toMatchObject({ witnessed: false, shared: true });
  });

  it('completes destroy-aircraft objectives and reports success', () => {
    const t = setup();
    for (const e of t.enemies) kill(t.bus, e.id, t.player.id, e.state.position.clone(), t.world);
    t.director.update(0.01);
    expect(t.director.completedObjectives.has('kill')).toBe(true);
    t.director.requestEndFlight();
    const r = t.director.buildResult();
    expect(r.missionSuccess).toBe(true);
    expect(r.enemyLosses).toBe(2);
    expect(r.claims).toHaveLength(2);
    expect(r.objectives.find((o) => o.id === 'live')!.completed).toBe(true);
  });

  it('records wingman victories separately', () => {
    const t = setup();
    kill(t.bus, t.enemies[0].id, t.wingman.id, t.enemies[0].state.position.clone(), t.world);
    const r = t.director.buildResult();
    expect(r.claims).toHaveLength(0);
    expect(r.wingmanClaims).toEqual([{ pilotName: t.wingman.callsign, count: 1 }]);
  });

  it('refuses end-flight with enemies near or over enemy lines', () => {
    const t = setup();
    t.enemies[0].state.position.copy(t.player.state.position).add(new Vector3(1000, 0, 0));
    expect(t.director.canEndFlight().ok).toBe(false);
    for (const e of t.enemies) e.outcome = 'shot-down';
    t.player.state.position.set(15000, 1500, 0);
    expect(t.director.canEndFlight()).toMatchObject({ ok: false });
    t.player.state.position.set(-15000, 1500, 0);
    expect(t.director.requestEndFlight()).toBe(true);
    expect(t.director.ended).toBe(true);
    expect(t.director.buildResult()).toMatchObject({ endedByPlayer: true, playerFate: 'returned', playerOutcome: 'in-flight' });
  });

  it('maps player fates', () => {
    let t = setup();
    t.player.damage.pilotKilled = true;
    t.player.outcome = 'pilot-killed';
    expect(t.director.playerFate()).toBe('killed');

    t = setup();
    t.player.outcome = 'landed-enemy';
    expect(t.director.playerFate()).toBe('captured');

    t = setup();
    const home = getAerodrome(t.mission.homeAerodromeId)!;
    t.player.state.position.set(home.x + 200, 100, home.z);
    t.player.outcome = 'landed-friendly';
    expect(t.director.playerFate()).toBe('returned');
    t.player.state.position.set(home.x + 10000, 100, home.z);
    expect(t.director.playerFate()).toBe('landed-elsewhere');
    t.player.damage.pilotWounded = true;
    expect(t.director.playerFate()).toBe('wounded');

    t = setup();
    t.player.state.velocity.set(20, -5, 0);
    t.director.update(0.01); // records impact speed
    t.player.state.position.set(-15000, 50, 0);
    t.player.outcome = 'crashed';
    expect(t.director.playerFate()).toBe('wounded');
    t.player.state.position.set(15000, 50, 0);
    expect(t.director.playerFate()).toBe('captured');
    t.player.damage.onFire = true;
    expect(t.director.playerFate()).toBe('killed');
  });

  it('treats abandoning over our own lines as a failed, aborted mission (not a safe return)', () => {
    const t = setup((m) =>
      m.objectives.push({ id: 'survive', kind: 'survive', description: 'Survive', targetIds: [], count: 1, primary: true }),
    );
    for (const e of t.enemies) e.outcome = 'shot-down';
    t.player.state.position.set(-15000, 1500, 0);
    t.director.abort();
    const r = t.director.buildResult();
    expect(r).toMatchObject({ aborted: true, missionSuccess: false, playerFate: 'landed-elsewhere' });
    const t2 = setup();
    t2.player.state.position.set(15000, 1500, 0);
    t2.director.abort();
    expect(t2.director.buildResult()).toMatchObject({ aborted: true, playerFate: 'captured' });
  });

  it('completes reach-waypoint objectives using the "<flightId>:<index>" convention', () => {
    const t = setup((m) => {
      const f = m.flights.find((x) => x.role === 'player-flight')!;
      f.waypoints = [
        { x: 0, z: -2000, altitude: 1500, action: 'fly' },
        { x: 3000, z: -4000, altitude: 1500, action: 'patrol' },
      ];
      m.objectives = [{ id: 'wp', kind: 'reach-waypoint', description: 'Fly the line', targetIds: [`${f.id}:1`], count: 1, primary: true }];
    });
    t.director.update(0.01);
    expect(t.director.completedObjectives.has('wp')).toBe(false);
    t.player.state.position.set(3200, 1500, -3900);
    t.director.update(0.01);
    expect(t.director.completedObjectives.has('wp')).toBe(true);
  });

  it('ends the mission after the player crashes, emitting a destroyed event once', () => {
    const t = setup();
    let destroyed = 0;
    t.bus.on('aircraft-destroyed', () => destroyed++);
    t.player.outcome = 'crashed';
    t.director.update(0.5);
    expect(t.director.ended).toBe(false);
    t.director.update(0.6);
    expect(t.director.ended).toBe(true);
    expect(destroyed).toBe(1);
  });

  it('tracks balloon claims and ground/balloon objectives', () => {
    const t = setup((m) => {
      m.objectives.push({ id: 'bal', kind: 'destroy-balloons', description: 'Burn it', targetIds: ['b1'], count: 1, primary: false });
      m.objectives.push({ id: 'gnd', kind: 'destroy-ground', description: 'Truck', targetIds: ['g1'], count: 1, primary: false });
    });
    const b = t.world.balloons[0];
    b.destroyed = true;
    t.bus.emit({ type: 'balloon-destroyed', balloonId: b.id, killerId: t.player.id, position: b.position.clone() });
    t.world.groundTargets[0].destroyed = true;
    t.director.update(0.01);
    expect(t.director.claims[0].victimAircraftId).toBe('balloon');
    expect(t.director.completedObjectives.has('bal')).toBe(true);
    expect(t.director.completedObjectives.has('gnd')).toBe(true);
  });

  it('protect-flight is judged only at the end', () => {
    const t = setup((m) => {
      m.objectives.push({
        id: 'prot',
        kind: 'protect-flight',
        description: 'Keep wingman alive',
        targetIds: ['player'],
        count: 2,
        primary: true,
      });
    });
    t.player.state.position.set(20000, 1500, 0); // the flight has been out over the German side
    t.director.update(0.01);
    expect(t.director.completedObjectives.has('prot')).toBe(false);
    expect(t.director.buildResult().objectives.find((o) => o.id === 'prot')!.completed).toBe(true);
    t.wingman.outcome = 'shot-down';
    expect(t.director.buildResult().objectives.find((o) => o.id === 'prot')!.completed).toBe(false);
    expect(t.director.buildResult().friendlyLosses).toHaveLength(1);
  });

  it('patrol-area completes after enough time on station, not before', () => {
    const t = setup((m) => {
      const f = m.flights.find((x) => x.role === 'player-flight')!;
      f.waypoints = [
        { x: 0, z: 0, altitude: 1500, action: 'fly' },
        { x: 0, z: -10000, altitude: 1500, action: 'patrol', duration: 120 },
        { x: 0, z: -20000, altitude: 1500, action: 'patrol', duration: 120 },
      ];
      m.objectives = [
        { id: 'pat', kind: 'patrol-area', description: 'Hold the line', targetIds: [`${f.id}:1`, `${f.id}:2`], count: 150, primary: true },
      ];
    });
    t.player.state.position.set(8000, 1500, -15000); // 8 km off the line: not on station
    for (let i = 0; i < 200; i++) t.director.update(1);
    expect(t.director.completedObjectives.has('pat')).toBe(false);
    expect(t.director.progress()).toEqual({ stationTime: new Map(), engaged: false });
    t.player.state.position.set(2000, 1500, -15000); // within 3 km of the line
    for (let i = 0; i < 149; i++) t.director.update(1);
    expect(t.director.completedObjectives.has('pat')).toBe(false);
    expect(t.director.progress().stationTime.get('pat')).toBeCloseTo(149);
    t.director.update(1.5);
    expect(t.director.completedObjectives.has('pat')).toBe(true);
    expect(t.director.buildResult().missionSuccess).toBe(true);
  });

  it('patrol-area stops counting once the player is down', () => {
    const t = setup((m) => {
      const f = m.flights.find((x) => x.role === 'player-flight')!;
      f.waypoints = [{ x: 0, z: 0, altitude: 1500, action: 'patrol', duration: 120 }];
      m.objectives = [
        { id: 'pat', kind: 'patrol-area', description: 'Hold the line', targetIds: [`${f.id}:0`], count: 600, primary: true },
      ];
    });
    t.player.state.position.set(0, 1500, 0);
    t.director.update(1);
    t.player.outcome = 'shot-down';
    t.director.update(1);
    expect(t.director.progress().stationTime.get('pat')).toBe(1);
  });

  it('patrol-area also completes once the flight engages the enemy', () => {
    const t = setup((m) => {
      const f = m.flights.find((x) => x.role === 'player-flight')!;
      m.objectives = [
        { id: 'pat', kind: 'patrol-area', description: 'Hold the line', targetIds: [`${f.id}:0`], count: 600, primary: true },
      ];
    });
    const e = t.enemies[0];
    for (let i = 0; i < 4; i++)
      t.bus.emit({ type: 'bullet-hit', targetId: e.id, shooterId: t.wingman.id, position: e.state.position.clone(), zone: 'fuselage' });
    t.director.update(0.01);
    expect(t.director.completedObjectives.has('pat')).toBe(false);
    t.bus.emit({ type: 'bullet-hit', targetId: e.id, shooterId: t.player.id, position: e.state.position.clone(), zone: 'fuselage' });
    t.director.update(0.01);
    expect(t.director.completedObjectives.has('pat')).toBe(true);
    expect(t.director.progress().engaged).toBe(true);
  });

  it('fails an escort as soon as too few charges survive, and recalls the flight', () => {
    let recalled = 0;
    const t = setup(
      (m) => {
        m.objectives = [
          { id: 'esc', kind: 'protect-flight', description: 'Bring them home', targetIds: ['enemy'], count: 1, primary: true },
        ];
      },
      () => recalled++,
    );
    const failed: string[] = [];
    t.bus.on('objective-failed', (e) => failed.push(e.objectiveId));
    t.enemies[0].outcome = 'shot-down';
    t.director.update(0.1);
    expect(failed).toEqual([]);
    t.enemies[1].outcome = 'shot-down';
    t.director.update(0.1);
    expect(failed).toEqual(['esc']);
    expect(t.radio.some((r) => r.startsWith('Objective failed'))).toBe(true);
    expect(recalled).toBe(1);
    t.director.update(0.1);
    expect(recalled).toBe(1);
    expect(t.director.buildResult()).toMatchObject({ missionSuccess: false });
  });

  it('completes an escort early once the charges have been out and are back over our lines', () => {
    let recalled = 0;
    const t = setup(
      (m) => {
        m.objectives = [
          { id: 'esc', kind: 'protect-flight', description: 'Bring them home', targetIds: ['player'], count: 2, primary: true },
        ];
      },
      () => recalled++,
    );
    const mates = [t.player, t.wingman];
    for (const a of mates) a.state.position.set(20000, 1500, 0); // over the German side
    t.director.update(0.1);
    expect(t.director.completedObjectives.has('esc')).toBe(false);
    for (const a of mates) a.state.position.set(-20000, 1500, 0); // back over ours
    for (const e of t.enemies) e.state.position.set(60000, 1500, 0);
    t.director.update(0.1);
    expect(t.director.completedObjectives.has('esc')).toBe(true);
    expect(recalled).toBe(1);
  });

  it('an escort waits for charges that have not taken off, but not for one already down', () => {
    const t = setup((m) => {
      m.objectives = [
        { id: 'esc', kind: 'protect-flight', description: 'Bring them home', targetIds: ['player'], count: 1, primary: true },
      ];
    });
    const [mate, other] = [t.player, t.wingman];
    const place = (x: number) => [mate, other].forEach((a) => a.state.position.set(x, 1500, 0));
    const inWorld = t.world.aircraft.splice(0);
    place(20000); // where they will appear, over the German side
    t.director.update(0.1);
    place(-20000);
    t.director.update(0.1);
    expect(t.director.completedObjectives.has('esc')).toBe(false);
    t.world.aircraft.push(...inWorld);
    place(20000);
    t.director.update(0.1);
    mate.state.position.setX(-20000);
    t.director.update(0.1);
    expect(t.director.completedObjectives.has('esc')).toBe(false); // one is still out
    other.outcome = 'landed-friendly'; // in the ground we took there
    t.director.update(0.1);
    expect(t.director.completedObjectives.has('esc')).toBe(true);
  });

  it('does not credit an escort whose charges never reached the lines before the mission ended', () => {
    const t = setup((m) => {
      // The 'enemy' flight stands in for the charges; it stays over its own side (never goes out).
      m.objectives = [{ id: 'esc', kind: 'protect-flight', description: 'Bring them home', targetIds: ['enemy'], count: 2, primary: true }];
    });
    for (const e of t.enemies) e.state.position.set(60000, 1500, 0);
    t.director.update(0.1);
    t.player.outcome = 'shot-down'; // player dies on the way out
    const r = t.director.buildResult();
    expect(r.objectives.find((o) => o.id === 'esc')!.completed).toBe(false);
    expect(r.missionSuccess).toBe(false);
  });

  it('fails an intercept when the targets escape over their own lines', () => {
    const t = setup((m) => {
      m.objectives = [{ id: 'int', kind: 'destroy-aircraft', description: 'Stop them', targetIds: ['enemy'], count: 1, primary: true }];
    });
    t.player.state.position.set(-20000, 1500, 0);
    for (const e of t.enemies) e.state.position.set(10000, 1500, 0); // 30 km away, German side
    t.director.update(0.1);
    expect(t.director.failedObjectives.has('int')).toBe(true);
    expect(t.director.buildResult().objectives[0].completed).toBe(false);
  });

  it('an intercepted aircraft has escaped only when far off, over its own lines and in the air', () => {
    const stillOpen = (move: (t: ReturnType<typeof setup>) => void) => {
      const t = setup((m) => {
        m.objectives = [{ id: 'int', kind: 'destroy-aircraft', description: 'Stop both', targetIds: ['enemy'], count: 2, primary: true }];
      });
      move(t);
      t.director.update(0.1);
      return !t.director.failedObjectives.has('int');
    };
    const place = (player: number, enemy: number) => (t: ReturnType<typeof setup>) => {
      t.player.state.position.set(player, 1500, 0);
      for (const e of t.enemies) e.state.position.set(enemy, 1500, 0);
    };
    expect(stillOpen(place(10_000, 20_000))).toBe(true); // over his own lines, but near
    expect(stillOpen(place(20_000, -20_000))).toBe(true); // far off, but over ours
    expect(stillOpen(place(-20_000, 20_000))).toBe(false);
    expect(stillOpen((t) => (t.enemies[0].outcome = 'landed-friendly'))).toBe(false); // home and dry
    expect(stillOpen((t) => (t.enemies[0].outcome = 'shot-down'))).toBe(true); // one down, one to go
    // One not in the world yet can't have escaped.
    expect(
      stillOpen((t) => {
        place(-20_000, 20_000)(t);
        t.world.aircraft.splice(0, Infinity, t.player, t.wingman);
      }),
    ).toBe(true);
  });

  it('keeps our balloons up: failed when too few are left, judged only at the end', () => {
    let recalled = 0;
    const t = setup(
      (m) => {
        m.balloons.push(
          { id: 'b2', side: 'allied', x: -6000, z: 0, altitude: 800 },
          { id: 'b3', side: 'allied', x: -6000, z: 900, altitude: 800 },
        );
        m.objectives = [
          { id: 'def', kind: 'protect-balloons', description: 'Guard them', targetIds: ['b2', 'b3'], count: 1, primary: true },
        ];
      },
      () => recalled++,
    );
    const [, b2, b3] = t.world.balloons;
    b2.destroyed = true;
    t.director.update(0.1);
    expect(t.director.completedObjectives.has('def')).toBe(false);
    expect(t.director.buildResult().objectives[0].completed).toBe(true);
    b3.destroyed = true;
    t.director.update(0.1);
    expect(t.director.failedObjectives.has('def')).toBe(true);
    expect(recalled).toBe(1); // nothing left to guard
    expect(t.director.buildResult().objectives[0].completed).toBe(false);
  });

  it("judges survival by the pilot's fate when the mission ends", () => {
    const survived = (outcome: 'landed-friendly' | 'landed-enemy' | 'pilot-killed') => {
      const t = setup((m) => {
        m.objectives = [{ id: 'live', kind: 'survive', description: 'Come back', targetIds: [], count: 1, primary: true }];
      });
      t.director.update(0.1);
      expect(t.director.completedObjectives.has('live')).toBe(false);
      t.player.outcome = outcome;
      return t.director.buildResult().objectives[0].completed;
    };
    expect(survived('landed-friendly')).toBe(true);
    expect(survived('landed-enemy')).toBe(false);
    expect(survived('pilot-killed')).toBe(false);
  });

  it("reports combat's bomb counts for the player aircraft only", () => {
    const t = setup();
    t.player.bombs = [1];
    for (let i = 0; i < 3; i++) recordBomb(t.player, 'dropped');
    recordBomb(t.player, 'hits');
    recordBomb(t.wingman, 'dropped');
    recordBomb(t.wingman, 'hits');
    const r = t.director.buildResult();
    expect(r.bombsDropped).toBe(3);
    expect(r.bombHits).toBe(1);
  });

  it('reports the counts for a bomber that dropped its whole load', () => {
    const t = setup();
    recordBomb(t.player, 'dropped');
    expect(t.director.buildResult().bombsDropped).toBe(1);
  });

  it('leaves the bomb counts out of a sortie without bombs', () => {
    const r = setup().director.buildResult();
    expect('bombsDropped' in r).toBe(false);
    expect('bombHits' in r).toBe(false);
  });

  it('reports zero bombs dropped for a bomber that brought its load home', () => {
    const t = setup();
    t.player.bombs = [4];
    const r = t.director.buildResult();
    expect(r.bombsDropped).toBe(0);
    expect(r.bombHits).toBe(0);
  });

  it('calls out enemies by clock position', () => {
    const t = setup();
    t.enemies[0].state.position.copy(t.player.state.position).add(new Vector3(0, 600, -3000));
    t.director.update(0.01);
    expect(t.radio.some((m) => m.startsWith('Enemy aircraft!'))).toBe(true);
  });
});

describe('clockPosition', () => {
  it('reports 12 high / 3 level / 6 low relative to heading', () => {
    const t = setup();
    const p = t.player; // heading east (+X)
    const at = (dx: number, dy: number, dz: number) => clockPosition(p, p.state.position.clone().add(new Vector3(dx, dy, dz)));
    expect(at(1000, 500, 0)).toEqual({ clock: 12, elevation: 'high' });
    expect(at(0, 0, 1000)).toEqual({ clock: 3, elevation: 'level' });
    expect(at(-1000, -500, 0)).toEqual({ clock: 6, elevation: 'low' });
  });
});
