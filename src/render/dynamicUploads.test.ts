/**
 * three r188 uploads every buffer marked DynamicDrawUsage again for every render() call, changed or not
 * (Attributes.update), and a frame has several (shadow map, scene, glow). The layers that rewrite
 * their buffers each set `needsUpdate` when they do, so none of them needs the mark.
 */
import { describe, expect, it } from 'vitest';
import { DynamicDrawUsage, Mesh, type Object3D } from 'three';
import { Tracers } from './effects/tracers';
import { ParticlePool } from './effects/particles';
import { CloudLayer } from './clouds';
import { QUALITY } from './quality';

function usages(root: Object3D): number[] {
  const out: number[] = [];
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    for (const a of Object.values(o.geometry.attributes)) out.push((a as { usage: number }).usage);
  });
  return out;
}

describe('buffers rewritten now and then', () => {
  it('are not marked dynamic, so they are uploaded only when they change', () => {
    const roots: Object3D[] = [new Tracers().mesh, new ParticlePool(100, false).mesh, new CloudLayer(QUALITY.high).group];
    for (const root of roots) {
      const u = usages(root);
      expect(u.length).toBeGreaterThan(0);
      expect(u).not.toContain(DynamicDrawUsage);
    }
  });
});
