/**
 * What a cloud looks like beside the sky, from the numbers the renderer uses (docs/world.md, "Clouds, haze and high
 * cloud"): a distant cloud fades into the sky behind it, and a cloud against a low sun keeps a luminous body.
 */
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Weather } from '../../core/types';
import { atmosphereFor, type Atmosphere } from '../atmosphere';
import { airTransmittanceCpu, displayToLinear, hazeAmountAlongCpu, hazeMixCpu, linearToDisplay } from '../haze';
import { skyRadiance } from '../sky';
import { shownOpacityCpu } from './cloudAccumulation';
import {
  cloudLightInputs,
  heapLightShareCpu,
  insideLightCpu,
  insideWeightCpu,
  sampleRadianceCpu,
  SIGMA,
  type SampleState,
  DECK_LIGHT,
  deckLightCpu,
} from './cloudLight';

type RGB = [number, number, number];
const weather = (cover: number, vis = 30_000): Weather => ({
  cloudCover: cover,
  cloudBaseM: 1000,
  cloudTopM: 0,
  wind: [5, 0, 1.5],
  visibilityM: vis,
  turbulence: 0.2,
});
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** On-screen brightness (tone-mapped luminance, 0..1). */
const shown = (c: RGB) => lum(linearToDisplay(c, 1));

/** The haze's colour looking along `dir` (haze.ts hazeColorToward, all in sunlight). */
function hazeToward(a: Atmosphere, dir: Vector3): RGB {
  const lin = displayToLinear(a.fogDisplay);
  const c = Math.max(0, dir.dot(a.sunDirection));
  const k = Math.pow(c, 5) * 0.35 + Math.pow(c, 40) * 0.9;
  return [0, 1, 2].map((i) => lin[i] + a.sunGlow[i] * k) as RGB;
}

/** The sky dome as drawn along `dir` (sky.ts: Preetham, hazed toward the horizon). */
function skyPixel(a: Atmosphere, dir: Vector3): RGB {
  const s = skyRadiance(dir, a.sky);
  return hazeMixCpu(s, hazeToward(a, dir), 1 - smooth(-0.01, a.hazeBand, dir.y));
}

/**
 * A cloud of linear radiance `rgb` and opacity 1, `d` m away along `dir` from height `y0`, drawn over the sky, as the
 * slices draw it: the clear air in front faded in the approved measure (cloudAccumulation.ts `shownOpacity`). Faded
 * once by the air's transmittance, as this test had it, the picture was paler than what it draws.
 */
function cloudPixel(a: Atmosphere, w: Weather, rgb: RGB, d: number, y0: number, dir: Vector3): RGB {
  const hazed = hazeMixCpu(rgb, hazeToward(a, dir), hazeAmountAlongCpu(d, y0, dir.y, 2 / Math.max(2000, w.visibilityM)));
  const t = shownOpacityCpu(1, airTransmittanceCpu(d, y0, dir.y, a.airRayleigh, a.airMie));
  const sky = skyPixel(a, dir);
  return [0, 1, 2].map((i) => hazed[i] * t + sky[i] * (1 - t)) as RGB;
}

/** The light the clouds are given (volumetricClouds.ts setWeather, worldRenderer.ts setEnvironment). */
function lightFor(a: Atmosphere) {
  const sun = a.sunColor.map((c) => (c * a.sunIntensity) / (1 - 0.75 * a.overcast));
  return { sun, li: cloudLightInputs(a.sunDirection, sun, a.sky, [0.3, 0.4, 0.2]) };
}

/** A direction at `elevation` (rad) above the horizon, `off` (rad) round from the sun's bearing. */
function toward(a: Atmosphere, off: number, elevation: number): Vector3 {
  const az = Math.atan2(a.sunDirection.z, a.sunDirection.x) + off;
  return new Vector3(Math.cos(az) * Math.cos(elevation), Math.sin(elevation), Math.sin(az) * Math.cos(elevation));
}

/** The face of a 600 m cumulus turned to the eye, with the sun `c` from the view ray: the light crosses the heap. */
const bodyFace = (c: number, tauS = 600 * SIGMA * 1.7 * 0.8): SampleState => ({
  tauS,
  st: SIGMA,
  above: 250,
  height: 0.5,
  heap: 1,
  push: 0,
  c,
});

