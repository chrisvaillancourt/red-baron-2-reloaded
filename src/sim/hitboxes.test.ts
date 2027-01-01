import { describe, expect, it } from 'vitest';
import { AIRCRAFT_LIST, getAircraft } from '../data/aircraft';
import { crewStations, stationEye } from '../data/crew';
import { getHitModel, traceRound, type ZoneBox } from './hitboxes';
import { TEST_TWIN } from './testing/fixtures';

const inside = (b: ZoneBox, p: readonly number[]) => [0, 1, 2].every((i) => p[i] >= b.min[i] && p[i] <= b.max[i]);

describe('hit boxes', () => {
  it.each([false, true])('traces each same-id spec against its own wings (variant first: %s)', (variantFirst) => {
    const original = { ...getAircraft('sopwith_camel') };
    const variant = { ...original, geometry: { ...original.geometry, span: original.geometry.span * 2 } };
    const specs = variantFirst ? [variant, original] : [original, variant];
    for (const spec of specs) getHitModel(spec);
    const x = original.geometry.span * 0.75;
    const from = { x, y: -5, z: 0 };
    const to = { x, y: 5, z: 0 };
    expect(traceRound(getHitModel(original), from, to, () => true, true)).toBeNull();
    const hit = traceRound(getHitModel(variant), from, to, () => true, true);
    expect(hit?.crossed.map((zone) => zone.zone)).toContain('rightWing');
  });

  it('existing types keep one gunner box and one engine box, with no per-station or per-engine tags', () => {
    for (const spec of AIRCRAFT_LIST) {
      // Types with their own stations or two engines get tagged boxes (the next tests).
      if (spec.crewStations || (spec.performance.engineCount ?? 1) > 1) continue;
      const hm = getHitModel(spec);
      expect(
        hm.zones.filter((z) => z.zone === 'engine'),
        spec.id,
      ).toHaveLength(1);
      expect(
        hm.zones.filter((z) => z.zone === 'gunner'),
        spec.id,
      ).toHaveLength(spec.geometry.crew >= 2 ? 1 : 0);
      for (const z of hm.zones) {
        expect(z.crewIndex, spec.id).toBeUndefined();
        expect(z.station, spec.id).toBeUndefined();
        expect(z.engineIndex, spec.id).toBeUndefined();
      }
    }
  });

  it('every type has a gunner box per station and an engine box per engine, within its span and length', () => {
    for (const spec of AIRCRAFT_LIST) {
      const hm = getHitModel(spec);
      const gunners = hm.zones.filter((z) => z.zone === 'gunner');
      const engines = hm.zones.filter((z) => z.zone === 'engine');
      const crew = crewStations(spec).filter((s) => s.crewIndex > 0);
      if (spec.crewStations) {
        // One box per station, tagged with its man (the F.E.2b's pillar gun has its own).
        expect(gunners, spec.id).toHaveLength(crew.length);
        for (const st of crew) {
          const b = gunners.filter((z) => z.station === st.id);
          expect(b, `${spec.id} ${st.id}`).toHaveLength(1);
          expect(b[0].crewIndex, `${spec.id} ${st.id}`).toBe(st.crewIndex);
        }
      } else {
        expect(gunners, spec.id).toHaveLength(crew.length ? 1 : 0);
      }
      const n = spec.performance.engineCount ?? 1;
      expect(engines, spec.id).toHaveLength(n);
      if (n > 1) expect(engines.map((e) => e.engineIndex).sort(), spec.id).toEqual([...Array(n).keys()]);
      // Check whole boxes, not just their centres. Vertical placement against the shipped
      // fuselage and nacelle meshes is covered by damageGeometry.test.ts.
      for (const b of [...gunners, ...engines]) {
        const what = `${spec.id} ${b.zone} ${b.station ?? b.engineIndex ?? ''}`;
        expect(b.min[0], what).toBeGreaterThanOrEqual(-spec.geometry.span / 2);
        expect(b.max[0], what).toBeLessThanOrEqual(spec.geometry.span / 2);
        expect(b.min[2], what).toBeGreaterThanOrEqual(-spec.geometry.length * 0.7);
        expect(b.max[2], what).toBeLessThanOrEqual(spec.geometry.length * 0.7);
      }
    }
  });

  it('explicit stations get a gunner box each, at their guns, tagged with the crew member', () => {
    const hm = getHitModel(TEST_TWIN);
    const gunners = hm.zones.filter((z) => z.zone === 'gunner');
    const stations = crewStations(TEST_TWIN).filter((s) => s.crewIndex > 0);
    expect(gunners).toHaveLength(stations.length);
    for (const st of stations) {
      const box = gunners.find((z) => z.station === st.id)!;
      expect(box, st.id).toBeDefined();
      expect(box.crewIndex).toBe(st.crewIndex);
      // A gunless station (the bombsight) stands at its own eye point.
      const gun = st.guns.length ? TEST_TWIN.guns[st.guns[0]].position : st.eye!;
      // The man stands at his gun: the box spans its fore-aft position and lies within 1.5 m of it.
      expect(box.min[2]).toBeLessThanOrEqual(gun[2] + 0.36);
      expect(box.max[2]).toBeGreaterThanOrEqual(gun[2]);
      expect(Math.abs((box.min[1] + box.max[1]) / 2 - gun[1])).toBeLessThan(1.5);
    }
    // The nose gunner is well ahead of the rear gunner's two positions.
    const z = (id: string) => gunners.find((g) => g.station === id)!.min[2];
    expect(z('nose')).toBeLessThan(z('dorsal') - 3);
  });

  it('twins have an engine box on each nacelle and none in the nose', () => {
    const hm = getHitModel(TEST_TWIN);
    const engines = hm.zones.filter((z) => z.zone === 'engine');
    expect(engines).toHaveLength(2);
    const x = TEST_TWIN.geometry.nacelleOffsetX!;
    const left = engines.find((e) => e.engineIndex === 0)!;
    const right = engines.find((e) => e.engineIndex === 1)!;
    expect(inside(left, [-x, 0, (left.min[2] + left.max[2]) / 2])).toBe(true);
    expect(inside(right, [x, 0, (right.min[2] + right.max[2]) / 2])).toBe(true);
    expect(engines.some((e) => inside(e, [0, 0, (e.min[2] + e.max[2]) / 2]))).toBe(false);
  });
  it('uses explicit prone posture at a gunless bombsight, without relying on the station id', () => {
    const spec = {
      ...TEST_TWIN,
      crewStations: TEST_TWIN.crewStations!.map((s) => (s.id === 'observer' ? { ...s, posture: 'prone' as const } : s)),
    };
    const station = crewStations(spec).find((s) => s.id === 'observer')!;
    const [, y, z] = station.eye!;
    const occupied = (b: ZoneBox) => b.station === station.id;
    const body = traceRound(getHitModel(spec), { x: -2, y: y + 0.3, z }, { x: 2, y: y + 0.3, z }, occupied, true);
    expect(body?.damaged.map((h) => h.index)).toEqual([station.crewIndex]);
    expect(traceRound(getHitModel(spec), { x: -2, y: y - 0.8, z }, { x: 2, y: y - 0.8, z }, occupied, true)).toBeNull();
  });

  it('keeps unmarked stations standing, including a low eye and the pilot seat', () => {
    const model = getHitModel(TEST_TWIN);
    for (const station of crewStations(TEST_TWIN)) {
      const eye = stationEye(TEST_TWIN, station);
      if (!eye) continue;
      const [x, y, z] = eye;
      for (const height of [-0.9, 0]) {
        const trace = traceRound(
          model,
          { x: x - 2, y: y + height, z },
          { x: x + 2, y: y + height, z },
          (b) => (station.crewIndex === 0 ? b.zone === 'pilot' : b.station === station.id),
          true,
        );
        expect(
          trace?.damaged.map((h) => h.zone),
          station.id,
        ).toEqual([station.crewIndex === 0 ? 'pilot' : 'gunner']);
      }
    }
  });
});

