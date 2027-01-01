/**
 * What the names in an aircraft model mean (docs/models.md): which damage zone a part belongs
 * to, where bullet holes go, and which parts never move and so can be drawn together.
 */
import { Mesh, type Material, type Object3D } from 'three';
import { bakeStatic } from '../objects/bakeStatic';
import { GAUGE_KINDS } from './gauges';

export type ZoneGroup = 'leftWing' | 'rightWing' | 'tail' | 'fuselage' | 'engine';

/** The damage zone of a part, by the nearest name that says. */
export function zoneOf(obj: Object3D): ZoneGroup {
  for (let o: Object3D | null = obj; o; o = o.parent) {
    const n = o.name;
    if (/^(Wing_.*_L|Aileron_L)/.test(n)) return 'leftWing';
    if (/^(Wing_.*_R|Aileron_R)/.test(n)) return 'rightWing';
    if (/^(Stabilizer|Elevator|Fin|Rudder)/.test(n)) return 'tail';
    if (/^(Cowling|Engine|Firewall|Propeller|Fixed_engine)/.test(n)) return 'engine';
  }
  return 'fuselage';
}

/** The parts that break off on a structural failure, by the names of what goes with them. The lower wing stays. */
export const BREAKING_PARTS = {
  leftWing: /^(Wing_(Upper|Main|Middle)_L|Aileron_L)/,
  rightWing: /^(Wing_(Upper|Main|Middle)_R|Aileron_R)/,
  tail: /^(Stabilizer|Elevator|Fin|Rudder)/,
} as const;
export type BreakingPart = keyof typeof BREAKING_PARTS;

/** Whether bullet holes may be put on a mesh. Not on the guns: a hole is larger than a gunsight and would hide the target. */
export function takesHoles(mesh: Mesh): boolean {
  return (
    !/^(Aileron|Elevator|Rudder|Propeller|PropBlades|RotaryEngine|Bombs_|Guns|Gun_|Fixed_)/.test(mesh.name) &&
    !/Gauge|Pilot|Gunner|Cockpit|Detail/.test(mesh.name)
  );
}

/**
 * Parts that never move, break off or get hidden on their own. Anything not named here is left alone.
 * The `…Detail` meshes are the small parts seen up close (docs/models.md), which the distant version leaves out.
 */
const FIXED =
  /^(Fuselage|Coaming|Cowling|Engine(_[LR])?|Firewall|Struts|Wires|Undercarriage|Wheels|Guns|CockpitInterior|Gauge_\w+|CockpitDetail|EngineDetail|GearDetail)$/;

const FIXED_GAUGES = 'Fixed_Gauges';

/**
 * Draw a model's fixed parts as one mesh per material, under `root`. The parts stay where they
 * were, undrawn: bullet holes hang on them, and they are still found by name.
 */
export function bakeFixedParts(root: Object3D): void {
  const parts: Mesh[] = [];
  const baked = bakeStatic(root, (mesh) => {
    let o: Object3D | null = mesh;
    while (o && o !== root && !FIXED.test(o.name)) o = o.parent;
    if (!o || o === root || Array.isArray(mesh.material)) return null;
    parts.push(mesh);
    if (mesh.material.name.startsWith('Gauge')) return FIXED_GAUGES;
    // Paint chars with its zone; bare metal, wood and leather don't.
    return isLivery(mesh.material) ? `Fixed_${zoneOf(mesh)}` : 'Fixed_parts';
  });
  for (const p of parts) p.layers.disableAll();
  root.add(...baked);
}

const isLivery = (m: Material) => m.name.startsWith('Livery_');

/** Draw the gauge faces one by one again, so that each can show its own dial; returns them. */
export function separateGauges(root: Object3D): Mesh[] {
  const faces: Mesh[] = [];
  root.traverse((o) => {
    if (o.name === FIXED_GAUGES) o.visible = false;
    if (!(o instanceof Mesh) || !(GAUGE_KINDS as string[]).includes(o.name)) return;
    o.layers.set(0);
    faces.push(o);
  });
  return faces;
}
