import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../core/settings';
import { headlessModules } from './autoplay';
import { SimCore, SIM_HZ } from './simCore';
import { bristolFight } from './testing/crewMissions';

/** The wind at one fixed point, now and after each of the next `seconds`. */
function windAtOneSpot(turbulence: number, seconds: number): Vector3[] {
  const mission = bristolFight();
  mission.weather = { ...mission.weather, turbulence };
  const core = new SimCore(headlessModules, mission, () => DEFAULT_SETTINGS.realism);
  const spot = core.world.player!.state.position.clone();
  const wind = () => core.world.env.windAt(spot, new Vector3());
  const seen = [wind()];
  for (let s = 0; s < seconds; s++) {
    for (let i = 0; i < SIM_HZ; i++) core.step(1 / SIM_HZ);
    seen.push(wind());
  }
  return seen;
}

it('gusts come and go over one spot as the flight goes on', () => {
  const [start, ...later] = windAtOneSpot(0.5, 5);
  expect(Math.max(...later.map((w) => w.distanceTo(start)))).toBeGreaterThan(0.5);
});

it('calm air stays calm', () => {
  const [start, ...later] = windAtOneSpot(0, 2);
  for (const w of later) expect(w).toEqual(start);
});