describe('a round through the airframe', () => {
  const camel = getHitModel(getAircraft('sopwith_camel'));
  const L = getAircraft('sopwith_camel').geometry.length;
  const all = () => true;
  const zonesOf = (hits: { zone: string }[] | undefined) => (hits ?? []).map((h) => h.zone).sort();
  // Along the fuselage 0.1 m above the CG: through the cockpit, the fuel tank and the engine.
  const astern = (pathOrder: boolean) => traceRound(camel, { x: 0, y: 0.1, z: L }, { x: 0, y: 0.1, z: 0.5 * L }, all, pathOrder);
  const headOn = (pathOrder: boolean) => traceRound(camel, { x: 0, y: 0.1, z: -L }, { x: 0, y: 0.1, z: -0.3 * L }, all, pathOrder);

  it('from astern, in path order, damages the tail, fuselage, pilot and fuel tank on its way to the engine', () => {
    const tr = astern(true)!;
    expect(zonesOf(tr.crossed)).toEqual(expect.arrayContaining(['engine', 'fuelTank', 'fuselage', 'pilot', 'tail']));
    expect(zonesOf(tr.damaged)).toEqual(zonesOf(tr.crossed));
  });

  it('from astern, by the zone-list cut, damages only the engine (the tractor listing puts it first)', () => {
    expect(zonesOf(astern(false)!.damaged)).toEqual(['engine']);
  });

  it('head-on, the engine stops it in either rule: the cockpit behind it is spared', () => {
    for (const rule of [true, false]) {
      const tr = headOn(rule)!;
      expect(zonesOf(tr.crossed), String(rule)).toContain('pilot');
      expect(zonesOf(tr.damaged), String(rule)).not.toContain('pilot');
      expect(zonesOf(tr.damaged), String(rule)).toContain('engine');
    }
  });

  it('misses report null', () => {
    expect(traceRound(camel, { x: 0, y: 5, z: L }, { x: 0, y: 5, z: -L }, all, true)).toBeNull();
  });
});
