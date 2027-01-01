/**
 * The flight session's one use of the replay: tape the flight, and keep the tape of the last flight
 * that ended (a debrief follows), so "Watch the flight" can play it. One tape at a time: starting
 * a flight lets the last one go. Airfield Defense keeps no tape; its battery is not a flight.
 */
import type { FlightTape } from './tape';
import { TapeRecorder, type TapeSource } from './tapeRecorder';

let kept: FlightTape | null = null;

export interface FlightTaping {
  /** After every sim step. */
  afterStep(): void;
  /** Stop. `keep`: the flight ended properly and its debrief may show it again. */
  stop(keep: boolean): void;
}

export function startTaping(source: TapeSource): FlightTaping {
  kept = null;
  const recorder = new TapeRecorder(source);
  return {
    afterStep: () => recorder.afterStep(),
    stop(keep) {
      recorder.dispose();
      if (keep) kept = recorder.tape;
    },
  };
}

/** The last ended flight's tape, or null. */
export function lastTape(): FlightTape | null {
  return kept;
}

/** Let the kept tape go (tests, or memory the next screen needs). */
export function forgetTape(): void {
  kept = null;
}
