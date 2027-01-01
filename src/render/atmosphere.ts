/**
 * The light of a date, time of day and weather, as plain numbers: the sky's parameters, the haze's colour, the sun's
 * colour and strength, and the clear air's extinction. `WorldRendererImpl.setEnvironment` sets its uniforms from these,
 * and tests compute what a pixel will look like from the same numbers (docs/world.md, "Clouds, haze and high cloud").
 */
import { Vector3 } from 'three';
import type { TimeOfDay, Weather } from '../core/types';
import { hourForTimeOfDay, sunPosition, turbidityFor } from './environment';
import { linearToDisplay } from './haze';
import { skyRadiance, type SkyParams } from './sky';

type RGB = [number, number, number];

export interface Atmosphere {
  sunDirection: Vector3;
  elevationDeg: number;
  /** 0 below cover 0.55, 1 at full cover. */
  overcast: number;
  sky: SkyParams;
  /** How far above the horizon the sky dome's haze reaches (direction.y). */
  hazeBand: number;
  /** The haze's display colour (the old game's fog colour). */
  fogDisplay: RGB;
  /** 0 with the sun high, 1 at the horizon. */
  warm: number;
  sunColor: RGB;
  /** The sun's strength at the ground (the overcast's dimming included). */
  sunIntensity: number;
  /** Linear light the haze adds looking toward the sun (`hazeSunGlow`). */
  sunGlow: RGB;
  /** The clear air's extinction at sea level (1/m), as the sky dome has it: Rayleigh and Mie, green channel. */
  airRayleigh: number;
  airMie: number;
}

/**
 * How much thicker than the sky dome's own air the air in front of a distant cloud is taken to be. Preetham's turbidity
 * at these visibilities has almost no haze in it (the weather's haze is haze.ts's low layer), yet its horizon is bright;
 * with the air as it is, a cloud at 25 km against a dawn sky kept a quarter of its contrast. Tuned by eye.
 */
export const AIR_GAIN = 2.4;

/** Preetham's sea-level extinction (1/m) of the sky dome's parameters, green channel (sky.ts has the same constants), times AIR_GAIN. */
export function airExtinction(p: SkyParams): { rayleigh: number; mie: number } {
  const sunfade = 1 - Math.min(1, Math.max(0, 1 - Math.exp(p.sunDirection.y)));
  const rc = p.rayleigh - (1 - sunfade);
  return {
    rayleigh: AIR_GAIN * 1.3562911419845635e-5 * rc,
    mie: AIR_GAIN * 0.434 * 0.2 * p.turbidity * 10e-18 * 2.7798023919660528e14 * p.mieCoefficient,
  };
}

/**
 * The sky, haze and sunlight for a day and weather. `deckShade`: the volumetric clouds' deck shades the haze under it; the
 * billboards' deck was drawn for the live game's haze, so without them the haze stays as it was.
 */
export function atmosphereFor(date: string, timeOfDay: TimeOfDay, weather: Weather, exposure = 1, deckShade = true): Atmosphere {
  const sun = sunPosition(date, hourForTimeOfDay(date, timeOfDay));
  const sunDirection = new Vector3(...sun.direction);
  const overcast = Math.max(0, (weather.cloudCover - 0.55) / 0.45);
  const sky: SkyParams = {
    sunDirection: sunDirection.clone(),
    turbidity: turbidityFor(weather),
    rayleigh: 1.2 + 0.8 * Math.max(0, 1 - sun.elevationDeg / 25),
    mieCoefficient: 0.004 + 0.003 * (1 - Math.min(1, weather.visibilityM / 40_000)),
    mieDirectionalG: 0.8,
    overcast: overcast * 0.9,
  };

  // Fog colour: the sky just above the horizon, averaged around the compass, display space.
  const acc = [0, 0, 0];
  const dir = new Vector3();
  const tmp: RGB = [0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    dir.set(Math.cos(a), 0.035, Math.sin(a)).normalize();
    skyRadiance(dir, sky, tmp);
    for (let c = 0; c < 3; c++) acc[c] += tmp[c] / 16;
  }
  const disp = linearToDisplay(acc as RGB, exposure);
  // Haze is a little greyer/brighter than the clear-sky horizon.
  const grey = (disp[0] + disp[1] + disp[2]) / 3;
  const hz = 0.12 + 0.24 * Math.min(1, 25_000 / weather.visibilityM);
  // Under an overcast the haze is in the deck's shade: the sky's horizon colour made it a bright band below the deck.
  const shade = deckShade ? 1 - 0.28 * overcast : 1;
  const fogDisplay = disp.map((d) => (d + (grey - d) * hz) * shade) as RGB;

  // Sun light: warm and weak near the horizon, dimmed by overcast.
  const el = Math.max(0, sun.elevationDeg);
  const warm = Math.max(0, 1 - el / 35);
  const sunColor: RGB = [1, 1 - 0.28 * warm, 1 - 0.55 * warm];
  const lowSun = Math.min(1, el / 6);
  const sunIntensity = (0.3 + 2.3 * lowSun) * (1 - 0.75 * overcast);
  // Haze toward the sun: forward scattering, weaker under cloud.
  const g = sunIntensity * 0.035 * (1 - 0.8 * overcast) * (0.5 + 0.5 * Math.min(1, 12_000 / weather.visibilityM));
  const air = airExtinction(sky);
  return {
    sunDirection,
    elevationDeg: sun.elevationDeg,
    overcast,
    sky,
    hazeBand: 0.03 + 0.1 * Math.min(1, 20_000 / weather.visibilityM),
    fogDisplay,
    warm,
    sunColor,
    sunIntensity,
    sunGlow: sunColor.map((c) => c * g) as RGB,
    airRayleigh: air.rayleigh,
    airMie: air.mie,
  };
}
