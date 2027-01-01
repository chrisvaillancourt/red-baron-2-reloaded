import { describe, expect, it } from 'vitest';
import type { Weather } from '../../core/types';
import { CloudField, cloudHash } from '../../world/clouds';
import { buildCloudNoise, DETAIL_N, SHAPE_N, sampleVolume } from './cloudNoise';
import { CloudMap, densityCpu, EXTINCTION_GAIN, OPAQUE_PATH_M, envelopeCpu } from './cloudShape';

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
 * random point in it, as far out again. The render's transmittance is its CPU twin marched in 15 m steps.
 */
function sightLines(cover: number): Line[] {
  const w = weather(cover);
  const field = new CloudField(w);
  const map = new CloudMap(40_000);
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

  it("the map reproduces the AI's density for a body", () => {
    const w = weather(0.35);
    const field = new CloudField(w);
    const map = new CloudMap(40_000);
    map.build(field, 0, 0);
    const b = field.bodiesInCell(0, 0)[0] ?? field.bodiesInCell(1, 0)[0];
    const m: [number, number, number, number] = [0, 0, 0, 0];
    const mid = (b.base + b.top) / 2;
    for (const [dx, dy] of [
      [0, 0],
      [0.3, 0.2],
      [0.5, -0.3],
    ]) {
      const x = b.cx + dx * b.rx * 0.75;
      const y = mid + (dy * (b.top - b.base)) / 2;
      map.sample(x, b.cz, m);
      const e = envelopeCpu(m[0], m[1], m[2], y).e;
      expect(Math.min(1, Math.max(0, e))).toBeCloseTo(field.densityAt(x, y, b.cz, 0), 1);
    }
  });

  // The measured figures are printed for the record (docs/world.md, "Clouds").
  for (const cover of [0.35, 0.55, 0.9])
    it(`hides what the AI's line of sight says is hidden, cover ${cover}`, () => {
      const s = stats(sightLines(cover));
      process.stdout.write(`\n[cloud parity] cover ${cover}: ${JSON.stringify(s)}\n`);
      expect(s.n).toBeGreaterThan(300);
      expect(s.meanAbsError).toBeLessThan(0.09);
      expect(s.agree).toBeGreaterThan(0.92);
      // Neither side gets much more cover than the other.
      expect(Math.abs(s.renderHides - s.aiHides)).toBeLessThan(0.02 * s.n);
    }, 60_000);
});
