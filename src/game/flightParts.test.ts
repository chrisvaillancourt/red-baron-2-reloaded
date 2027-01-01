/** The parts FlightSession is made of, each on its own. */
import { Object3D, Scene, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AircraftVisual, AudioEngine, WingmanCommand, WorldRenderer } from '../core/interfaces';
import type { AircraftEntity, GameEvent } from '../core/types';
import { FlightAudio } from './flightAudio';
import { eventMessage } from './flightMessages';
import { FlightScene } from './flightScene';
import { TimeCompression } from './timeCompression';
import { WingmanOrders } from './wingmanOrders';
import type { SessionWorld } from './world';

afterEach(() => vi.restoreAllMocks());

const aircraft = (id: number, more: object = {}) =>
  ({
    id,
    kind: 'aircraft',
    side: 'allied',
    outcome: null,
    callsign: `P${id}`,
    spec: { name: 'Albatros D.V' },
    damage: { zones: {} },
    state: { position: new Vector3(), heightAboveGround: 2000 },
    ...more,
  }) as unknown as AircraftEntity;

describe('FlightAudio', () => {
  it('goes silent for good after the first failure, and never throws', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const engine = {
      handleEvent: vi.fn(() => {
        throw new Error('no device');
      }),
      updateFlight: vi.fn(),
      stopFlight: vi.fn(),
      resume: vi.fn(() => Promise.resolve()),
    };
    const audio = new FlightAudio(engine as unknown as AudioEngine);
    audio.handleEvent({} as GameEvent, new Vector3());
    expect(engine.stopFlight).toHaveBeenCalledTimes(1);
    audio.handleEvent({} as GameEvent, new Vector3());
    audio.update(...([] as unknown as Parameters<AudioEngine['updateFlight']>));
    audio.resume();
    expect(engine.handleEvent).toHaveBeenCalledTimes(1);
    expect(engine.updateFlight).not.toHaveBeenCalled();
    expect(engine.resume).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('TimeCompression', () => {
  function flight() {
    const player = aircraft(1);
    const world = { player, time: 100, groundTargets: [], sideOfFrontAt: () => 'allied' };
    const state = { enemyAt: Infinity };
    const said: string[] = [];
    const time = new TimeCompression({ world: () => world as never, nearestEnemyAir: () => state.enemyAt, message: (t) => said.push(t) });
    return { time, state, said, player, world };
  }

  it('steps up to x8, and back to x1 at once', () => {
    const { time, said } = flight();
    const scales = [1, 2, 3, 4].map(() => (time.faster(), time.scale));
    expect(scales).toEqual([2, 4, 8, 8]);
    time.normal();
    expect(time.scale).toBe(1);
    expect(said).toEqual([]);
  });

  it('refuses near an enemy, and drops to x1 with a word when one comes near', () => {
    const { time, state, said } = flight();
    time.faster();
    time.update([]);
    expect(time.scale).toBe(2);
    state.enemyAt = 1000;
    time.update([]);
    expect(time.scale).toBe(1);
    time.update([]);
    expect(said).toHaveLength(1);
    time.faster();
    expect(time.scale).toBe(1);
    expect(said[1]).toMatch(/unavailable/);
  });

  it('counts enemy rounds passing close as a threat', () => {
    const { time, player } = flight();
    time.update([{ position: player.state.position.clone(), side: 'allied' }]);
    time.faster();
    expect(time.scale).toBe(2); // our own don't count
    time.update([{ position: player.state.position.clone(), side: 'central' }]);
    expect(time.scale).toBe(1);
  });

  it('counts a hit on the player as a threat', () => {
    const { time, player } = flight();
    time.onEvent({ type: 'bullet-hit', targetId: player.id, shooterId: 9, position: new Vector3(), zone: 'tail' });
    time.faster();
    expect(time.scale).toBe(1);
  });
});

describe('FlightScene', () => {
  function flight() {
    const [player, mate, late] = [1, 2, 3].map((id) => aircraft(id, { spec: { name: 'Pup', guns: [] } }));
    const world = {
      aircraft: [player, mate],
      balloons: [],
      groundTargets: [],
      allAircraft: () => [player, mate, late],
    } as unknown as SessionWorld;
    const visuals = new Map(
      [1, 2, 3].map((id) => [
        id,
        { object: new Object3D(), update: vi.fn(), dispose: vi.fn() } satisfies Partial<AircraftVisual> as unknown as AircraftVisual,
      ]),
    );
    const renderer = { scene: new Scene() } as unknown as WorldRenderer;
    const scene = new FlightScene(renderer, world, visuals);
    scene.populate();
    const seen = () => [1, 2, 3].filter((id) => visuals.get(id)?.object.visible);
    return { scene, renderer, visuals: new Map(visuals), seen, player, late };
  }

  it("hides aircraft until they appear, and the player's own through the bombsight", () => {
    const { scene, seen, player, late } = flight();
    expect(seen()).toEqual([1, 2]);
    scene.show(late);
    expect(seen()).toEqual([1, 2, 3]);
    scene.sync({ dt: 0.1, player, hidePlayer: true });
    expect(seen()).toEqual([2, 3]);
    scene.sync({ dt: 0.1, player, hidePlayer: false });
    expect(seen()).toEqual([1, 2, 3]);
  });

  it('disposes of every aircraft, also when one fails', () => {
    const { scene, renderer, visuals } = flight();
    vi.mocked(visuals.get(1)!.dispose).mockImplementation(() => {
      throw new Error('lost context');
    });
    const failed: string[] = [];
    scene.dispose((label, fn) => {
      try {
        fn();
      } catch {
        failed.push(label);
      }
    });
    expect(failed).toEqual(['aircraft visual']);
    for (const v of visuals.values()) expect(v.dispose).toHaveBeenCalledTimes(1);
    expect(renderer.scene.children).toEqual([]);
  });
});

describe('WingmanOrders', () => {
  function flight(mates: AircraftEntity[], target?: number) {
    const sent: [WingmanCommand, number | undefined][] = [];
    const said: string[] = [];
    const cards: boolean[] = [];
    const orders = new WingmanOrders({
      hud: () => ({ showMessage: (t: string) => said.push(t), showWingmanMenu: (open: boolean) => cards.push(open) }),
      hasPlayer: () => true,
      wingmen: () => mates,
      target: () => target,
      send: (command, at) => sent.push([command, at]),
      radio: (from, text) => said.push(`${from}: ${text}`),
    });
    return { orders, sent, said, cards };
  }

  it('sends the order, notes it for each wingman, answers, and closes the card', () => {
    const { orders, sent, said, cards } = flight([aircraft(2), aircraft(3)], 7);
    expect(orders.command('wingmenMenu')).toBe(true);
    expect(orders.command('wingmenAttack')).toBe(true);
    expect(sent).toEqual([['attack-my-target', 7]]);
    expect([...orders.given]).toEqual([
      [2, 'Attack'],
      [3, 'Attack'],
    ]);
    expect(said).toEqual(['P2: Attacking your target!']);
    expect(cards).toEqual([true, false]);
  });

  it('only an attack needs a target, and every order needs a wingman', () => {
    const { orders, sent, said } = flight([aircraft(2)]);
    orders.command('wingmenAttack');
    expect(sent).toEqual([]);
    expect(said[0]).toMatch(/Select a target/);
    orders.command('wingmenCover');
    expect(sent).toEqual([['cover-me', undefined]]);
    const alone = flight([]);
    alone.orders.command('wingmenHome');
    expect(alone.sent).toEqual([]);
    expect(alone.said[0]).toMatch(/no wingmen/);
  });

  it('leaves other commands alone', () => {
    expect(flight([]).orders.command('map')).toBe(false);
  });
});

describe('eventMessage', () => {
  const player = aircraft(1);
  const enemy = aircraft(5);
  const world = { getEntity: (id: number) => (id === 5 ? enemy : undefined) };
  const destroyed = (killerId: number | null, victimId: number): GameEvent => ({
    type: 'aircraft-destroyed',
    killerId,
    victimId,
    outcome: 'shot-down',
    position: new Vector3(),
  });

  it('claims only what the player shot down himself', () => {
    expect(eventMessage(destroyed(1, 5), player, world)).toEqual({ text: 'Albatros D.V going down!', opts: { kind: 'victory' } });
    expect(eventMessage(destroyed(2, 5), player, world)).toBeNull();
    expect(eventMessage(destroyed(1, 1), player, world)).toBeNull();
    expect(eventMessage(destroyed(1, 5), null, world)).toBeNull();
  });

  it('tells a radio call from a notice', () => {
    expect(eventMessage({ type: 'radio', from: 'P2', text: 'Hun!' }, player, world)?.opts).toEqual({ from: 'P2', kind: 'radio' });
    expect(eventMessage({ type: 'radio', from: '', text: 'Landed.' }, player, world)?.opts).toEqual({ from: undefined, kind: 'info' });
  });
});
