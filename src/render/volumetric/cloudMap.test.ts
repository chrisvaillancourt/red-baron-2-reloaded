/**
 * The cloud map's rebuild while flying (cloudShape.ts CloudMap): in steps of about a millisecond and a half, the old
 * map in use until the new one is complete, and the same map as one built at once.
 */
import { describe, expect, it } from 'vitest';
import { buildQuickMission } from '../../campaign/quickMission';
import { QUICK_DEFAULTS } from '../../data/quickDefaults';
import { CloudField } from '../../world/clouds';
import { QUALITY } from '../quality';
import { CloudMap, MAP_N, mapSpan } from './cloudShape';

const field = (cover: number) => new CloudField(buildQuickMission({ ...QUICK_DEFAULTS, cloudCover: cover }, 1).weather);

describe('the cloud map rebuilt over frames', () => {
  it.each(['high', 'ultra'] as const)('%s: no step over about 2 ms, and the same map as at once', (preset) => {
    const f = field(0.55);
    const span = mapSpan(QUALITY[preset].cloudRadius);
    const map = new CloudMap(span);
    map.build(f, 0, 0);
    // Warm: the first builds run before the engine has compiled the loops.
    for (let i = 1; i < 4; i++) map.build(f, 3200 * i, 0);
    map.build(f, 0, 0);
    const before = { rect: map.rect.clone(), data: map.texture.image.data, v: map.values.slice() };
    map.begin(f, 3200, 0);
    let steps = 0;
    let longest = 0;
    while (!map.step(1.5)) {
      steps++;
      longest = Math.max(longest, map.longestStepMs);
      // Until it is complete, the map in use is the old one.
      expect(map.rect.equals(before.rect)).toBe(true);
      expect(map.texture.image.data).toBe(before.data);
      expect(map.values).toEqual(before.v);
    }
    longest = Math.max(longest, map.longestStepMs);
    process.stdout.write(`${preset}: ${steps + 1} steps, longest ${longest.toFixed(2)} ms, all ${map.lastBuildMs.toFixed(1)} ms\n`);
    // Spread over frames: more than a few steps. The time of a step is held to about 2 ms with PERF_STRICT=1 (1.6–1.8 ms
    // on the M3 Max alone); a loaded machine (the full suite's parallel workers) stretched one to 14 ms.
    expect(steps).toBeGreaterThan(8);
    if (process.env.PERF_STRICT === '1') expect(longest).toBeLessThan(2.5);
    // The same as a map built at once there.
    const once = new CloudMap(span);
    once.build(f, 3200, 0);
    expect(map.rect.equals(once.rect)).toBe(true);
    expect(map.texture.image.data).toEqual(once.texture.image.data);
    expect(map.aux.image.data).toEqual(once.aux.image.data);
    map.dispose();
    once.dispose();
  });

  it('keeps the texels where both maps cover the ground: nothing moves at the change', () => {
    const f = field(0.55);
    const map = new CloudMap(mapSpan(QUALITY.high.cloudRadius));
    map.build(f, 0, 0);
    const a: [number, number, number, number] = [0, 0, 0, 0];
    const b: [number, number, number, number] = [0, 0, 0, 0];
    const points: number[][] = [];
    for (let i = 0; i < 400; i++) points.push([(((i * 7919) % 1000) / 1000 - 0.5) * 30000, (((i * 104729) % 1000) / 1000 - 0.5) * 30000]);
    const old = points.map(([x, z]) => [...map.sample(x, z, a)]);
    map.begin(f, 3200, 0);
    while (!map.step(1.5));
    for (let i = 0; i < points.length; i++) {
      map.sample(points[i][0], points[i][1], b);
      for (let c = 0; c < 4; c++) expect(b[c]).toBeCloseTo(old[i][c], 6);
    }
    map.dispose();
  });

  it('is empty on its outermost texels, which the march reads beyond the map', () => {
    const map = new CloudMap(mapSpan(QUALITY.high.cloudRadius));
    map.build(field(0.9), 0, 0);
    for (let t = 0; t < MAP_N; t++)
      for (const k of [t, (MAP_N - 1) * MAP_N + t, t * MAP_N, t * MAP_N + MAP_N - 1]) expect(map.values[k * 4]).toBe(-3);
    map.dispose();
  });
});
