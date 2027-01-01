import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../../sim/flightModel';
import { count, scenario } from '../../sim/testing/scenario';
import { gunFired } from './gunFired';

describe('gunFired', () => {
  it.each([true, false])('sees every shot and nothing else, with ammunition limited: %s', (limitedAmmo) => {
    const s = scenario({ realism: { gunJams: false, limitedAmmo } });
    const camel = s.add(1, 'sopwith_camel', 0, 0, 1000);
    const gun = camel.guns[0];
    const seen = (seconds: number) => {
      let shots = 0;
      // Two sim steps a frame, as at 60 fps.
      for (let t = 0; t < seconds; t += 2 * SIM_DT) {
        const before = { roundsLeft: gun.roundsLeft, cooldown: gun.cooldown };
        s.step(2 * SIM_DT);
        if (gunFired(before, gun)) shots++;
      }
      return shots;
    };
    expect(seen(0.5)).toBe(0);
    camel.controls.fireGuns = true;
    const shots = seen(2);
    expect(shots).toBeGreaterThan(5);
    expect(shots).toBe(s.events.filter((e) => e.type === 'gun-fired' && e.mountIndex === 0).length);
    camel.controls.fireGuns = false;
    expect(seen(0.5)).toBe(0);
    expect(count(s.events, 'gun-fired')).toBeGreaterThan(0);
  });
});
