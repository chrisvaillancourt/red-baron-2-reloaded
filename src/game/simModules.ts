/**
 * COMPOSITION POINT, simulation half: what SimCore flies with. The browser adds what is seen and
 * heard (./flightModules); the autoplayer, the tools and the tests use it as it is, so a headless
 * flight is the same flight.
 */
import { createAIController, releaseAIPilot } from '../ai';
import { createCombatSystem, createFlightEnvironment, setGunnerTarget, sim } from '../sim';
import { sideOfFrontAt } from '../world/frontline';
import { MAX_TERRAIN_HEIGHT, terrainHeightAt } from '../world/terrain';
import { aiControllerOptions } from './aiOptions';
import type { SimCoreModules } from './simCore';

export const simModules = {
  // src/sim
  sim,
  createFlightEnvironment,
  createCombatSystem: (bus, getRealism) => createCombatSystem(bus, getRealism),
  setGunnerTarget,
  // src/ai: the game's options per slot become the AI's options per vic slot.
  createAIController: (ac, o) => createAIController(ac, aiControllerOptions(ac, o, setGunnerTarget)),
  releaseAIPilot,
  // src/world
  terrainHeightAt,
  maxTerrainHeight: MAX_TERRAIN_HEIGHT,
  sideOfFrontAt,
} satisfies SimCoreModules;
