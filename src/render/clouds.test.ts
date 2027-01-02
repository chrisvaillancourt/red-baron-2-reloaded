import { Mesh, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Weather } from '../core/types';
import { seasonalWeather } from '../campaign/weather';
import { Rng } from '../campaign/rng';
import { CLOUD_CELL, CloudField, SIGHT_MIN_TRANSMITTANCE, bodyDensity, cloudHash } from '../world/clouds';
import { CloudLayer, inCloudWhiteOut, puffsOf, type Puff } from './clouds';
import { QUALITY } from './quality';

const OVERCAST: Weather = { cloudCover: 1, cloudBaseM: 1900, cloudTopM: 2700, wind: [0, 0, 0], visibilityM: 30_000, turbulence: 0 };

/** The two overcast sheets in the order they are drawn: by renderOrder alone, or the order hangs on the view. */
function sheets(altitude: number, pitchDeg: number): { y: number; order: number }[] {
  // The sprite clouds: the volumetric presets draw no sheets.
  const clouds = new CloudLayer(QUALITY.low);
  clouds.setWeather(OVERCAST, new Vector3(0.9, 0.2, 0).normalize(), 1);
  const camera = new PerspectiveCamera(70, 2, 0.5, 60_000);
  camera.position.set(300, altitude, -200);
  camera.rotation.x = (pitchDeg * Math.PI) / 180;
  camera.updateMatrixWorld();
  clouds.update(0.016, camera, 0);
  return clouds.group.children
    .filter(
      (o): o is Mesh =>
        o instanceof Mesh && o.visible && o.material !== undefined && (o.material as { name?: string }).name === 'CloudDeck',
    )
    .map((m) => ({ y: m.position.y, order: m.renderOrder }))
    .sort((a, b) => a.order - b.order);
}

describe('the two overcast sheets', () => {
  it.each([-60, -2, 2, 60])('are drawn far one first from below and from above, nose at %i degrees', (pitch) => {
    for (const altitude of [500, 1800, 3000, 5000]) {
      const [first, last] = sheets(altitude, pitch);
      expect(first.order, `${altitude} m`).toBeLessThan(last.order);
      expect(Math.abs(first.y - altitude), `${altitude} m`).toBeGreaterThan(Math.abs(last.y - altitude));
    }
  });
});

