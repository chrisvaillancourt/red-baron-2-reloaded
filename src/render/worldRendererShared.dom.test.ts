/**
 * The module-level uniforms every world renderer shares (the roofs' snow, haze): a renderer that starts late and is
 * thrown away (a recovery that timed out, rendererRecovery.ts) must not change another's picture. Each renderer
 * keeps its own values and writes them before it draws.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { CubeRenderTarget, PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { afterEach, expect, it, vi } from 'vitest';
import type { GraphicsQuality, Weather } from '../core/types';
import { inCloudWhiteOut } from './clouds';
import { hourForTimeOfDay, sunPosition, turbidityFor } from './environment';
import { roofSnow } from './facades';
import {
  displayToLinear,
  linearToDisplay,
  hazeAirMie,
  hazeAirRayleigh,
  hazeColor,
  hazeDensity,
  hazeLocalDensity,
  hazeShaftDepth,
  hazeSunDir,
  hazeSunGlow,
} from './haze';
import { skyRadiance, type SkyParams } from './sky';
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

it('without the volumetric clouds, sets the haze as a425434 did, the white-out inside a cloud in its density', async () => {
  vi.stubGlobal('Worker', undefined);
  vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockImplementation(() => new CubeRenderTarget(2));
  const date = '1917-07-10';
  const low = await world(date, 'low');
  low.setEnvironment(date, 'midday', clear);
  // a425434's setEnvironment: the sky just above the horizon round the compass, a little greyer, in display values.
  const sun = sunPosition(date, hourForTimeOfDay(date, 'midday'));
  const p: SkyParams = {
    sunDirection: new Vector3(...sun.direction),
    turbidity: turbidityFor(clear),
    rayleigh: 1.2 + 0.8 * Math.max(0, 1 - sun.elevationDeg / 25),
    mieCoefficient: 0.004 + 0.003 * (1 - Math.min(1, clear.visibilityM / 40_000)),
    mieDirectionalG: 0.8,
    overcast: 0,
  };
  const acc = [0, 0, 0];
  const tmp: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    skyRadiance(new Vector3(Math.cos(a), 0.035, Math.sin(a)).normalize(), p, tmp);
    for (let c = 0; c < 3; c++) acc[c] += tmp[c] / 16;
  }
  const disp = linearToDisplay(acc as [number, number, number], 1);
  const grey = (disp[0] + disp[1] + disp[2]) / 3;
  const hz = 0.12 + 0.24 * Math.min(1, 25_000 / clear.visibilityM);
  const fog = displayToLinear(disp.map((d) => d + (grey - d) * hz) as [number, number, number]);
  const base = 2 / Math.max(2000, clear.visibilityM);

  // In clear air, then with the camera in a cloud, where the frame's update thickens scene.fog by the white-out.
  const whiteOut = inCloudWhiteOut(0.8, false).density;
  const seen: ReturnType<typeof shared>[] = [];
  vi.spyOn((low as unknown as { output: { render: () => void } }).output, 'render').mockImplementation(() => {
    seen.push(shared());
  });
  const camera = new PerspectiveCamera(60, 1, 1, 1000);
  camera.position.set(0, 600, 0);
  low.render(camera);
  const inCloud = low as unknown as { scene: { fog: { density: number } }; syncHaze(): void };
  inCloud.scene.fog.density = base + whiteOut;
  inCloud.syncHaze();
  low.render(camera);
  low.dispose();
  expect(seen[0].density).toBeCloseTo(base, 12);
  for (let c = 0; c < 3; c++) expect(seen[0].haze[c], `channel ${c}`).toBeCloseTo(fog[c], 6);
  expect(seen[1].density).toBeCloseTo(base + 0.8 * 0.012, 12);
});
