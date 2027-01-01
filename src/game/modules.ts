/**
 * COMPOSITION POINT. The only place that binds subsystem implementations.
 *
 * Split in two (DECISIONS "Flight code is a lazily loaded chunk"):
 *  - `menuModules`: what the menus need at boot (audio, campaign, UI).
 *  - `loadFlightChunk()`: everything else, from ./flightModules, fetched as a
 *    separate chunk the first time a flight starts (and prefetched when idle).
 * `GameModules` (./moduleTypes) is the union of the two.
 */
import { createAudioEngine } from '../audio';
import { createCampaignService } from '../campaign';
import { createUi } from '../ui';
import type { AudioEngine, FlightLauncher } from '../core/interfaces';
import type { DefenseLauncher } from '../core/defense';
import type { GameModules, MenuModules } from './moduleTypes';

export const menuModules: MenuModules = {
  // src/audio
  createAudioEngine: () => createAudioEngine(),
  // src/campaign
  createCampaignService: () => createCampaignService(),
  // src/ui
  createUi: (root, services) => createUi(root, services),
};

type FlightChunk = typeof import('./flightModules');
let chunk: Promise<FlightChunk> | null = null;

/** Fetch the flight chunk once; later calls share the same promise. */
export function loadFlightChunk(): Promise<FlightChunk> {
  if (!chunk) {
    chunk = import('./flightModules');
    chunk.catch(() => (chunk = null)); // a failed fetch (offline blip) may be retried
  }
  return chunk;
}

/** A FlightLauncher that loads the flight chunk on first use. */
export function createLazyFlightLauncher(menu: MenuModules, audio: AudioEngine): FlightLauncher {
  let launcher: FlightLauncher | null = null;
  return {
    async fly(mission, settings, container) {
      if (!launcher) {
        const c = await loadFlightChunk();
        const modules: GameModules = { ...menu, ...c.flightModules };
        launcher = c.createFlightLauncher(modules, audio);
      }
      return launcher.fly(mission, settings, container);
    },
    // Only a flight flown this visit has a tape, and flying loaded the flight code.
    replay: {
      available: () => launcher?.replay?.available() ?? false,
      watch: (settings, container) => launcher?.replay?.watch(settings, container) ?? Promise.resolve(),
    },
  };
}

/** Battery code stays out of the menu bundle and never goes through FlightLauncher.
 * Static import would eagerly pull WebGL rendering/simulation into menu startup;
 * this is the intentional session-loading seam, like the flight chunk above.
 */
export function createLazyDefenseLauncher(audio: AudioEngine): DefenseLauncher {
  let launcher: DefenseLauncher | null = null;
  return {
    async defend(options, settings, container) {
      if (!launcher) launcher = (await import('./defenseSession')).createDefenseLauncher(audio);
      if (!container.isConnected) throw new Error('Defense launch cancelled');
      return launcher.defend(options, settings, container);
    },
  };
}

/** Start fetching the flight chunk once the browser is idle, so take-off doesn't wait on it. */
export function prefetchFlightChunk(): void {
  const go = () => void loadFlightChunk().catch(() => undefined);
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(go, { timeout: 4000 });
  else setTimeout(go, 1500);
}