describe('the billboard clouds', () => {
  // What hides a pilot (world/clouds.ts) is what the player sees on the presets without the volumetric clouds: along
  // sight lines between two points in clear air that graze and cross cloud bodies, the puffs must cover what the AI
  // can't see through, and leave clear what it can. The weather spans what the Quick Mission generator makes, and the
  // campaign's thin layers (weather.ts: from 90 m).
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  /** The puff shader's opacity at uv (offset from the centre over the radius), its edge noise at the mean. */
  const puffAlpha = (uv: number) => (uv >= 1 ? 0 : (1 - smooth(0.3, 0.76, uv)) * 0.92);

  /** How much of a line from a to e is left by the puffs, as the camera at a sees them. */
  function seenAlong(near: Puff[], a: number[], e: number[]): number {
    const len = Math.hypot(e[0] - a[0], e[1] - a[1], e[2] - a[2]);
    const d = [(e[0] - a[0]) / len, (e[1] - a[1]) / len, (e[2] - a[2]) / len];
    let seen = 1;
    for (const p of near) {
      const rx = p.x - a[0];
      const ry = p.y - a[1];
      const rz = p.z - a[2];
      const along = rx * d[0] + ry * d[1] + rz * d[2];
      if (along <= 0 || along >= len) continue;
      const uv = Math.hypot(rx - along * d[0], ry - along * d[1], rz - along * d[2]) / p.r;
      seen *= 1 - puffAlpha(uv) * smooth(0.6 * p.r, 2.2 * p.r, Math.hypot(rx, ry, rz));
    }
    return seen;
  }

  const LAYERS = [
    [1500, 2600],
    [1500, 3400],
    [1710, 3014],
    [1900, 3000],
    [2300, 2700],
    [2300, 3400],
  ];
  const THIN = [90, 150, 250, 400].map((h) => [1900, 1900 + h]);

  /**
   * Lines that graze and cross the bodies (`lines`, `agree`, `opaqueShown`, `clearHidden`), and level lines 4 km
   * long just above every cloud of the layer or just below a body's base, in clear air for the AI (`edges`, and how
   * many of them the puffs hide, `edgeHidden`).
   */
  function survey(layers: number[][], covers: number[]) {
    let edges = 0;
    let edgeHidden = 0;
    let lines = 0;
    let agree = 0;
    let clearHidden = 0;
    let opaque = 0;
    let opaqueShown = 0;
    let puffs = 0;
    let overdraw = 0;
    for (const cloudCover of covers)
      for (const [cloudBaseM, cloudTopM] of layers) {
        const w: Weather = { cloudCover, cloudBaseM, cloudTopM, wind: [4, 0, -1], visibilityM: 30_000, turbulence: 0.15 };
        const f = new CloudField(w);
        let k = 0;
        for (let i = -3; i < 3; i++)
          for (let j = -3; j < 3; j++) {
            const near: Puff[] = [];
            for (let a = -1; a <= 1; a++)
              for (let b = -1; b <= 1; b++) for (const body of f.bodiesInCell(i + a, j + b)) near.push(...puffsOf(body));
            for (const body of f.bodiesInCell(i, j)) {
              for (const p of puffsOf(body)) {
                puffs++;
                // The quad is two radii across.
                overdraw += (2 * p.r) ** 2;
              }
              for (let r = 0; r < 16; r++) {
                const h = (q: number) => cloudHash(k, r, q + 900);
                k++;
                const mid = (body.floor + body.crown) / 2;
                const A = [body.cx + (h(1) - 0.5) * 4000, mid + (h(2) - 0.5) * 900, body.cz + (h(3) - 0.5) * 4000];
                const C = [
                  body.cx + (h(4) - 0.5) * body.reach * 1.6,
                  body.floor + h(5) * (body.crown - body.floor) * 1.15,
                  body.cz + (h(6) - 0.5) * body.reach * 1.6,
                ];
                const E = [2 * C[0] - A[0], 2 * C[1] - A[1], 2 * C[2] - A[2]];
                // Just above the layer (the AI's clouds end 100 m over its top) or just below this body's base.
                const y = h(7) < 0.5 ? Math.max(cloudTopM + 100, body.crown) + h(8) * 100 : body.floor - 20 - h(8) * 100;
                const az = h(9) * Math.PI * 2;
                const P = [body.cx + (h(10) - 0.5) * body.reach * 1.2, y, body.cz + (h(11) - 0.5) * body.reach * 1.2];
                const a = [P[0] - Math.cos(az) * 2000, y, P[2] - Math.sin(az) * 2000];
                const e = [P[0] + Math.cos(az) * 2000, y, P[2] + Math.sin(az) * 2000];
                if (f.transmittance(a[0], a[1], a[2], e[0], e[1], e[2], 0) > 0.999) {
                  edges++;
                  if (seenAlong(near, a, e) < SIGHT_MIN_TRANSMITTANCE) edgeHidden++;
                }
                if (f.densityAt(A[0], A[1], A[2], 0) > 0 || f.densityAt(E[0], E[1], E[2], 0) > 0) continue;
                const ai = f.transmittance(A[0], A[1], A[2], E[0], E[1], E[2], 0);
                // The camera at A looks at E, so each quad faces along the line.
                const seen = seenAlong(near, A, E);
                if (ai > 0.999 && seen > 0.999) continue;
                lines++;
                if (ai < SIGHT_MIN_TRANSMITTANCE === seen < SIGHT_MIN_TRANSMITTANCE) agree++;
                else if (seen < SIGHT_MIN_TRANSMITTANCE) clearHidden++;
                if (ai < 0.1) {
                  opaque++;
                  if (seen > 0.5) opaqueShown++;
                }
              }
            }
          }
      }
    return {
      lines,
      agree: agree / lines,
      clearHidden: clearHidden / lines,
      opaqueShown: opaqueShown / opaque,
      puffs,
      overdraw,
      edges,
      edgeHidden: edgeHidden / edges,
    };
  }

  it('cover what the AI cannot see through and leave clear air clear, with no more puffs or overdraw', () => {
    const s = survey(LAYERS, [0.35, 0.55]);
    expect(s.lines).toBeGreaterThan(3000);
    // With puffs centred partway up each dome (e6d57cb) 61 % agreed, and a third of the lines the AI found opaque
    // showed an aircraft at more than half its contrast, most through the crowns.
    expect(s.agree).toBeGreaterThan(0.815);
    expect(s.opaqueShown).toBeLessThan(0.11);
    expect(s.clearHidden).toBeLessThan(0.05);
    // The live game before D-154 (a425434) agreed 64 % with its own AI's clouds and showed 24 %, with 13,122 puffs and
    // 10,828 km² of quads here; e6d57cb drew 7,900 puffs with quads 2.5 radii across, 5,889 km².
    expect(s.puffs).toBeLessThanOrEqual(7900);
    expect(s.overdraw / 1e6).toBeLessThan(5889);
  });

  it('hide nothing above the layer or below its base', () => {
    // Puffs sized to a wide, low dome stood far over its crown: 22 % of these lines were hidden (e6d57cb's
    // follow-up, 4728fe7), 34 % over the thin layers.
    const s = survey(LAYERS, [0.35, 0.55]);
    expect(s.edges).toBeGreaterThan(3000);
    expect(s.edgeHidden).toBeLessThan(0.03);
    const thin = survey(THIN, [0.3, 0.55]);
    expect(thin.edges).toBeGreaterThan(3000);
    expect(thin.edgeHidden).toBeLessThan(0.01);
    // Over the thin layers the puffs still cover what the AI can't see through.
    expect(thin.agree).toBeGreaterThan(0.8);
    expect(thin.opaqueShown).toBeLessThan(0.11);
    expect(thin.clearHidden).toBeLessThan(0.05);
  });

  it('leave an aircraft above a thin layer in sight (the second review: cover 0.3, a 103 m layer)', () => {
    const w = seasonalWeather('1918-08-06', new Rng(13));
    expect([w.cloudCover, w.cloudBaseM, w.cloudTopM]).toEqual([0.3, 1900, 2003]);
    const f = new CloudField(w);
    const near: Puff[] = [];
    const [x, y, z] = [6290.06, 2113, 11535.95];
    const [ix, iz] = [Math.floor(x / CLOUD_CELL), Math.floor(z / CLOUD_CELL)];
    for (let a = -2; a <= 2; a++)
      for (let b = -2; b <= 2; b++) for (const body of f.bodiesInCell(ix + a, iz + b)) near.push(...puffsOf(body));
    expect(f.transmittance(x, y, z, x + 3200, y, z, 0)).toBeGreaterThan(0.999);
    expect(seenAlong(near, [x, y, z], [x + 3200, y, z])).toBeGreaterThan(0.9);
  });

  it('put every puff inside its heap', () => {
    const w: Weather = { cloudCover: 0.55, cloudBaseM: 1400, cloudTopM: 2400, wind: [0, 0, 0], visibilityM: 30_000, turbulence: 0 };
    const f = new CloudField(w);
    let bodies = 0;
    for (let ix = -2; ix <= 2; ix++)
      for (let iz = -2; iz <= 2; iz++)
        for (const b of f.bodiesInCell(ix, iz)) {
          bodies++;
          for (const p of puffsOf(b)) {
            expect(bodyDensity(b, p.x, p.y, p.z), `puff of body ${ix},${iz},${b.c}`).toBeGreaterThan(0);
            expect(p.y).toBeGreaterThanOrEqual(b.floor);
          }
        }
    expect(bodies).toBeGreaterThan(10);
  });
});

describe('the white-out inside a cloud', () => {
  it('thickens the haze to the cloud colour with the billboard clouds', () => {
    expect(inCloudWhiteOut(0, false)).toEqual({ density: 0, colorShare: 0 });
    const w = inCloudWhiteOut(1, false);
    expect(w.density).toBeCloseTo(0.012);
    expect(w.colorShare).toBe(1);
    expect(inCloudWhiteOut(0.4, false).colorShare).toBeCloseTo(0.6);
  });

  it('makes nothing each frame: one result object, written again', () => {
    const a = inCloudWhiteOut(0.4, false);
    const b = inCloudWhiteOut(0.8, false);
    expect(b).toBe(a);
    expect(b.density).toBeCloseTo(0.0096);
    expect(inCloudWhiteOut(0, false)).toBe(a);
  });

  it('is left to the march with the volumetric clouds: a fog would paint what the cloud hides a colour it does not have', () => {
    for (const inside of [0, 0.3, 1]) expect(inCloudWhiteOut(inside, true)).toEqual({ density: 0, colorShare: 0 });
  });
});
