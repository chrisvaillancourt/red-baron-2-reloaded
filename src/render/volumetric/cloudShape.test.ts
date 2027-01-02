import { describe, expect, it } from 'vitest';
import { buildQuickMission } from '../../campaign/quickMission';
import type { GraphicsQuality, Weather } from '../../core/types';
import { QUICK_DEFAULTS } from '../../data/quickDefaults';
import { CloudField, cloudHash } from '../../world/clouds';
import { QUALITY } from '../quality';
import { buildCloudNoise, DETAIL_N, SHAPE_N, sampleVolume } from './cloudNoise';
import { CloudMap, densityCpu, EXTINCTION_GAIN, mapSpan, NOISE_STATS, OPAQUE_PATH_M, envelopeCpu } from './cloudShape';

const noise = buildCloudNoise();

const weather = (cover: number): Weather => ({
  cloudCover: cover,
  cloudBaseM: 1500,
  cloudTopM: 2300,
  wind: [0, 0, 0],
  visibilityM: 30_000,
  turbulence: 0,
});

interface Line {
  ai: number;
  render: number;
}

/**
 * Sight lines that graze and cross cloud bodies, the hard case: from a point up to 2 km from a body, through a
 * random point in it, as far out again. The render's transmittance is its CPU twin marched in 15 m steps, on the map
 * the preset builds in the game: on a 40 km one, half as coarse, the two agreed 2 to 11 points better (D-154).
 */
function sightLines(w: Weather, quality: GraphicsQuality): Line[] {
  const field = new CloudField(w);
  const map = new CloudMap(mapSpan(QUALITY[quality].cloudRadius));
  map.build(field, 0, 0);
  const s = { map, noise, weather: w };
  const out: Line[] = [];
  let k = 0;
  for (let i = -4; i < 4; i++)
    for (let j = -4; j < 4; j++)
      for (const b of field.bodiesInCell(i, j))
        for (let r = 0; r < 12; r++) {
          const h = (q: number) => cloudHash(k, r, q);
          k++;
          const mid = (b.base + b.top) / 2;
          const a = [b.cx + (h(1) - 0.5) * 4000, mid + (h(2) - 0.5) * 900, b.cz + (h(3) - 0.5) * 4000];
          const c = [b.cx + (h(4) - 0.5) * b.rx * 1.6, mid + (h(5) - 0.5) * (b.top - b.base) * 1.2, b.cz + (h(6) - 0.5) * b.rz * 1.6];
          const e = [2 * c[0] - a[0], 2 * c[1] - a[1], 2 * c[2] - a[2]];
          const ai = field.transmittance(a[0], a[1], a[2], e[0], e[1], e[2], 0);
          const len = Math.hypot(e[0] - a[0], e[1] - a[1], e[2] - a[2]);
          const n = Math.ceil(len / 15);
          let od = 0;
          for (let q = 0; q < n; q++) {
            const t = (q + 0.5) / n;
            od += densityCpu(s, a[0] + (e[0] - a[0]) * t, a[1] + (e[1] - a[1]) * t, a[2] + (e[2] - a[2]) * t) * (len / n);
          }
          const render = Math.exp((-od * EXTINCTION_GAIN) / OPAQUE_PATH_M);
          // Lines that miss both clouds say nothing.
          if (ai < 0.999 || render < 0.999) out.push({ ai, render });
        }
  return out;
}

function stats(lines: Line[]) {
  let err = 0;
  let agree = 0;
  let renderHides = 0;
  let aiHides = 0;
  for (const l of lines) {
    err += Math.abs(l.render - l.ai);
    const rh = l.render < 0.3;
    const ah = l.ai < 0.3;
    if (rh === ah) agree++;
    else if (rh) renderHides++;
    else aiHides++;
  }
  return { n: lines.length, meanAbsError: err / lines.length, agree: agree / lines.length, renderHides, aiHides };
}

