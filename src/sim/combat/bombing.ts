/** Bombs from release to burst (docs/sim.md "Bombs"). Loads, ballistics and blast figures are in ../bombs.ts. */
import type { Vector3 } from 'three';
import type { BombView, WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, Side } from '../../core/types';
import { crewStations } from '../../data/crew';
import { blastDamage, blastSize, groundCrossing, nextBombStore, recordBomb, stepBomb } from '../bombs';
import { gunnerFit, type CombatContext, type CombatMemory } from './context';
import type { Targets } from './targets';

interface Bomb extends BombView {
  position: Vector3;
  velocity: Vector3;
  prev: Vector3;
  storeIndex: number;
  massKg: number;
  explosiveKg: number;
  shooterId: number;
  side: Side;
  age: number;
}

/** No bomb release below this height above the ground, m (on the ground, or skimming it). */
const MIN_RELEASE_AGL = 5;
const BOMB_LIFE = 120;

export function createBombing(ctx: CombatContext, { damageGround, distanceToTarget }: Targets) {
  const { bus, mem } = ctx;
  const bombs: Bomb[] = [];

  /**
   * One bomb per rising edge of `controls.releaseBomb` (the pilot, or an AI bomb aimer) or of
   * `stationInputs.releaseBomb` at a bomb-aimer station (the player at the bombsight).
   */
  function updateBombRelease(ac: AircraftEntity) {
    const m = mem(ac);
    const ctl = !!ac.controls.releaseBomb;
    const si = ac.stationInputs;
    const aimer = !!si && crewStations(ac.spec).some((st) => st.id === si.station && st.bombAimer);
    const stn = aimer && !!si?.releaseBomb;
    const ctlEdge = ctl && !m.prevReleaseControls;
    const stnEdge = stn && !m.prevReleaseStation;
    m.prevReleaseControls = ctl;
    m.prevReleaseStation = stn;
    if (!(ctlEdge || stnEdge) || ac.damage.destroyed || ac.outcome !== null || !ac.bombs) return;
    // Not on the ground, nor skimming it.
    if (ac.state.onGround || ac.state.heightAboveGround < MIN_RELEASE_AGL) return;
    // Who pulls the release: the man at the bombsight must be alive. The player in the
    // pilot's seat can release himself whatever became of his bomb aimer; an AI release
    // (an AI crew, or the AI flying while the player works a gun) needs the aimer too.
    const aimerCrew = crewStations(ac.spec).find((st) => st.bombAimer)?.crewIndex ?? 0;
    const aimerAlive = crewAlive(ac, m, aimerCrew);
    const playerPilot = ac.controller === 'player' && (!si || si.station === 'pilot');
    const byStation = stnEdge && aimerAlive;
    const byControls = ctlEdge && !ac.damage.pilotKilled && (playerPilot || aimerAlive);
    if (!byStation && !byControls) return;
    const i = nextBombStore(ac);
    if (i < 0) return;
    const store = ac.spec.bombs![i];
    ac.bombs[i]--;
    const b: Bomb = {
      position: ac.state.position.clone(),
      velocity: ac.state.velocity.clone(),
      prev: ac.state.position.clone(),
      storeIndex: i,
      massKg: store.massKg,
      explosiveKg: store.explosiveKg,
      shooterId: ac.id,
      side: ac.side,
      age: 0,
    };
    bombs.push(b);
    recordBomb(ac, 'dropped');
    bus.emit({ type: 'bomb-released', aircraftId: ac.id, storeIndex: i, position: b.position.clone() });
  }

  /** Is crew member `i` alive? The pilot by `pilotKilled`; the others by `crewWounds` or the `gunner` zone. */
  function crewAlive(ac: AircraftEntity, m: CombatMemory, i: number): boolean {
    if (i === 0) return !ac.damage.pilotKilled;
    const g = m.gunners.find((x) => x.crewIndex === i);
    return g ? gunnerFit(ac, m, g) : (ac.damage.crewWounds?.[i] ?? 0) < 1;
  }

  function updateBombs(world: WorldQuery, dt: number) {
    const env = world.env;
    for (let i = bombs.length - 1; i >= 0; i--) {
      const b = bombs[i];
      b.prev.copy(b.position);
      stepBomb(b.position, b.velocity, b.massKg, env, dt);
      b.age += dt;
      const g = env.groundHeightAt(b.position.x, b.position.z);
      if (b.position.y > g && b.age < BOMB_LIFE) continue;
      bombs[i] = bombs[bombs.length - 1];
      bombs.pop();
      // Still falling when its time is up: dropped from the discard, as predictBombImpact's null.
      if (b.position.y > g) continue;
      const f = groundCrossing(b.prev, b.position, env.groundHeightAt(b.prev.x, b.prev.z), g);
      const at = b.prev.clone().lerp(b.position, f);
      at.y = env.groundHeightAt(at.x, at.z);
      burst(b, at, world);
    }
  }

  /** A bomb bursts on the ground: blast every ground target in reach (docs/sim.md "Bombs"). */
  function burst(b: Bomb, at: Vector3, world: WorldQuery) {
    const damaged: number[] = [];
    let hitEnemy = false;
    for (const gt of world.groundTargets) {
      if (gt.destroyed) continue;
      const amount = blastDamage(gt.type, distanceToTarget(gt, at), b.explosiveKg);
      if (amount <= 0) continue;
      damaged.push(gt.id);
      if (gt.side !== b.side) hitEnemy = true;
      damageGround(gt, amount, b.shooterId);
    }
    const shooter = world.getEntity(b.shooterId);
    if (hitEnemy && shooter?.kind === 'aircraft') recordBomb(shooter, 'hits');
    bus.emit({ type: 'bomb-exploded', shooterId: b.shooterId, position: at.clone(), explosiveKg: b.explosiveKg, damagedTargetIds: damaged });
    bus.emit({ type: 'explosion', position: at, size: blastSize(b.explosiveKg) });
  }

  return { bombs, updateBombRelease, updateBombs };
}
