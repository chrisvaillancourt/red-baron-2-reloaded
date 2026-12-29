/** Every strut, wire and leg meets the part it holds, on every aircraft (docs/models.md "Joints"). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { AIRCRAFT_LIST } from '../../data/aircraft';
import { looseEnds, loosePieces, modelIslands, wingRootGap, type Loose } from './testing/connections';

const MODELS = fileURLToPath(new URL('../../../public/models/', import.meta.url));

function parse(file: string): Promise<Object3D> {
  const buf = readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((res, rej) => new GLTFLoader().parse(ab as ArrayBuffer, '', (g) => res(g.scene), rej));
}

const list = (loose: Loose[]) => loose.map((l) => `${l.mesh} at ${l.at.toArray().map((n) => n.toFixed(2))}: ${(l.gap * 100).toFixed(1)} cm short`);

describe('aircraft parts are joined up', () => {
  for (const spec of AIRCRAFT_LIST) {
    it(spec.id, async () => {
      const parts = modelIslands(await parse(`${MODELS}${spec.id}.glb`));
      // Controls: the parts are found, and a lone part has nothing to hold on to.
      const struts = parts.filter((p) => p.mesh === 'Struts');
      expect(struts.length).toBeGreaterThan(3);
      expect(looseEnds([struts[0]], /^Struts$/).length).toBeGreaterThanOrEqual(2);

      expect(list(looseEnds(parts, /^(Struts|Wires)$/))).toEqual([]);
      // Legs may stop inside a wheel hub; only the tail skid's shoe hangs free.
      expect(list(looseEnds(parts, /^Undercarriage$/).filter((l) => l.gap > 0.08)).length).toBeLessThanOrEqual(1);
      expect(list(loosePieces(parts, /^(?!PropBlades|RotaryEngine|Pilot|Gunner|Gauge_|Bomb)/))).toEqual([]);
      expect(wingRootGap(parts, /^Wing_/)).toBe(0);
    });
  }
});
