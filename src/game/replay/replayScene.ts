/**
 * What a replay puts in the renderer's scene: the flight's aircraft, balloons and ground targets,
 * brought to the tape player's entities each frame through the same visuals the flight used.
 *
 * Some of what they show only ever grows: bullet holes, a wing that came off and its debris, a
 * wrecked target, a burnt balloon, smoke and craters. After a jump back, `rewind()` puts the scene
 * back: the effects are cleared, and each visual showing more than the new time had is made again.
 */
import type { Object3D } from 'three';
import type { AircraftVisual, WorldRenderer } from '../../core/interfaces';
import type { AircraftEntity, GraphicsQuality } from '../../core/types';
import type { GameModules } from '../moduleTypes';
import { DAMAGE_ZONE_KEYS } from './tape';
import type { GunnerAim, TapePlayer } from './tapePlayer';

type SceneModules = Pick<GameModules, 'preloadAircraftModels' | 'createAircraftVisual'>;
const _target = { x: 0, y: 0, z: 0 };

export class ReplayScene {
  readonly visuals = new Map<number, AircraftVisual>();
  private readonly objects = new Map<number, Object3D>();
  /** The most damage each visual has shown, by tape slot and zone, and whether it lost a part. */
  private readonly worst: Float32Array;
  private readonly broke: Uint8Array;
  /** Balloons and ground targets shown wrecked or burning. */
  private readonly wrecked = new Set<number>();

  constructor(
    private readonly modules: SceneModules,
    private readonly renderer: WorldRenderer,
    private readonly player: TapePlayer,
    private readonly quality: GraphicsQuality,
  ) {
    this.worst = new Float32Array(player.aircraft.length * DAMAGE_ZONE_KEYS.length);
    this.broke = new Uint8Array(player.aircraft.length);
  }

  async load(): Promise<void> {
    const all = this.player.aircraft;
    await this.modules.preloadAircraftModels([...new Set(all.map((a) => a.spec.id))]);
    await Promise.all(all.map((a) => this.makeVisual(a)));
    for (const b of this.player.balloons) this.makeBalloon(b.id);
    for (const g of this.player.groundTargets) this.makeGround(g.id);
  }

  /** Bring every object to the time shown. `hidden`: an aircraft not to draw (the camera is in it). */
  sync(dt: number, cockpitId: number | null): void {
    const { player } = this;
    for (const v of this.visuals.values()) v.object.visible = false;
    for (const ac of player.present) {
      const slot = player.aircraft.indexOf(ac);
      const v = this.visuals.get(ac.id);
      if (!v) continue;
      v.object.visible = true;
      v.setCockpitView(ac.id === cockpitId);
      this.aimGunner(ac, v, player.aims[slot]);
      v.update(ac, dt);
      this.noteDamage(slot, ac);
    }
    for (const b of player.balloons) {
      const o = this.objects.get(b.id);
      if (o) o.position.copy(b.position);
      if (b.burning || b.destroyed) this.wrecked.add(b.id);
    }
    for (const g of player.groundTargets) {
      if (!g.destroyed || this.wrecked.has(g.id)) continue;
      const o = this.objects.get(g.id);
      if (o) this.renderer.setGroundTargetDestroyed?.(o);
      this.wrecked.add(g.id);
    }
  }

  /** After a jump back: take away what the new time hadn't yet happened. */
  async rewind(): Promise<void> {
    this.renderer.clearEffects?.();
    const { player } = this;
    const remade: Promise<void>[] = [];
    player.aircraft.forEach((ac, slot) => {
      if (this.showsMore(slot, ac)) remade.push(this.makeVisual(ac));
    });
    for (const b of player.balloons) {
      if (this.wrecked.has(b.id) && !b.burning && !b.destroyed) {
        this.wrecked.delete(b.id);
        this.makeBalloon(b.id);
      }
    }
    for (const g of player.groundTargets) {
      if (this.wrecked.has(g.id) && !g.destroyed) {
        this.wrecked.delete(g.id);
        this.makeGround(g.id);
      }
    }
    await Promise.all(remade);
  }

  dispose(): void {
    for (const v of this.visuals.values()) {
      try {
        v.object.removeFromParent();
        v.dispose();
      } catch (e) {
        console.error('[replay] aircraft visual dispose failed', e);
      }
    }
    this.visuals.clear();
    this.objects.clear();
  }

  private showsMore(slot: number, ac: AircraftEntity): boolean {
    const n = DAMAGE_ZONE_KEYS.length;
    if (this.broke[slot] && !ac.damage.structuralFailure) return true;
    for (let k = 0; k < n; k++) if (this.worst[slot * n + k] > ac.damage.zones[DAMAGE_ZONE_KEYS[k]] + 1e-3) return true;
    return false;
  }

  private noteDamage(slot: number, ac: AircraftEntity): void {
    const n = DAMAGE_ZONE_KEYS.length;
    for (let k = 0; k < n; k++) {
      const i = slot * n + k;
      this.worst[i] = Math.max(this.worst[i], ac.damage.zones[DAMAGE_ZONE_KEYS[k]]);
    }
    if (ac.damage.structuralFailure) this.broke[slot] = 1;
  }

  private async makeVisual(ac: AircraftEntity): Promise<void> {
    const v = await this.modules.createAircraftVisual(ac.spec, ac.livery, this.quality);
    const old = this.visuals.get(ac.id);
    if (old) {
      old.object.removeFromParent();
      old.dispose();
    }
    const slot = this.player.aircraft.indexOf(ac);
    this.worst.fill(0, slot * DAMAGE_ZONE_KEYS.length, (slot + 1) * DAMAGE_ZONE_KEYS.length);
    this.broke[slot] = 0;
    v.update(ac, 0);
    v.object.visible = false;
    this.renderer.scene.add(v.object);
    this.visuals.set(ac.id, v);
  }

  private makeBalloon(id: number): void {
    const b = this.player.balloons.find((x) => x.id === id)!;
    this.objects.get(id)?.removeFromParent();
    const o = this.renderer.createBalloonVisual(b);
    o.position.copy(b.position);
    this.renderer.scene.add(o);
    this.objects.set(id, o);
  }

  private makeGround(id: number): void {
    const g = this.player.groundTargets.find((x) => x.id === id)!;
    this.objects.get(id)?.removeFromParent();
    const o = this.renderer.createGroundTargetVisual(g.type, g.side);
    o.position.copy(g.position);
    o.rotation.y = -g.heading;
    this.renderer.scene.add(o);
    this.objects.set(id, o);
  }

  /** Swing the first gunner's weapon along his recorded aim (the flight's own FlightScene does the same). */
  private aimGunner(ac: AircraftEntity, v: AircraftVisual, aim: GunnerAim): void {
    const ext = v as AircraftVisual & { aimFlexibleGun?: (p: typeof _target | null) => void };
    if (!ext.aimFlexibleGun) return;
    if (aim.station < 0 || ac.outcome !== null) {
      ext.aimFlexibleGun(null);
      return;
    }
    const p = ac.state.position;
    _target.x = p.x + aim.direction.x * 300;
    _target.y = p.y + aim.direction.y * 300;
    _target.z = p.z + aim.direction.z * 300;
    ext.aimFlexibleGun(_target);
  }
}
