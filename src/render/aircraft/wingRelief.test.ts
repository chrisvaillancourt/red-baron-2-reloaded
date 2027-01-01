import { describe, expect, it } from 'vitest';
import type { DataTexture } from 'three';
import { RIB_SPACING_M, wingRelief } from './livery';
import type { AircraftMeta } from './meta';

const meta = { uv_span_ref: 9, uv_chord_ref: 1.5 } as AircraftMeta;

describe('wing fabric relief', () => {
  const t = wingRelief(meta) as DataTexture;
  const { width: W, height: H, data } = t.image as { width: number; height: number; data: Uint8Array };
  /** The normal's spanwise tilt at a span position (m from the atlas's left edge) and chord fraction, in region 0. */
  const tilt = (m: number, f: number) => {
    const x = Math.round((m / meta.uv_span_ref) * W - 0.5),
      y = Math.round(f * 0.5 * H - 0.5);
    return (data[(y * W + x) * 4] - 127.5) / 127.5;
  };
  const rib = RIB_SPACING_M / 2 + 10 * RIB_SPACING_M;

  it('sags between the ribs: the fabric tilts toward the middle of each bay', () => {
    const before = tilt(rib - RIB_SPACING_M / 4, 0.8),
      after = tilt(rib + RIB_SPACING_M / 4, 0.8);
    // The height falls away from a rib on both sides, and a normal leans downhill.
    expect(before).toBeLessThan(-0.05);
    expect(after).toBeGreaterThan(0.05);
  });

  it('is flat over the plywood leading edge and sags most toward the trailing edge', () => {
    const q = rib + RIB_SPACING_M / 4;
    expect(Math.abs(tilt(q, 0.04))).toBeLessThan(0.01);
    expect(Math.abs(tilt(q, 0.95))).toBeGreaterThan(Math.abs(tilt(q, 0.5)));
  });

  it('is shared by every livery of a type', () => {
    expect(wingRelief({ ...meta })).toBe(t);
  });
});
