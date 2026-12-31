/**
 * COMPOSITION POINT, flight half: every subsystem only a flight needs (sim,
 * AI, world renderer, aircraft visuals, HUD, terrain queries). Loaded on
 * demand by the launcher (src/game/modules.ts) so the menus start without
 * three's WebGL renderer, the flight model or the AI in the first download.
 */
import { createHud } from '../ui/hud/hud';
import { createAircraftVisual, preloadAircraftModels } from '../render/aircraft';
import { createWorldRenderer } from '../render/worldRenderer';
import type { FlightOnlyModules } from './moduleTypes';
import { simModules } from './simModules';

export { createFlightLauncher } from './flightSession';

export const flightModules: FlightOnlyModules = {
  ...simModules,
  // src/render
  createWorldRenderer: (canvas, opts) => createWorldRenderer(canvas, opts),
  // src/render/aircraft
  createAircraftVisual,
  preloadAircraftModels: (ids) => preloadAircraftModels(ids),
  // src/ui (in-flight HUD)
  createHud,
};
