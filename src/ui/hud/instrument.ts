import type { UnitPrefs } from '../format';
import type { HudView } from './types';

/** One part of the HUD: it makes its elements once, then draws each frame's view into them. */
export interface Instrument {
  /** For the HUD's root, in stacking order. */
  readonly elements: Element[];
  update(v: HudView, f: HudFrame): void;
}

/** What instruments draw with besides the view: the size of the screen in px and the pilot's units. */
export interface HudFrame {
  W: number;
  H: number;
  /** Replaced, never changed in place, when the units change. */
  units: UnitPrefs;
}
