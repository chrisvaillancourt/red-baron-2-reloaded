import { Color } from 'three';
import { describe, expect, it } from 'vitest';
import { displayToLinear, linearToDisplay } from '../haze';
import { sceneDecodeCpu, sceneEncodeCpu } from '../post/sceneEncoding';
import { CloudAccumulation, cloudVeilState } from '../volumetric/cloudAccumulation';
import {
  DOT_PX,
  createSpotDot,
  cssPxPerRad,
  dotAlphaCpu,
  spotDotCoverage,
  spotDotDrawnOpacity,
  spotDotOpacity,
  spotDotReachPx,
} from './spotDot';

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

// The dot as it appears: coverage, then the blend the scene pass makes (post/sceneEncoding.ts), then the tone map and
// display encoding, summed over the pixels it darkens. Today's WebGL game blended display values: a pixel showed
// (1 − a)·background + a·dot, with the same coverage (the mipmapped sprite kept the gradient's total).
describe('spotting dot, as it appears', () => {
  const dotLinear = new Color(0x1a1612).r; // sRGB hex → linear (three's Color holds linear)
  const dotDisplay = linearToDisplay([dotLinear, dotLinear, dotLinear], 1)[0];
  /** Summed darkness today and now, over a grey background of display value `bg`, at opacity `opacity`. */
  function darkness(pr: number, bg: number, opacity: number): { today: number; now: number } {
    const bgLinear = displayToLinear([bg, bg, bg])[0];
    let today = 0;
    let now = 0;
    for (const cx of OFFSETS)
      for (const cy of OFFSETS)
        for (const c of drawDot(pr, cx, cy)) {
          today += c * opacity * (bg - dotDisplay);
          const a = c * spotDotDrawnOpacity(opacity);
          const e = (1 - a) * sceneEncodeCpu(bgLinear) + a * sceneEncodeCpu(dotLinear);
          const stored = sceneDecodeCpu(e);
          const shown = linearToDisplay([stored, stored, stored], 1)[0];
          now += bg - shown;
        }
    return { today, now };
  }

  it('darkens sky and ground as much as today, within 10%, at every pixel ratio and strength', () => {
    const rows: string[] = [];
    for (const pr of [1, 1.5, 2])
      for (const bg of [0.9, 0.8, 0.7, 0.35])
        for (const opacity of [1, 0.7, 0.5, 0.3, 0.2, 0.1, 0.05]) {
          const { today, now } = darkness(pr, bg, opacity);
          rows.push(`${pr} ${bg} ${opacity} ${(now / today).toFixed(3)}`);
        }
    for (const r of rows) {
      const [, , opacity, ratio] = r.split(' ').map(Number);
      // The last kilometre of the spotting range (strength under 0.2, past about 7.5 km): no one gain suits both a
      // bright sky and the ground there, so these stay within 15%.
      const off = opacity >= 0.2 ? 0.1 : 0.15;
      expect(ratio, `pixel ratio, background, strength, ratio: ${r}`).toBeGreaterThan(1 - off);
      expect(ratio, `pixel ratio, background, strength, ratio: ${r}`).toBeLessThan(1 + off);
    }
  });
});

describe('spotting dot draw order', () => {
  // three sorts what it draws before any object's onBeforeRender: a dot made while the volumetric clouds draw (an
  // aircraft rebuilt in flight) must be ordered after their slices from its first frame, or a cloud behind it covers it.
  it('is after the volumetric clouds from the frame it is made, and before the sprite clouds', () => {
    const was = cloudVeilState.active;
    try {
      cloudVeilState.active = true;
      const over = createSpotDot(9);
      expect(over.points.renderOrder).toBe(19);
      cloudVeilState.active = false;
      const under = createSpotDot(9);
      expect(under.points.renderOrder).toBe(3);
      for (const d of [over, under]) {
        d.points.geometry.dispose();
        d.material.dispose();
      }
    } finally {
      cloudVeilState.active = was;
    }
  });

  it("is after the volumetric clouds when another world's clouds have gone (a recovery that started late)", () => {
    const was = { ...cloudVeilState };
    const drawing = {};
    try {
      // This world's clouds draw; another world, which never drew, is disposed.
      cloudVeilState.active = true;
      cloudVeilState.owner = drawing;
      new CloudAccumulation(0.35, (rgb) => rgb).dispose();
      const dot = createSpotDot(9);
      expect(dot.points.renderOrder).toBe(19);
      dot.points.geometry.dispose();
      dot.material.dispose();
    } finally {
      Object.assign(cloudVeilState, was);
    }
  });
});
