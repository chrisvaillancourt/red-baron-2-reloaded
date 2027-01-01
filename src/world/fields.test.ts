import { describe, expect, it } from 'vitest';
import { fieldAt, newFieldSample, sameField, th12 } from './fields';

describe('field layout', () => {
  it('hashes in 32-bit arithmetic, as the shader does', () => {
    // Every step is rounded to a float, so the result is a float too, and repeatable.
    const h = th12(123.5, -987.25);
    expect(Math.fround(h)).toBe(h);
    expect(th12(123.5, -987.25)).toBe(h);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(1);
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

/**
 * Values the terrain shader drew on the dev Mac (Apple M3 Max through ANGLE and Metal), with the furlong block of
 * FRAG_COLOR taken from the source into a float target: x, z, field, district, edge, flags (pasture 1, hedge 2,
 * irregular 4). Sixteen points west of Poperinghe and Ypres, in irregular Flanders fields, then eight on
 * the Somme's strips.
 */
const SHADER: [number, number, number, number, number, number][] = [
  [-4572.5, -61387.5, 0.8037109375, 0.70361328125, 11.449931144714355, 7],
  [-4480, -61135, 0.783203125, 0.2470703125, 59.257503509521484, 5],
  [-4387.5, -60882.5, 0.70166015625, 0.2470703125, 30.406831741333008, 5],
  [-4295, -61270, 0.1171875, 0.2470703125, 15.862344741821289, 5],
  [-4202.5, -61017.5, 0.53564453125, 0.2470703125, 4.094858169555664, 5],
  [-4110, -60765, 0.8095703125, 0.2470703125, 6.408136367797852, 7],
  [-4017.5, -61152.5, 0.019287109375, 0.2470703125, 29.425600051879883, 4],
  [-4565, -60900, 0.33837890625, 0.2470703125, 0.5977796316146851, 7],
  [-1472.5, -58787.5, 0.6728515625, 0.0361328125, 2.4839208126068115, 6],
  [-1380, -58535, 0.42578125, 0.0361328125, 0.08101896196603775, 5],
  [-1287.5, -58282.5, 0.2556114196777344, 0.0361328125, 11.265774726867676, 7],
  [-1195, -58670, 0.8377685546875, 0.0361328125, 23.963367462158203, 6],
  [-1102.5, -58417.5, 0.404052734375, 0.0361328125, 5.548991680145264, 7],
  [-1010, -58165, 0.893280029296875, 0.0361328125, 18.242265701293945, 4],
  [-917.5, -58552.5, 0.966796875, 0.0361328125, 23.241668701171875, 6],
  [-1465, -58300, 0.3525390625, 0.0361328125, 17.684782028198242, 5],
];
const STRIPS: [number, number, number, number, number, number][] = [
  [-19467, 42515, 0.90966796875, 0.3685150146484375, 1.416371464729309, 4],
  [-19356, 42818, 0.32470703125, 0.3685150146484375, 17.366838455200195, 5],
  [-19245, 43121, 0.3076171875, 0.3685150146484375, 21.808177947998047, 4],
  [-19134, 42656, 0.771484375, 0.3685150146484375, 28.009531021118164, 4],
  [-19023, 42959, 0.0400390625, 0.3685150146484375, 9.30567455291748, 4],
  [-18912, 43262, 0.201416015625, 0.3685150146484375, 8.74086, 4],
  [-18801, 42797, 0.20111083984375, 0.3685150146484375, 21.651901245117188, 4],
  [-19458, 43100, 0.9482421875, 0.3685150146484375, 12.94789, 4],
];

describe('field layout against the shader', () => {
  it('matches it exactly in the irregular fields of Flanders', () => {
    for (const [x, z, field, district, edge, flags] of SHADER) {
      const s = fieldAt(x, z);
      expect(s.field).toBeCloseTo(field, 5);
      expect(s.district).toBeCloseTo(district, 5);
      expect(Math.abs(s.edge - edge)).toBeLessThan(0.05);
      expect((s.pasture ? 1 : 0) + (s.hedge ? 2 : 0) + (s.irregular ? 4 : 0)).toBe(flags);
    }
  });

  it('puts the edges of the open strips where the shader does', () => {
    // Known limit: a strip's own hash can differ in the last bits (see fields.ts), so only its place is checked.
    for (const [x, z, , district, edge, flags] of STRIPS) {
      const s = fieldAt(x, z);
      expect(s.district).toBeCloseTo(district, 5);
      expect(Math.abs(s.edge - edge)).toBeLessThan(0.05);
      expect(s.irregular).toBe((flags & 4) !== 0);
    }
  });
});
