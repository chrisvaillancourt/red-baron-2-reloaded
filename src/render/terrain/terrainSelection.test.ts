/**
 * Which chunks are asked for, drawn and unloaded, frame by frame, along one camera path through every
 * rule: splitting and merging, stand-ins while chunks are on their way, the far edge, the cache
 * limit and a change of date. The chunks are stubs and the answers come at a fixed pace, so nothing but
 * the selection rules moves these figures. After a deliberate change to the rules, check the counts
 * make sense and paste in the new record.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Mesh, MeshBasicMaterial, PerspectiveCamera } from 'three';
import { installFakeWorkers } from '../testing/fakeWorkers';
import type { ChunkRequest } from './chunkBuilder';
import { TerrainSystem } from './terrainSystem';

vi.mock('./chunkBuilder', async (original) => ({
  ...(await original<typeof import('./chunkBuilder')>()),
  buildChunk: (r: ChunkRequest) => {
    // Uneven ground: a chunk's height range counts towards its distance.
    const minY = Math.abs((r.cx * 7 + r.cz * 13) % 311);
    return {
      id: r.id,
      positions: new Float32Array(3),
      normals: new Float32Array(3),
      land: new Float32Array(4),
      front: new Float32Array(2),
      minY,
      maxY: minY + r.size / 100,
    };
  },
}));

afterEach(() => void vi.unstubAllGlobals());

/** Short text digest (FNV-1a). */
function digest(lines: string[]): string {
  let h = 0x811c9dc5;
  for (const c of lines.join('\n')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

describe('terrain chunk selection', () => {
  it('asks for, draws and unloads the same chunks along a recorded path', async () => {
    const workers = await installFakeWorkers<ChunkRequest>();
    const terrain = new TerrainSystem(new MeshBasicMaterial(), '1917-04-01', {
      maxLevel: 8,
      splitFactor: 1.1,
      maxCached: 150,
      workers: 2,
      farDistance: 60_000,
    });
    const camera = new PerspectiveCamera();
    const at = camera.position.set(1000, 1500, 700);

    let last = 0;
    let frame = 0;
    /** Fly `frames` frames moving by (dx, dy, dz) each, and sum up what happened. */
    const leg = (name: string, frames: number, dx: number, dy: number, dz: number) => {
      const trace: string[] = [];
      let asked = 0;
      let unloaded = 0;
      let before = new Set(terrain.group.children);
      for (let f = 0; f < frames; f++) {
        at.set(at.x + dx, at.y + dy, at.z + dz);
        camera.updateMatrixWorld();
        terrain.update(camera);
        const requests = workers
          .flatMap((w) => w.inbox)
          .filter((r) => r.id > last)
          .sort((a, b) => a.id - b.id);
        last = requests.at(-1)?.id ?? last;
        asked += requests.length;
        const chunks = terrain.group.children as Mesh[];
        const now = new Set<unknown>(chunks);
        for (const c of before) if (!now.has(c)) unloaded++;
        const drawn = chunks
          .filter((c) => c.visible)
          .map((c) => c.name)
          .sort();
        expect(terrain.drawnCount).toBe(drawn.length);
        trace.push(requests.map((r) => `${r.size}:${r.cx}:${r.cz}`).join(), drawn.join(), chunks.map((c) => c.name).join());
        // One answer from each worker a frame, and none every fourth.
        if (++frame % 4) workers.forEach((w) => w.answer(1));
        before = new Set(chunks);
      }
      return `${name}: ${asked} asked, ${unloaded} unloaded, ${terrain.drawnCount} drawn, ${terrain.pendingCount} pending, ${digest(trace)}`;
    };

    const record = [
      leg('arrive', 250, 0, 0, 0),
      leg('hang about', 60, 0.4, 0, 0.3),
      leg('cruise', 300, 25, 0, 10),
      leg('climb', 60, 20, 80, 0),
      leg('dive', 60, 20, -95, 0),
      leg('dash', 400, 120, 0, -60),
      (at.set(1000, 1500, 700), leg('back at the start', 200, 0, 0, 0)),
      // Chunks unloaded and loaded again count as new when it comes to unloading.
      (at.set(14_000, 1500, 9000), leg('a short hop', 90, 0, 0, 0)),
      (at.set(1000, 1500, 700), leg('and back', 90, 0, 0, 0)),
      (at.set(-40_000, 1500, 30_000), leg('off again', 200, 0, 0, 0)),
      (terrain.setDate('1918-04-10'), leg('another date', 250, 5, 0, 0)),
    ];
    expect(record).toEqual([
      'arrive: 222 asked, 0 unloaded, 166 drawn, 0 pending, 8894b716',
      'hang about: 0 asked, 0 unloaded, 166 drawn, 0 pending, b6841d61',
      'cruise: 90 asked, 112 unloaded, 63 drawn, 0 pending, a22b155e',
      'climb: 0 asked, 44 unloaded, 87 drawn, 0 pending, 4689e7d8',
      'dive: 38 asked, 4 unloaded, 60 drawn, 12 pending, 60ce1635',
      'dash: 600 asked, 564 unloaded, 49 drawn, 11 pending, b4187b96',
      'back at the start: 186 asked, 188 unloaded, 166 drawn, 0 pending, 0b7a6f38',
      'a short hop: 100 asked, 124 unloaded, 147 drawn, 0 pending, 14e65a72',
      'and back: 124 asked, 98 unloaded, 166 drawn, 0 pending, d16ffaa4',
      'off again: 164 asked, 183 unloaded, 150 drawn, 0 pending, f8862b8a',
      'another date: 203 asked, 8 unloaded, 144 drawn, 0 pending, f0df2c80',
    ]);
  });
});