describe('volumetric cloud shape', () => {
  it('the noise volumes tile and span the byte range', () => {
    expect(noise.shape.reduce((a, v) => Math.min(a, v), 255)).toBe(0);
    expect(noise.shape.reduce((a, v) => Math.max(a, v), 0)).toBe(255);
    // A read one period away is the same read.
    for (const p of [0.13, 0.5, 0.91])
      expect(sampleVolume(noise.shape, SHAPE_N, p, p * 0.7, p * 0.3)).toBeCloseTo(
        sampleVolume(noise.shape, SHAPE_N, p + 1, p * 0.7 - 2, p * 0.3 + 3),
        6,
      );
    expect(sampleVolume(noise.detail, DETAIL_N, 0.2, 0.4, 0.6)).toBeCloseTo(sampleVolume(noise.detail, DETAIL_N, 1.2, 1.4, -0.4), 6);
  });

  it('the displacements are centred: NOISE_STATS holds the volumes’ mean and spread', () => {
    for (const [v, st] of [
      [noise.shape, NOISE_STATS.shape],
      [noise.detail, NOISE_STATS.detail],
    ] as const) {
      let s = 0;
      let s2 = 0;
      for (const x of v) {
        s += x / 255;
        s2 += (x / 255) ** 2;
      }
      const mean = s / v.length;
      expect(Math.abs(mean - st.mean)).toBeLessThan(0.003);
      expect(Math.abs(Math.sqrt(s2 / v.length - mean * mean) - st.sd)).toBeLessThan(0.003);
    }
  });

  it('the surface is a distance in metres: the bulges move it by metres, not by shares of the envelope', () => {
    // On the side of a 300 m dome at mid height, one metre outward changes the signed distance by about a metre.
    const r = 300;
    const h = 400;
    const at = (rho: number) => envelopeCpu(1 - (rho * rho) / (r * r), 1000, h, 1000 + 0.5 * h, h, r).sd;
    let rho = 0;
    while (at(rho) > 0) rho += 1;
    expect(Math.abs(at(rho - 20) - at(rho) - 20)).toBeLessThan(3);
    expect(Math.abs(at(rho) - at(rho + 20) - 20)).toBeLessThan(4);
  });

  it("the map reproduces the AI's density for a body's domes", () => {
    const w = weather(0.35);
    const field = new CloudField(w);
    const map = new CloudMap(40_000);
    map.build(field, 0, 0);
    const m: [number, number, number, number] = [0, 0, 0, 0];
    let n = 0;
    let sum = 0;
    let off = 0;
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++)
        for (const b of field.bodiesInCell(i, j))
          // The crowns, high up where the map holds their own dome (low in a heap, under a taller crown, the map keeps
          // the crown rather than the core dome: the parity test below measures what that costs).
          for (const d of b.domes.length > 1 ? b.domes.slice(1, 4) : b.domes)
            for (const [dx, s] of [
              [0, 0.6],
              [0.3, 0.75],
              [0.15, 0.5],
            ]) {
              const x = d.x + dx * d.r;
              const y = b.floor + s * d.h;
              map.sample(x, d.z, m);
              const env = envelopeCpu(m[0], m[1], m[2], y, m[3]);
              // The linear filter's error on a quadratic a few texels across, and where two crowns overlap.
              const err = Math.abs(Math.min(1, Math.max(0, env.e)) * env.base - field.densityAt(x, y, d.z, 0));
              if (err > 0.1) off++;
              sum += err;
              n++;
            }
    expect(n).toBeGreaterThan(30);
    expect(sum / n).toBeLessThan(0.02);
    expect(off).toBeLessThan(0.05 * n);
  });

  // The measured figures are printed for the record (docs/world.md, "Parity with the AI"). The weather is the Quick
  // Mission generator's, wind and all. At 0.65 the deck is cells with gaps, and the AI's slab is even.
  for (const quality of ['high', 'ultra'] as const)
    for (const [cover, least, lean] of [
      [0.35, 0.92, 0.07],
      [0.55, 0.94, 0.05],
      [0.65, 0.9, 0.08],
      [0.7, 0.96, 0.04],
      [0.8, 0.97, 0.03],
      [0.9, 0.97, 0.03],
    ] as const)
      it(`${quality}: hides what the AI's line of sight says is hidden, cover ${cover}`, () => {
        const lines = [1, 2, 3].flatMap((seed) =>
          sightLines(buildQuickMission({ ...QUICK_DEFAULTS, cloudCover: cover }, seed).weather, quality),
        );
        const s = stats(lines);
        process.stdout.write(`\n[cloud parity] ${quality} cover ${cover}: ${JSON.stringify(s)}\n`);
        expect(s.n).toBeGreaterThan(900);
        expect(s.meanAbsError).toBeLessThan(0.12);
        expect(s.agree).toBeGreaterThan(least);
        // Neither side gets much more cover than the other.
        expect(Math.abs(s.renderHides - s.aiHides) / s.n).toBeLessThan(lean);
      }, 60_000);
});
