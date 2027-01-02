/**
 * The module-level uniforms every world renderer shares (the roofs' snow, haze): a renderer that starts late and is
 * thrown away (a recovery that timed out, rendererRecovery.ts) must not change another's picture. Each renderer
 * keeps its own values and writes them before it draws.
 */
import { PerspectiveCamera } from 'three';
import { CubeRenderTarget, PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { afterEach, expect, it, vi } from 'vitest';
import type { GraphicsQuality, Weather } from '../core/types';
import { roofSnow } from './facades';
import { hazeAirMie, hazeAirRayleigh, hazeColor, hazeDensity, hazeLocalDensity, hazeShaftDepth, hazeSunDir, hazeSunGlow } from './haze';
import { WorldRendererImpl } from './worldRenderer';

const clear: Weather = { cloudCover: 0.35, visibilityM: 30_000, cloudBaseM: 1500, cloudTopM: 2300, wind: [4, 0, 1], turbulence: 0.2 };
const murk: Weather = { cloudCover: 0.95, visibilityM: 4000, cloudBaseM: 400, cloudTopM: 2000, wind: [9, 0, 3], turbulence: 0.5 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function world(date: string, quality: GraphicsQuality): Promise<WorldRendererImpl> {
  const r = new WebGPURenderer({ canvas: Object.assign(document.createElement('canvas'), { width: 8, height: 8 }), forceWebGL: true });
  vi.spyOn(r, 'getMaxAnisotropy').mockReturnValue(1);
  vi.spyOn(r, 'dispose').mockResolvedValue(undefined);
  await r.init();
  return new WorldRendererImpl(r, { date, quality });
}

/** Every shared value as it stands now. */
const shared = () => ({
  snow: roofSnow.value,
  haze: hazeColor.value.toArray(),
  density: hazeDensity.value,
  whiteOut: hazeLocalDensity.value,
  sunDir: hazeSunDir.value.toArray(),
  sunGlow: hazeSunGlow.value.toArray(),
  shafts: hazeShaftDepth.value,
  rayleigh: hazeAirRayleigh.value,
  mie: hazeAirMie.value,
});

it("a renderer started and thrown away later leaves another's snow and haze as that one set them", async () => {
  // Real world constructors, without sky prefiltering, terrain workers or drawing.
  vi.stubGlobal('Worker', undefined);
  vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockImplementation(() => new CubeRenderTarget(2));
  const summer = await world('1917-07-10', 'low');
  summer.setEnvironment('1917-07-10', 'midday', clear);
  const own = shared();
  expect(own.snow).toBe(0);

  const late = await world('1917-01-28', 'high');
  late.setEnvironment('1917-01-28', 'morning', murk);
  late.dispose();
  // The late one did write its own, all but the white-out: no camera of its was ever in cloud.
  const others = shared();
  for (const k of Object.keys(own) as (keyof typeof own)[]) if (k !== 'whiteOut') expect(others[k], k).not.toEqual(own[k]);
  hazeLocalDensity.value = 0.01;

  // What the summer renderer's drawing sees.
  const seen: ReturnType<typeof shared>[] = [];
  const output = (summer as unknown as { output: { render: () => void } }).output;
  vi.spyOn(output, 'render').mockImplementation(() => {
    seen.push(shared());
  });
  const camera = new PerspectiveCamera(60, 1, 1, 1000);
  camera.position.set(0, 600, 0);
  summer.render(camera);
  summer.dispose();

  expect(seen).toEqual([own]);
});
