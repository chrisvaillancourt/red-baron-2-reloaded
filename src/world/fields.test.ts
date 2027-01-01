import { describe, expect, it } from 'vitest';
import { fhash3, fhf, fieldAt, newFieldSample, sameField } from './fields';

describe('field layout', () => {
  it('hashes 32-bit integers, as the shader does with uint', () => {
    // Negative cells hash by their two's-complement bits, as uint(int) keeps them in GLSL.
    expect(fhash3(-3, 7, 4)).toBe(fhash3(0xfffffffd, 7, 4));
    const h = fhash3(12, -34, 9);
    expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true);
    expect(fhf(h)).toBe(Math.fround(fhf(h)));
    expect(fhf(0xffffffff)).toBeLessThan(1);
  });

  it("turns strips about the furlong's own corner, near the point, not the world origin", () => {
    // So a card's error in sine and cosine moves a line by millimeters, even 100 km out.
    const s = fieldAt(60000.5, -20000.25);
    expect(Math.abs(s.dcx * 1100 - 60000.5)).toBeLessThan(4000);
    expect(Math.abs(s.dcy * 1100 + 20000.25)).toBeLessThan(4000);
  });
  it('has small irregular hedged fields in Flanders and long open strips in Artois', () => {
    const s = newFieldSample();
    const share = (x0: number, z0: number) => {
      let irregular = 0,
        hedged = 0,
        n = 0;
      for (let i = 0; i < 40; i++)
        for (let j = 0; j < 40; j++) {
          fieldAt(x0 + i * 97, z0 + j * 89, s);
          n++;
          if (s.irregular) irregular++;
          if (s.hedge) hedged++;
        }
      return { irregular: irregular / n, hedged: hedged / n };
    };
    const flanders = share(-8000, -64000);
    const artois = share(-20000, 0);
    expect(flanders.irregular).toBeGreaterThan(0.6);
    expect(artois.irregular).toBeLessThan(0.15);
    expect(flanders.hedged).toBeGreaterThan(0.4);
    expect(artois.hedged).toBeLessThan(0.15);
  });

  it('measures the distance to the edge, zero where the field changes', () => {
    const a = newFieldSample();
    const b = newFieldSample();
    let crossings = 0;
    for (let i = 0; i < 2000; i++) {
      const x = -20000 + i * 1.5,
        z = 2000;
      fieldAt(x, z, a);
      fieldAt(x + 1.5, z, b);
      expect(a.edge).toBeGreaterThanOrEqual(0);
      if (!sameField(a, b)) {
        crossings++;
        // Both samples lie within a step of the edge between them.
        expect(Math.min(a.edge, b.edge)).toBeLessThan(1.5);
      }
    }
    expect(crossings).toBeGreaterThan(5);
  });
});
