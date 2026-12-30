/** What the player can ask for, and which keys ask for it. No flight imports, so the menus can use it. */

/** Edge-triggered actions (fire once per press). */
export const EDGE_ACTIONS = [
  'throttleFull',
  'throttleCut',
  'clearJam',
  'viewCockpit',
  'viewChase',
  'viewToggle',
  'viewPadlock',
  'viewTarget',
  'viewFlyby',
  'nextTarget',
  'padlockNearest',
  'timeCompress',
  'timeNormal',
  'pause',
  'map',
  'endFlight',
  'wingmenMenu',
  'wingmenAttack',
  'wingmenEngage',
  'wingmenFormUp',
  'wingmenCover',
  'wingmenHome',
  'toggleHud',
  'stationNext',
  'stationPrev',
  'stationPilot',
  'releaseBomb',
  'viewBombsight',
] as const;
export type EdgeAction = (typeof EDGE_ACTIONS)[number];

/** Map a set of held KeyboardEvent.codes to the set of actions they trigger. */
export function resolveHeldActions(held: ReadonlySet<string>, bindings: Record<string, string[]>): Set<string> {
  const out = new Set<string>();
  for (const [action, codes] of Object.entries(bindings)) {
    if (codes.some((c) => held.has(c))) out.add(action);
  }
  return out;
}

/** Reverse lookup: which action(s) does a code trigger? */
export function actionsForCode(code: string, bindings: Record<string, string[]>): string[] {
  const out: string[] = [];
  for (const [action, codes] of Object.entries(bindings)) if (codes.includes(code)) out.push(action);
  return out;
}

/** Snap-look directions (radians): yaw + = left. */
export function snapLookFrom(actions: ReadonlySet<string>): { yaw: number; pitch: number } | null {
  const l = actions.has('lookLeft');
  const r = actions.has('lookRight');
  const b = actions.has('lookBack');
  const u = actions.has('lookUp');
  if (!l && !r && !b && !u) return null;
  let yaw = 0;
  if (b) yaw = l ? (Math.PI * 3) / 4 : r ? (-Math.PI * 3) / 4 : Math.PI;
  else if (l) yaw = Math.PI / 2;
  else if (r) yaw = -Math.PI / 2;
  const pitch = u ? (l || r || b ? Math.PI / 5 : Math.PI / 3) : 0;
  return { yaw, pitch };
}
