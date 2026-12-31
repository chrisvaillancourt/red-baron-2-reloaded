/** The view and target keys. */
import type { WorldQuery } from '../core/interfaces';
import type { AircraftEntity } from '../core/types';
import type { CameraRig } from './cameras';
import type { EdgeAction } from './input';

/** Carry out a command if it is about the view. */
export function viewCommand(c: EdgeAction, rig: CameraRig, world: WorldQuery, player: AircraftEntity | null): boolean {
  switch (c) {
    case 'viewCockpit':
      if (rig.mode === 'cockpit') rig.centreHead();
      rig.setMode('cockpit');
      return true;
    case 'viewChase':
      rig.setMode(rig.mode === 'chase' ? 'orbit' : 'chase');
      return true;
    case 'viewPadlock':
      if (rig.mode === 'padlock') rig.setMode('cockpit');
      else rig.setMode('padlock', world, player);
      return true;
    case 'viewFlyby':
      rig.setMode('flyby');
      return true;
    case 'viewTarget':
      if (player && rig.targetId === null) rig.cycleTarget(world, player);
      rig.setMode('target');
      return true;
    case 'nextTarget':
      if (player) rig.cycleTarget(world, player);
      return true;
    case 'padlockNearest':
      if (player) {
        rig.padlockNearest(world, player);
        rig.setMode('padlock', world, player);
      }
      return true;
    default:
      return false;
  }
}
