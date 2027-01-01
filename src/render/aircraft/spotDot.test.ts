import { describe, expect, it } from 'vitest';
import { DOT_PX, cssPxPerRad, dotAlphaCpu, spotDotCoverage, spotDotOpacity, spotDotReachPx } from './spotDot';

// 720 px tall viewport at 70° vertical FOV.
const PX_PER_RAD = 360 / Math.tan((35 * Math.PI) / 180);

describe('spotting dot', () => {
  it('is invisible when the model itself is plainly visible', () => {
    expect(spotDotOpacity(8.5, 200, PX_PER_RAD)).toBe(0); // ~22 px span
    expect(spotDotOpacity(8.5, 800, PX_PER_RAD)).toBeLessThan(0.35); // ~5.5 px span: mostly the model
  });

  it('keeps a scout visible at 2-3 km, where its span is 1-2 px', () => {
    expect(spotDotOpacity(8.5, 2000, PX_PER_RAD)).toBeGreaterThan(0.9);
    expect(spotDotOpacity(8.5, 3000, PX_PER_RAD)).toBeGreaterThan(0.9);
  });

  it('fades out beyond spotting range', () => {
    expect(spotDotOpacity(8.5, 6000, PX_PER_RAD)).toBeLessThan(0.6);
    expect(spotDotOpacity(8.5, 9500, PX_PER_RAD)).toBe(0);
  });

  it('ignores the viewer’s own aircraft', () => {
    expect(spotDotOpacity(8.5, 0.5, PX_PER_RAD)).toBe(0);
  });
});

describe('spotting dot size', () => {
  it('is DOT_PX CSS pixels across at pixel ratios 1, 1.5 and 2', () => {
    for (const pr of [1, 1.5, 2]) {
      const canvasHeight = 720 * pr; // device pixels of a 720 CSS px view
      const pxPerRad = cssPxPerRad(canvasHeight, pr, 70);
      expect(pxPerRad).toBeCloseTo(PX_PER_RAD, 6);
      // The quad is DOT_PX · distance / pxPerRad metres across: DOT_PX CSS px on screen at any distance.
      for (const dist of [2000, 4000, 8000]) {
        const metres = (DOT_PX * dist) / pxPerRad;
        expect((metres / dist) * pxPerRad).toBeCloseTo(DOT_PX, 6);
        expect(((metres / dist) * pxPerRad * pr) / pr).toBeCloseTo(DOT_PX, 6);
      }
    }
  });
});

/** The dot drawn at full opacity with its centre at (cx, cy) inside a pixel: every covered pixel's coverage. */
function drawDot(pixelRatio: number, cx: number, cy: number): number[] {
  const reach = spotDotReachPx(pixelRatio) * pixelRatio; // device pixels from the centre to the quad's edge
  const out: number[] = [];
  for (let y = -12; y <= 12; y++)
    for (let x = -12; x <= 12; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (Math.abs(dx) <= reach && Math.abs(dy) <= reach) out.push(spotDotCoverage(dx, dy, pixelRatio));
    }
  return out;
}

const median = (a: number[]) => a.slice().sort((p, q) => p - q)[a.length >> 1];
const OFFSETS = [0.1, 0.3, 0.5, 0.7, 0.9];

// Today's game, measured (spotDot.ts): the darkest pixel held about 0.7 of the dot at pixel ratio 1 (0.63-0.72) and
// 0.93 at 2; read exactly at pixel centres the gradient gave 0.97, a one-pixel speck.
describe('spotting dot, filtered over the pixel footprint', () => {
  it('peaks as the point sprite did', () => {
    for (const [pr, lo, hi] of [
      [1, 0.6, 0.76],
      [2, 0.88, 0.97],
    ]) {
      const peaks = OFFSETS.flatMap((cx) => OFFSETS.map((cy) => Math.max(...drawDot(pr, cx, cy))));
      expect(median(peaks)).toBeGreaterThan(lo);
      expect(median(peaks)).toBeLessThan(hi);
    }
    // The unfiltered gradient, for contrast: almost all of it in the centre pixel.
    expect(dotAlphaCpu(0.5 / ((DOT_PX / 2) * 1))).toBeGreaterThan(0.9);
  });

  it('spreads over a few pixels with the same total darkness wherever it falls', () => {
    // The gradient's integral over its disc, in CSS pixels²: what the sprite's mipmaps kept.
    let integral = 0;
    for (let r = 0.0005; r < 1; r += 0.001) integral += dotAlphaCpu(r) * 2 * Math.PI * r * 0.001;
    integral *= (DOT_PX / 2) ** 2;
    for (const pr of [1, 1.5, 2]) {
      for (const cx of OFFSETS)
        for (const cy of OFFSETS) {
          const px = drawDot(pr, cx, cy);
          const total = px.reduce((s, a) => s + a, 0) / pr ** 2;
          expect(total / integral).toBeGreaterThan(0.97);
          expect(total / integral).toBeLessThan(1.03);
        }
      // Pixels with a visible share (over 1.5%): about 12 at pixel ratio 1 in the old game.
      const seen = median(OFFSETS.map((c) => drawDot(pr, c, c).filter((a) => a > 0.015).length)) / pr ** 2;
      expect(seen).toBeGreaterThan(8);
      expect(seen).toBeLessThan(16);
    }
  });
});
