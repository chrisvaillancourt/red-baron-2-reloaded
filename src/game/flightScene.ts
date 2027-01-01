/** What a flight puts in the renderer's scene, besides the world itself: aircraft, balloons, ground targets. */
import type { Object3D } from 'three';
import type { AircraftVisual, WorldRenderer } from '../core/interfaces';
import type { AircraftEntity, GraphicsQuality } from '../core/types';
// Read-only gunner state for the rear-gun visuals (pure sim helper, no composition needed).
import { getGunnerTarget } from '../sim';
import type { GameModules } from './moduleTypes';
import type { SessionWorld } from './world';

/** Models for every aircraft of the mission, those still to appear included. */
export async function loadAircraftVisuals(
  modules: Pick<GameModules, 'preloadAircraftModels' | 'createAircraftVisual'>,
  world: SessionWorld,
  quality: GraphicsQuality,
): Promise<Map<number, AircraftVisual>> {
  const all = world.allAircraft();
  await modules.preloadAircraftModels([...new Set(all.map((a) => a.spec.id))]);
  const visuals = await Promise.all(all.map((a) => modules.createAircraftVisual(a.spec, a.livery, quality)));
  return new Map(all.map((a, i) => [a.id, visuals[i]]));
}

export interface SceneFrame {
  /** Seconds the flight moved on; 0 while it is held. */
  dt: number;
  player: AircraftEntity | null;
  /** Through the bombsight the aimer looks past his own airframe: hide it rather than stare at the wing. */
  hidePlayer: boolean;
  /** Points the player's flexible gun where he aims it; absent, his gunner aims it. */
  aimPlayerGun?: () => void;
}

export class FlightScene {
  private readonly objects = new Map<number, Object3D>();

  constructor(
    private renderer: WorldRenderer,
    private readonly world: SessionWorld,
    /** By aircraft id. The scene disposes of them. */
    readonly visuals: Map<number, AircraftVisual>,
  ) {}

  /**
   * Move the scene to a new world renderer (after a lost graphics device): the same aircraft visuals, and new
   * balloons and ground targets as they stand now. Call after the old renderer is disposed.
   */
  rebind(renderer: WorldRenderer): void {
    const shown = new Map([...this.visuals].map(([id, v]) => [id, v.object.visible]));
    this.renderer = renderer;
    this.objects.clear();
    this.populate();
    for (const [id, v] of this.visuals) v.object.visible = shown.get(id) ?? v.object.visible;
    for (const g of this.world.groundTargets) if (g.destroyed) this.groundTargetDestroyed(g.id);
  }

  /** Put everything where it starts; aircraft still to appear are hidden. */
  populate(): void {
    const { renderer, world, visuals } = this;
    for (const a of world.allAircraft()) {
      const v = visuals.get(a.id)!;
      v.update(a, 0);
      v.object.visible = world.aircraft.includes(a);
      renderer.scene.add(v.object);
    }
    for (const b of world.balloons) {
      const o = renderer.createBalloonVisual(b);
      o.position.copy(b.position);
      renderer.scene.add(o);
      this.objects.set(b.id, o);
    }
    for (const g of world.groundTargets) {
      const o = renderer.createGroundTargetVisual(g.type, g.side);
      o.position.copy(g.position);
      o.rotation.y = -g.heading;
      renderer.scene.add(o);
      this.objects.set(g.id, o);
    }
  }

  /** An aircraft joins the flight. */
  show(ac: AircraftEntity): void {
    const v = this.visuals.get(ac.id);
    if (v) v.object.visible = true;
  }

  /** Bring every object to its entity's state. */
  sync(f: SceneFrame): void {
    for (const ac of this.world.aircraft) {
      const v = this.visuals.get(ac.id);
      if (!v) continue;
      v.object.visible = !(f.hidePlayer && ac === f.player);
      v.update(ac, f.dt);
      if (ac === f.player && f.aimPlayerGun) f.aimPlayerGun();
      else if (ac.spec.guns.some((g) => g.mount === 'flexible')) this.aimGunner(ac, v);
    }
    for (const b of this.world.balloons) this.objects.get(b.id)?.position.copy(b.position);
  }

  groundTargetDestroyed(id: number): void {
    const o = this.objects.get(id);
    if (o) this.renderer.setGroundTargetDestroyed?.(o);
  }

  /** Dispose of the aircraft, each through `step` so that one failure can't stop the rest. */
  dispose(step: (label: string, fn: () => void) => void): void {
    for (const v of this.visuals.values()) {
      step('aircraft visual', () => {
        v.object.removeFromParent();
        v.dispose();
      });
    }
    this.visuals.clear();
    this.objects.clear();
  }

  /** Swing a two-seater's rear gun (visual only) toward whatever its gunner is engaging. */
  private aimGunner(ac: AircraftEntity, v: AircraftVisual): void {
    const ext = v as AircraftVisual & { aimFlexibleGun?: (p: AircraftEntity['state']['position'] | null) => void };
    if (!ext.aimFlexibleGun) return;
    const tid = ac.outcome === null ? getGunnerTarget(ac) : null;
    const t = tid !== null ? this.world.getEntity(tid) : undefined;
    const live = t?.kind === 'aircraft' && t.outcome === null && t.state.position.distanceTo(ac.state.position) < 1200;
    ext.aimFlexibleGun(live ? t.state.position : null);
  }
}
