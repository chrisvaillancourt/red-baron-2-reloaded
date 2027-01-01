import { describe, expect, it } from 'vitest';
import { buildQuickMission } from '../campaign';
import { DEFAULT_SETTINGS } from '../core/settings';
import { QUICK_DEFAULTS } from '../data/quickDefaults';
import { headlessModules } from './autoplay';
import { FlightRecorder } from './flightRecorder';
import { SIM_HZ, SimCore } from './simCore';
import { bristolFight } from './testing/crewMissions';
import { recordedQuickFlight } from './testing/recordedFlight';

describe('flight recorder', () => {
  it('records hits taken, combat time and every enemy with its first pass', { timeout: 60_000 }, () => {
    const { mission, result, hitsOnPlayer, combatOnPlayerS } = recordedQuickFlight();
    const t = result.telemetry!;
    const enemyCount = mission.flights.filter((f) => f.role === 'enemy').reduce((n, f) => n + f.members.length, 0);
    expect(t.enemies).toHaveLength(enemyCount);
    expect(t.hitsTaken).toBe(hitsOnPlayer);
    // A head-on start 2.6 km apart: combat inside 1.5 km begins within the first minute.
    expect(t.combatTimeS).toBeGreaterThan(10);
    expect(t.combatTimeS).toBeLessThanOrEqual(result.flightTimeS + 0.1);
    // Matches an independent 10 Hz count of "alive, enemy within 1.5 km" to within a few samples.
    expect(Math.abs(t.combatTimeS - combatOnPlayerS)).toBeLessThan(0.5);
    const passes = t.enemies.flatMap((e) => (e.firstPass ? [e.firstPass] : []));
    expect(passes.length).toBeGreaterThan(0);
    for (const p of passes) {
      expect(p.t).toBeGreaterThan(0);
      expect(p.above).toBe(p.heightAdvM > 100);
      // The AI-flown player has a perception to ask.
      if (p.atPlayer) expect(p.seen).not.toBeNull();
    }
    // Headless: no frames, no compression.
    expect(t.fps).toBeNull();
    expect(t.timeCompression).toEqual({ realS: 0, simS: 0, maxScale: 1 });
    // The loss cause is set exactly when the player didn't come home intact.
    const lost =
      result.playerOutcome !== 'in-flight' && result.playerOutcome !== 'landed-friendly' && result.playerOutcome !== 'disengaged';
    expect(t.lossCause !== null).toBe(lost);
  });

  it('times each crew station the player works on a two-seater, and none on a single-seater', () => {
    const core = new SimCore(headlessModules, bristolFight('observer'), () => DEFAULT_SETTINGS.realism);
    const rec = new FlightRecorder(core);
    const fly = (s: number) => {
      for (let t = 0; t < s; t += 1 / SIM_HZ) {
        core.step(1 / SIM_HZ);
        rec.afterStep();
      }
    };
    fly(4);
    core.setPlayerStation('pilot');
    fly(2);
    const st = rec.telemetry().stationTimeS!;
    expect(st.observer).toBeGreaterThan(3.8);
    expect(st.observer).toBeLessThan(4.2);
    expect(st.pilot).toBeGreaterThan(1.8);
    expect(st.pilot).toBeLessThan(2.2);
    rec.dispose();
    core.dispose();
    const solo = new SimCore(headlessModules, buildQuickMission({ ...QUICK_DEFAULTS }, 1), () => DEFAULT_SETTINGS.realism);
    const soloRec = new FlightRecorder(solo);
    solo.step(1 / SIM_HZ);
    soloRec.afterStep();
    expect(soloRec.telemetry().stationTimeS).toBeUndefined();
    soloRec.dispose();
    solo.dispose();
  });

  it('reports frame rate percentiles and time compression from rendered frames', () => {
    const mission = buildQuickMission({ ...QUICK_DEFAULTS }, 1);
    const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
    const rec = new FlightRecorder(core);
    for (let i = 0; i < 90; i++) rec.frame(1 / 60, 1 / 60, 1); // 90 frames at 60 fps
    for (let i = 0; i < 10; i++) rec.frame(1 / 20, 1 / 20, 4); // 10 slow frames at 4x
    const t = rec.telemetry();
    expect(t.fps!.frames).toBe(100);
    expect(t.fps!.p50).toBeGreaterThan(55);
    expect(t.fps!.p50).toBeLessThan(65);
    expect(t.fps!.p95).toBeGreaterThan(18);
    expect(t.fps!.p95).toBeLessThan(22);
    expect(t.timeCompression.maxScale).toBe(4);
    expect(t.timeCompression.realS).toBeCloseTo(0.5, 1);
    expect(t.timeCompression.simS).toBeCloseTo(2, 1);
    rec.dispose();
    core.dispose();
  });

  it("counts late frames, the longest wait for one, and the game's own work in each", () => {
    const core = new SimCore(headlessModules, buildQuickMission({ ...QUICK_DEFAULTS }, 1), () => DEFAULT_SETTINGS.realism);
    const rec = new FlightRecorder(core);
    const frame = (ms: number, work: number) => {
      rec.frame(ms / 1000, ms / 1000, 1);
      rec.frameWork(work);
    };
    for (let i = 0; i < 90; i++) frame(1000 / 60, 3);
    for (let i = 0; i < 9; i++) frame(1000 / 30, 6);
    frame(412.34, 6); // past the histogram's last bucket, so kept apart from it
    const fps = rec.telemetry().fps!;
    expect(fps.late).toBe(10);
    expect(fps.longestMs).toBe(412.3);
    expect(Math.abs(fps.workMs!.p50 - 3)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(fps.workMs!.p95 - 6)).toBeLessThanOrEqual(0.5);
    rec.dispose();
    core.dispose();
  });

  it('puts the median of an even split in the faster half', () => {
    const core = new SimCore(headlessModules, buildQuickMission({ ...QUICK_DEFAULTS }, 1), () => DEFAULT_SETTINGS.realism);
    const rec = new FlightRecorder(core);
    for (let i = 0; i < 20; i++) rec.frame(i % 2 ? 1 / 60 : 1 / 30, 1 / 60, 1);
    expect(rec.telemetry().fps).toMatchObject({ p50: 59.7, p95: 30.1 });
    rec.dispose();
    core.dispose();
  });

  it('calls no frame late on a steady 60 Hz screen', () => {
    const core = new SimCore(headlessModules, buildQuickMission({ ...QUICK_DEFAULTS }, 1), () => DEFAULT_SETTINGS.realism);
    const rec = new FlightRecorder(core);
    for (let i = 0; i < 60; i++) rec.frame(1 / 60, 1 / 60, 1);
    expect(rec.telemetry().fps).toMatchObject({ late: 0, longestMs: 16.7 });
    rec.dispose();
    core.dispose();
  });

  it('counts compression by the time the sim advanced, not a background-tab hitch', () => {
    const mission = buildQuickMission({ ...QUICK_DEFAULTS }, 1);
    const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
    const rec = new FlightRecorder(core);
    // A 5 s hitch at 8x: the session clamps the step to 0.1 s, so the sim advanced 0.8 s.
    rec.frame(5, 0.1, 8);
    const t = rec.telemetry();
    expect(t.timeCompression.realS).toBeCloseTo(0.1, 5);
    expect(t.timeCompression.simS).toBeCloseTo(0.8, 5);
    // The fps histogram still sees the real 5 s frame (it lands in the slowest bucket).
    expect(t.fps!.p50).toBeLessThan(5);
    rec.dispose();
    core.dispose();
  });
});
