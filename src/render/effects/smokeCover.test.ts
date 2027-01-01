/**
 * Smoke must not make an aircraft harder or easier to hit (visuals plan step 7): the AI doesn't see smoke, so
 * what covers the player's view of a damaged target stays about as it was. This measures the smoke between a chase
 * camera and the aircraft it follows, as the sum of each particle's opacity times how much of its disc the sight
 * line crosses, and compares it with the same measure of the trail before step 7 (recorded from 12e3373).
 * Flames are left out here: they cover what is behind them, where the old ones only brightened it, so a sum of
 * opacities can't compare the two. burningTarget.dom.test.ts measures them in the composited picture instead, and
 * holds a burning aircraft's visibility to within 10 points of the old flames' (D-149).
 */
import { PerspectiveCamera, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorldQuery } from '../../core/interfaces';
import type { AircraftEntity } from '../../core/types';
import { EffectsSystem } from './effectsSystem';
import { FLAME_SHAPE } from './particles';

/** The cover measured at 12e3373 with this same test's flight and seeds (see `cover`). */
const BEFORE = { burning: 28.17, smoking: 9.48 };

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Fly a damaged aircraft straight and level at 50 m/s for 8 s, a chase camera `back` metres behind and 3 above. */
function cover(kind: 'burning' | 'smoking', back: number, seed: number): number {
  vi.spyOn(Math, 'random').mockImplementation(seeded(seed));
  const fx = new EffectsSystem(6000, () => 'allied');
  const ac = {
    id: 7,
    state: { position: new Vector3(0, 1000, 0), velocity: new Vector3(0, 0, -50), onGround: false },
    damage: { smoking: kind === 'smoking', onFire: kind === 'burning', engineDead: false },
    outcome: null,
  } as unknown as AircraftEntity;
  const world = { aircraft: [ac], groundHeightAt: () => 0 } as unknown as WorldQuery;
  const cam = new PerspectiveCamera();
  const dt = 1 / 60;
  for (let t = 0; t < 8; t += dt) {
    ac.state.position.z -= 50 * dt;
    cam.position.set(0, 1003, ac.state.position.z + back);
    cam.updateMatrixWorld();
    fx.update(dt, cam, world, []);
  }
  const g = (fx as unknown as { smoke: { mesh: { geometry: { getAttribute(n: string): { array: Float32Array } } }; count: number } }).smoke;
  const P = g.mesh.geometry.getAttribute('iPos').array;
  const C = g.mesh.geometry.getAttribute('iCol').array;
  const M = g.mesh.geometry.getAttribute('iMisc').array;
  const a = cam.position.clone();
  const b = ac.state.position.clone();
  const ab = b.clone().sub(a);
  const len2 = ab.lengthSq();
  const p = new Vector3();
  let sum = 0;
  for (let i = 0; i < g.count; i++) {
    p.set(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]);
    const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / len2));
    const d = p.distanceTo(a.clone().addScaledVector(ab, t));
    const r = P[i * 4 + 3];
    if (d < r && M[i * 4 + 1] !== FLAME_SHAPE) sum += C[i * 4 + 3] * (1 - (d / r) ** 2);
  }
  vi.restoreAllMocks();
  return sum;
}

const mean = (kind: 'burning' | 'smoking') => {
  let s = 0;
  for (let seed = 1; seed <= 6; seed++) s += cover(kind, 150, seed);
  return s / 6;
};

describe('smoke between a chase camera and a damaged aircraft', () => {
  afterEach(() => vi.restoreAllMocks());
  it('covers a burning aircraft about as much as before step 7', () => {
    const now = mean('burning');
    process.stdout.write(`smoke cover, burning: ${now.toFixed(3)} (before ${BEFORE.burning})\n`);
    expect(now).toBeGreaterThan(BEFORE.burning * 0.85);
    expect(now).toBeLessThan(BEFORE.burning * 1.15);
  });
  it('covers a smoking aircraft about as much as before step 7', () => {
    const now = mean('smoking');
    process.stdout.write(`smoke cover, smoking: ${now.toFixed(3)} (before ${BEFORE.smoking})\n`);
    expect(now).toBeGreaterThan(BEFORE.smoking * 0.85);
    expect(now).toBeLessThan(BEFORE.smoking * 1.15);
  });
});