describe('clouds beside the sky', () => {
  const w = weather(0.35);
  const dawn = atmosphereFor('1917-07-01', 'dawn', w);
  const noon = atmosphereFor('1917-07-01', 'midday', weather(0.45));

  /** How far a cloud `d` m away, 700 m above the eye, stands out from the sky just beside it (share of the sky's brightness on screen). */
  const contrast = (a: Atmosphere, rgb: (dir: Vector3) => RGB, d: number, off: number) => {
    const dir = toward(a, off, Math.atan2(700, d));
    return Math.abs(shown(cloudPixel(a, w, rgb(dir), d, 800, dir)) - shown(skyPixel(a, dir))) / shown(skyPixel(a, dir));
  };

  it('a distant cloud at dawn sinks into the sky; a near one stands out', () => {
    const { sun, li } = lightFor(dawn);
    // Its shaded body, toward the sun and across it; and a dark grey, whatever lights it.
    const body = (dir: Vector3) => sampleRadianceCpu(bodyFace(dir.dot(dawn.sunDirection)), dawn.sunDirection, sun, li);
    const dark = (): RGB => [0.08, 0.08, 0.08];
    for (const off of [0.3, 1.2]) {
      for (const rgb of [body, dark]) {
        // 0.17 at most as the slices draw it, the look the owner approved (0.12 was set for a fade the picture never drew).
        expect(contrast(dawn, rgb, 25_000, off)).toBeLessThan(0.18);
        expect(contrast(dawn, rgb, 3000, off)).toBeGreaterThan(rgb === dark ? 0.3 : 0.06);
        expect(contrast(dawn, rgb, 15_000, off)).toBeLessThan(contrast(dawn, rgb, 3000, off));
      }
    }
  });

  it('by day the far row is paler than the near one', () => {
    const { sun, li } = lightFor(noon);
    // A cumulus's sunlit face, as bright as it is at noon.
    const lit = (dir: Vector3) =>
      sampleRadianceCpu({ ...bodyFace(dir.dot(noon.sunDirection), 0.6), above: 30, height: 0.7 }, noon.sunDirection, sun, li);
    const near = contrast(noon, lit, 4000, 2);
    const far = contrast(noon, lit, 25_000, 2);
    expect(far).toBeLessThan(near * 0.7);
  });

  it('a cumulus against a low sun has a luminous body and bright rims', () => {
    const { sun, li } = lightFor(dawn);
    for (const off of [0.15, 0.3, 0.5]) {
      const dir = toward(dawn, off, 0.06);
      const c = dir.dot(dawn.sunDirection);
      const sky = lum(skyPixel(dawn, dir));
      const body = sampleRadianceCpu(bodyFace(c), dawn.sunDirection, sun, li);
      // Photographs of sunrise cumulus: the body about half as bright as the sky beside it, grey rather than brown.
      expect(lum(body) / sky).toBeGreaterThan(0.35);
      expect(lum(body) / sky).toBeLessThan(0.75);
      expect(body[2] / body[0]).toBeGreaterThan(0.7);
      // The thin rim, lit through: brighter than the sky.
      const rim = sampleRadianceCpu({ ...bodyFace(c, 1.5), st: SIGMA * 0.1 }, dawn.sunDirection, sun, li);
      expect(lum(rim) / sky).toBeGreaterThan(1.2);
    }
  });

  it('keeps the shaded side of a cumulus at noon', () => {
    const { sun, li } = lightFor(noon);
    for (const off of [Math.PI / 2, Math.PI]) {
      const c = toward(noon, off, 0).dot(noon.sunDirection);
      const lit = sampleRadianceCpu({ ...bodyFace(c, 0.6), above: 30, height: 0.7 }, noon.sunDirection, sun, li);
      const shade = sampleRadianceCpu({ ...bodyFace(c, 14), above: 100, height: 0.4 }, noon.sunDirection, sun, li);
      expect(lum(shade) / lum(lit)).toBeLessThan(0.6);
      expect(lum(shade) / lum(lit)).toBeGreaterThan(0.4);
    }
  });
});

describe('inside a cloud', () => {
  const w: Weather = { cloudCover: 1, cloudBaseM: 900, cloudTopM: 2600, wind: [5, 0, 1.5], visibilityM: 12_000, turbulence: 0.2 };
  const dec = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  /** Mean linear luminance on screen, as the compare tools measure it. */
  const screen = (c: RGB) => lum(linearToDisplay(c, 1).map(dec));
  const inside = (tod: 'afternoon' | 'midday' | 'dawn', above: number) => {
    const a = atmosphereFor('1917-10-10', tod, w);
    const { sun, li } = lightFor(a);
    return screen(insideLightCpu(above, a.sunDirection, sun, li.skyTop));
  };

  it('is a pale white-out by day, brighter toward the top of the deck than at its base', () => {
    // The in-cloud scene: 770 m of deck above the camera.
    for (const tod of ['afternoon', 'midday'] as const) {
      expect(inside(tod, 770)).toBeGreaterThan(0.35);
      expect(inside(tod, 770)).toBeLessThan(0.5);
      expect(inside(tod, 50)).toBeGreaterThan(inside(tod, 500));
      expect(inside(tod, 500)).toBeGreaterThan(inside(tod, 980));
    }
  });

  it('at dawn in proportion to the light of the day', () => {
    expect(inside('dawn', 770)).toBeLessThan(inside('afternoon', 770) * 0.6);
    expect(inside('dawn', 770)).toBeGreaterThan(0.04);
  });
});

describe('under an overcast', () => {
  it('a heap in the deck is lit as the deck: the deck above it has already spread the light', () => {
    expect(heapLightShareCpu(true, 0)).toBe(1);
    expect(heapLightShareCpu(false, 0)).toBe(0);
    expect(heapLightShareCpu(true, 0.9)).toBeCloseTo(0.1);
    expect(heapLightShareCpu(true, 1)).toBe(0);
  });
});

describe('how far the camera is in cloud', () => {
  it('rises smoothly from clear air to the inside of a cloud', () => {
    expect(insideWeightCpu(0)).toBe(0);
    expect(insideWeightCpu(1)).toBe(1);
    let last = 0;
    for (let d = 0; d <= 1; d += 0.01) {
      const w = insideWeightCpu(d);
      expect(w).toBeGreaterThanOrEqual(last);
      expect(w - last).toBeLessThan(0.02);
      last = w;
    }
  });
});

describe("the overcast deck's own light", () => {
  it('grows with the deck: no extra where it has only begun to form, all of it under an overcast', () => {
    // At cover 0.6 the AI's slab has density 0, at 0.9 about 0.9. A few cells with all of it glowed white at dawn.
    expect(deckLightCpu(0)).toBe(1);
    expect(deckLightCpu(0.15)).toBeLessThan(1.25);
    expect(deckLightCpu(0.9)).toBeCloseTo(DECK_LIGHT, 9);
    expect(deckLightCpu(1)).toBe(DECK_LIGHT);
  });
});
