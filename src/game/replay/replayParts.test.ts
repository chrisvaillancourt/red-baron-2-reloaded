import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { GameEvent } from '../../core/types';
import { decodeEvent, encodeEvent, RECORDED_EVENT_TYPES, recordedEventType, type EventFields } from './eventCodec';
import { tapeMarks } from './marks';
import { LIVE_REACH_M } from './photoMode';
import { clock } from './replayBar';
import { noInput, ReplayCameras } from './replayCameras';
import { replayKey } from './replayKeys';
import { pictureName } from './savePicture';
import { tapedQuickFlight } from './testing/flights';

const P = new Vector3(1.5, 2.25, -3);
const EVENTS: GameEvent[] = [
  { type: 'gun-fired', shooterId: 3, gun: 'lewis', position: P, mountIndex: 1 },
  { type: 'bullet-hit', targetId: 4, shooterId: 3, position: P, zone: 'rightWing', mountIndex: 0 },
  { type: 'bullet-impact-ground', position: P },
  { type: 'gun-jammed', aircraftId: 2, mountIndex: 1 },
  { type: 'gun-cleared', aircraftId: 12, mountIndex: 2 },
  { type: 'drum-change', aircraftId: 13, mountIndex: 0 },
  { type: 'out-of-ammo', aircraftId: 14, mountIndex: 3 },
  // Each its own aircraft: a sound or an engine's smoke goes to the one it happened to.
  { type: 'engine-damaged', aircraftId: 7 },
  { type: 'engine-dead', aircraftId: 8 },
  { type: 'fire-started', aircraftId: 11 },
  { type: 'pilot-hit', aircraftId: 2, killed: true },
  { type: 'structural-failure', aircraftId: 2, part: 'tail' },
  { type: 'aircraft-destroyed', victimId: 2, killerId: null, outcome: 'ditched', position: P },
  { type: 'aircraft-landed', aircraftId: 5, friendlyTerritory: true },
  { type: 'balloon-destroyed', balloonId: 9, killerId: 1, position: P },
  { type: 'ground-destroyed', targetId: 15, killerId: 16, position: P },
  { type: 'explosion', position: P, size: 2.5 },
  { type: 'bomb-released', aircraftId: 6, storeIndex: 1, position: P },
  { type: 'bomb-exploded', shooterId: 6, position: P, explosiveKg: 50, damagedTargetIds: [] },
  { type: 'collision', aId: 1, bId: 2, position: P },
  { type: 'flak-burst', position: P },
];

describe('replay parts', () => {
  it('packs and unpacks every kept event as it was', () => {
    const f: EventFields = { type: 0, a: 0, b: 0, c: 0, d: 0, n: 0, x: 0, y: 0, z: 0 };
    for (const e of EVENTS) {
      expect(recordedEventType(e)).toBe(true);
      encodeEvent(e as Parameters<typeof encodeEvent>[0], f);
      expect(decodeEvent(f)).toEqual(e);
    }
    expect(recordedEventType({ type: 'radio', from: '', text: 'x' })).toBe(false);
    expect(new Set(EVENTS.map((e) => e.type))).toEqual(new Set(RECORDED_EVENT_TYPES));
  });

  it('marks the player’s hits once a burst, and kills and losses', () => {
    const flight = tapedQuickFlight({ seconds: 300, seed: 5003, quick: { enemyCount: 3 } });
    const marks = tapeMarks(flight.recorder.tape);
    const player = flight.core.world.player!;
    const playerHits = flight.events.filter((e) => e.e.type === 'bullet-hit' && e.e.shooterId === player.id);
    // One mark a burst: a hit more than 2 s after the last one starts a new burst.
    let bursts = 0;
    playerHits.forEach((e, i) => {
      if (i === 0 || e.t - playerHits[i - 1].t > 2) bursts++;
    });
    expect(bursts).toBeGreaterThan(0);
    expect(marks.filter((m) => m.kind === 'hit').length).toBe(bursts);
    const downed = flight.events.filter((e) => e.e.type === 'aircraft-destroyed').length;
    expect(marks.filter((m) => m.kind !== 'hit').length).toBe(downed);
    for (let i = 1; i < marks.length; i++) expect(marks[i].t).toBeGreaterThanOrEqual(marks[i - 1].t);
  });

  it('keys: the flight’s view keys, Space only on the picture, nothing with a modifier', () => {
    const k = (code: string, more: Partial<KeyboardEvent> = {}) => ({
      code,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      ...more,
    });
    expect(replayKey(k('F1'), false)).toBe('cockpit');
    expect(replayKey(k('F3'), false)).toBe('flyby');
    expect(replayKey(k('Space'), false)).toBeNull();
    expect(replayKey(k('Space'), true)).toBe('toggle');
    expect(replayKey(k('KeyT', { shiftKey: true }), false)).toBe('previous');
    expect(replayKey(k('KeyK', { metaKey: true }), false)).toBeNull();
  });

  it('photo mode starts in orbit where the view was, or behind the aircraft from its cockpit, within reach', () => {
    const { core } = tapedQuickFlight({ seconds: 1 });
    const ac = core.world.player!;
    const world = core.world;
    const cams = new ReplayCameras(70, 1.6, 0.2, 60000);
    cams.maxDistance = LIVE_REACH_M;
    const p = ac.state.position;
    // From the cockpit: behind and above, at once (no glide through the fuselage).
    cams.orbitFrom(p.clone().add(new Vector3(0, 1, 0)), ac);
    cams.update(1 / 60, ac, world, p, noInput());
    const behind = new Vector3(0, 0, 1).applyQuaternion(ac.state.orientation);
    const off = cams.camera.position.clone().sub(p);
    expect(off.length()).toBeCloseTo(24, 0);
    expect(off.normalize().dot(behind)).toBeGreaterThan(0.9);
    // From a view 300 m off: in orbit at the reach, along the same line.
    const far = new Vector3(300, 40, 0);
    cams.orbitFrom(p.clone().add(far), ac);
    cams.update(1 / 60, ac, world, p, noInput());
    const d = cams.camera.position.clone().sub(p);
    expect(d.length()).toBeCloseTo(LIVE_REACH_M, 0);
    expect(d.normalize().dot(far.clone().normalize())).toBeGreaterThan(0.999);
    // The free camera can't be flown out of reach either.
    cams.setView('free');
    const move = { ...noInput(), move: new Vector3(0, 0, 1) };
    for (let i = 0; i < 600; i++) cams.update(1 / 30, ac, world, p, move);
    expect(cams.camera.position.distanceTo(p)).toBeLessThanOrEqual(LIVE_REACH_M + 1e-6);
  });

  it('names and times read plainly', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(754.9)).toBe('12:34');
    expect(pictureName(new Date(2027, 0, 1, 5, 4, 3))).toBe('red-baron-2027-01-01-050403.png');
  });
});
