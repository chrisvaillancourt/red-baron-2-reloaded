/** Test fixture: a headless quick flight on tape, with the truth kept beside it to compare the playback with. */
import { Quaternion, Vector3 } from 'three';
import { buildQuickMission } from '../../../campaign';
import type { QuickMissionOptions } from '../../../core/campaignTypes';
import { DEFAULT_SETTINGS } from '../../../core/settings';
import type { GameEvent } from '../../../core/types';
import { QUICK_DEFAULTS } from '../../../data/quickDefaults';
import { headlessModules } from '../../autoplay';
import { SIM_HZ, SimCore } from '../../simCore';
import { recordedEventType } from '../eventCodec';
import type { TapeSizes } from '../tape';
import { TapeRecorder } from '../tapeRecorder';

export interface Truth {
  t: number;
  id: number;
  position: Vector3;
  orientation: Quaternion;
  /** Still flying (no outcome yet): a wreck may stop dead between two samples. */
  flying: boolean;
  /** What the sounds and effects read besides the pose. */
  heightAboveGround: number;
  aoa: number;
  sideslip: number;
  gLoad: number;
  angularVelocity: Vector3;
}

export interface TapedFlight {
  core: SimCore;
  recorder: TapeRecorder;
  /** Poses every `every` steps, those between samples included. */
  truth: Truth[];
  /** The events the tape keeps, as the flight emitted them, with their times. */
  events: { t: number; e: GameEvent }[];
  /** The bombs in flight every `every` steps, where the sim had them. */
  bombs: { t: number; at: Vector3[] }[];
  /** The tracers in flight every `every` steps, where the sim had them, and how old they were. */
  tracers: { t: number; at: Vector3[]; age: number[] }[];
}

export interface TapedFlightOptions {
  seconds: number;
  seed?: number;
  /** Keep the truth every this many steps (0: none). */
  every?: number;
  sizes?: TapeSizes;
  quick?: Partial<QuickMissionOptions>;
}

export function tapedQuickFlight(o: TapedFlightOptions): TapedFlight {
  const mission = buildQuickMission({ ...QUICK_DEFAULTS, ...o.quick }, o.seed ?? 5000);
  const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism, { aiPlayer: true });
  const events: TapedFlight['events'] = [];
  core.bus.onAny((e) => {
    if (recordedEventType(e)) events.push({ t: core.world.time, e });
  });
  const recorder = new TapeRecorder(core, o.sizes);
  const truth: Truth[] = [];
  const bombs: TapedFlight['bombs'] = [];
  const tracers: TapedFlight['tracers'] = [];
  const h = 1 / SIM_HZ;
  const every = o.every ?? 0;
  let n = 0;
  while (!core.director.ended && core.world.time < o.seconds) {
    core.step(h);
    recorder.afterStep();
    if (every > 0 && ++n % every === 0) {
      for (const a of core.world.aircraft) {
        truth.push({
          t: core.world.time,
          id: a.id,
          position: a.state.position.clone(),
          orientation: a.state.orientation.clone(),
          flying: a.outcome === null,
          heightAboveGround: a.state.heightAboveGround,
          aoa: a.state.aoa,
          sideslip: a.state.sideslip,
          gLoad: a.state.gLoad,
          angularVelocity: a.state.angularVelocity.clone(),
        });
      }
      const falling = core.combat.bombs ?? [];
      const rounds = core.combat.bullets.filter((b) => b.tracer);
      if (rounds.length) tracers.push({ t: core.world.time, at: rounds.map((b) => b.position.clone()), age: rounds.map((b) => b.age) });
      if (falling.length) bombs.push({ t: core.world.time, at: falling.map((b) => b.position.clone()) });
    }
  }
  return { core, recorder, truth, events, bombs, tracers };
}
