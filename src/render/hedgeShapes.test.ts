import { describe, expect, it } from 'vitest';
import { farHedgeGeometry, hedgeGeometry } from './hedgeShapes';

describe('hedge shapes', () => {
  it('stay inside their length and near their width and height, and reach the ground', () => {
    for (const g of [hedgeGeometry(), farHedgeGeometry()]) {
      g.computeBoundingBox();
      const { min, max } = g.boundingBox!;
      // Along: a hedge that is longer than it was checked for could stand in a road or a gateway.
      expect(min.z).toBeGreaterThanOrEqual(-0.5);
      expect(max.z).toBeLessThanOrEqual(0.5);
      expect(min.y).toBe(0);
      expect(max.y).toBeLessThan(1.3);
      expect(Math.max(-min.x, max.x)).toBeLessThan(0.7);
    }
  });

  it('have every face pointing out, whichever way its square is cut', () => {
    const g = hedgeGeometry();
    const p = g.getAttribute('position');
    const idx = Array.from(g.getIndex()!.array);
    // A closed body but for its flat foot: seen from its middle line, every face turns away.
    for (let i = 0; i < idx.length; i += 3) {
      const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]].map((k) => [p.getX(k), p.getY(k), p.getZ(k)]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const m = [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3);
      const z = Math.max(-0.4, Math.min(0.4, m[2]));
      expect(n[0] * m[0] + n[1] * (m[1] - 0.05) + n[2] * (m[2] - z), `face ${i / 3}`).toBeGreaterThan(0);
    }
  });
});
