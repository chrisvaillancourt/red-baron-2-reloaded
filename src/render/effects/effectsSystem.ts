/**
 * Visual effects driven by GameEvents and live entity state: tracers,
 * muzzle flashes, hit sparks and splinters, flak ("archie": black German,
 * white Allied), explosions, burning/smoking aircraft trails, balloon fires,
 * ground impacts and crash fires, and bombs: falling bombs, bursts sized by the charge and
 * the craters they leave (bombEffects.ts).
 */
import { Color, Group, Vector3, type Camera } from 'three';
import type { BombView, BulletView, WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, GameEvent, Side } from '../../core/types';
import { landUseAt } from '../../world/landuse';
import { BombEffects } from './bombEffects';
import { ParticlePool, type ParticleSpawn } from './particles';
import { Tracers } from './tracers';

interface GroundFire {
  x: number;
  y: number;
  z: number;
  t: number;
  life: number;
  size: number;
}

const rnd = (a = 1) => (Math.random() * 2 - 1) * a;

/**
 * Where engine `e` exhausts, body frame (forward −Z): at a twin's nacelle, behind the crew
 * of a single-engine pusher (D.H.2, F.E.2b, Farman, Voisin), else just aft of the cowling.
 */
export function exhaustPoint(ac: AircraftEntity, e: number, out: Vector3): Vector3 {
  const g = ac.spec.geometry;
  const n = ac.spec.performance.engineCount ?? 1;
  if (g.nacelle) {
    const x = n > 1 ? (e === 0 ? -1 : 1) * (g.nacelleOffsetX ?? 0) : 0;
    return out.set(x, g.nacelle.centerY, g.nacelle.centerZ + (g.nacelle.pusher ? g.nacelle.length * 0.5 : 0));
  }
  return g.pusher ? out.set(0, 0.1, g.length * 0.06) : out.set(0, -0.15, -g.length * 0.32);
}

/** Burst size (the `explosion` scale) of a bomb's charge: 3.4 for the 23 kg of a P.u.W. 50 kg. */
export function bombBurstSize(explosiveKg: number): number {
  return 1.2 * Math.cbrt(Math.max(0.2, explosiveKg));
}

export class EffectsSystem {
  readonly group = new Group();
  private readonly smoke: ParticlePool;
  private readonly glow: ParticlePool;
  private readonly tracers = new Tracers();
  readonly bombs = new BombEffects();
  private readonly wind = new Vector3();
  private readonly fires: GroundFire[] = [];
  private readonly emitAcc = new Map<number, number>();
  private readonly lastPos = new Map<number, Vector3>();
  private readonly exhaustAcc = new Map<number, number>();
  private readonly camPos = new Vector3();
  private readonly tmp = new Vector3();
  private date = '1917-06-01';

  constructor(
    maxParticles: number,
    private readonly sideAt: (x: number, z: number) => Side,
  ) {
    this.group.name = 'effects';
    this.smoke = new ParticlePool(Math.round(maxParticles * 0.7), false);
    this.glow = new ParticlePool(Math.round(maxParticles * 0.3), true);
    this.group.add(this.smoke.mesh, this.glow.mesh, this.tracers.mesh, this.bombs.group);
    this.bombs.onBurst = (e, gy, water) => this.bombBurst(e.position.x, gy, e.position.z, e.explosiveKg, water);
    this.bombs.isWater = (x, z) => {
      const lu = landUseAt(x, z, this.date);
      return lu === 'water' || lu === 'sea';
    };
  }

  setWind(w: [number, number, number]): void {
    this.wind.set(w[0], 0, w[2]);
  }

  setFog(color: Color, density: number, sunTint: Color): void {
    for (const p of [this.smoke, this.glow]) {
      p.material.uniforms.uFogColor.value.copy(color);
      p.material.uniforms.uFogDensity.value = density;
      p.material.uniforms.uSunTint.value.copy(sunTint);
    }
  }

  setDate(date: string): void {
    this.date = date;
  }

  get activeCount(): number {
    return this.smoke.count + this.glow.count;
  }

  private puff(s: ParticleSpawn): void {
    this.smoke.spawn(s);
  }

  private flash(s: ParticleSpawn): void {
    this.glow.spawn(s);
  }

  // --- composite effects ------------------------------------------------------

  muzzleFlash(p: Vector3): void {
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.05, size0: 0.35, size1: 0.6, color: [1, 0.7, 0.3], alpha0: 1, alpha1: 0.2 });
  }

  sparks(p: Vector3, n: number, color: [number, number, number] = [1, 0.8, 0.4]): void {
    for (let i = 0; i < n; i++) {
      this.flash({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: rnd(18),
        vy: rnd(18) + 4,
        vz: rnd(18),
        life: 0.15 + Math.random() * 0.2,
        size0: 0.12,
        size1: 0.05,
        color,
        alpha0: 1,
        alpha1: 0,
        drag: 3,
        lift: -9.8,
        shape: 1,
        stretch: 3,
      });
    }
  }

  splinters(p: Vector3, n: number, fabric: boolean): void {
    const c: [number, number, number] = fabric ? [0.78, 0.74, 0.62] : [0.45, 0.33, 0.2];
    for (let i = 0; i < n; i++) {
      this.puff({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: rnd(10),
        vy: rnd(8) + 2,
        vz: rnd(10),
        life: 1.2 + Math.random(),
        size0: 0.12,
        size1: 0.1,
        color: c,
        alpha0: 1,
        alpha1: 0.8,
        drag: 1.5,
        lift: -6,
        shape: 1,
        spin: rnd(8),
      });
    }
    this.puff({
      x: p.x,
      y: p.y,
      z: p.z,
      life: 0.8,
      size0: 0.4,
      size1: 1.6,
      color: [0.55, 0.52, 0.48],
      alpha0: 0.5,
      alpha1: 0,
      drag: 2,
      windFollow: 1,
    });
  }

  flak(p: Vector3, german: boolean): void {
    const base: [number, number, number] = german ? [0.07, 0.065, 0.06] : [0.64, 0.63, 0.6];
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.1, size0: 2.5, size1: 8, color: [1, 0.62, 0.28], alpha0: 1, alpha1: 0 });
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.04, size0: 6, size1: 9, color: [1, 0.85, 0.6], alpha0: 0.8, alpha1: 0 });
    // A dense core blossoming into a ragged, lumpy cloud that drifts and thins for half a minute.
    const k = german ? 1 : 0.9;
    this.puff({
      x: p.x,
      y: p.y,
      z: p.z,
      life: 26 + Math.random() * 8,
      size0: 2.5,
      size1: 13,
      color: base.map((c) => c * 0.85) as [number, number, number],
      alpha0: 0.95 * k,
      alpha1: 0,
      drag: 1,
      windFollow: 1,
      lift: 0.04,
    });
    for (let i = 0; i < 11; i++) {
      const dx = rnd(1),
        dy = rnd(0.8),
        dz = rnd(1);
      this.puff({
        x: p.x + dx * 3,
        y: p.y + dy * 3,
        z: p.z + dz * 3,
        vx: dx * 7,
        vy: dy * 5,
        vz: dz * 7,
        life: 18 + Math.random() * 16,
        size0: 1.5 + Math.random() * 2,
        size1: 8 + Math.random() * 8,
        color: base.map((c) => c * (0.9 + Math.random() * 0.2)) as [number, number, number],
        alpha0: (0.5 + Math.random() * 0.3) * k,
        alpha1: 0,
        drag: 1.3,
        windFollow: 1,
        lift: 0.05,
        spin: rnd(0.3),
      });
    }
  }

  explosion(p: Vector3, size: number, onGround: boolean): void {
    this.flash({
      x: p.x,
      y: p.y + size * 0.5,
      z: p.z,
      life: 0.3,
      size0: size * 3,
      size1: size * 7,
      color: [1, 0.62, 0.28],
      alpha0: 0.8,
      alpha1: 0,
    });
    for (let i = 0; i < 14; i++) {
      this.flash({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: rnd(size * 4),
        vy: rnd(size * 3) + size * 2,
        vz: rnd(size * 4),
        life: 0.6 + Math.random() * 0.6,
        size0: size * 1.2,
        size1: size * 2.6,
        color: [0.95, 0.38 + Math.random() * 0.18, 0.08],
        alpha0: 0.55,
        alpha1: 0,
        drag: 2.5,
        lift: 3,
      });
    }
    for (let i = 0; i < 10; i++) {
      this.puff({
        x: p.x + rnd(size),
        y: p.y + rnd(size),
        z: p.z + rnd(size),
        vx: rnd(size * 2),
        vy: size * 1.5 + Math.random() * size,
        vz: rnd(size * 2),
        life: 8 + Math.random() * 8,
        size0: size * 1.5,
        size1: size * 6,
        color: [0.09, 0.08, 0.07],
        alpha0: 0.85,
        alpha1: 0,
        drag: 1.2,
        lift: 1.2,
        windFollow: 1,
      });
    }
    for (let i = 0; i < 16; i++) {
      this.puff({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: rnd(size * 6),
        vy: Math.random() * size * 6,
        vz: rnd(size * 6),
        life: 2 + Math.random() * 2,
        size0: 0.25,
        size1: 0.2,
        color: [0.2, 0.17, 0.14],
        alpha0: 1,
        alpha1: 1,
        lift: -9.8,
        drag: 0.3,
        shape: 1,
        spin: rnd(6),
      });
    }
    if (onGround) this.fires.push({ x: p.x, y: p.y, z: p.z, t: 0, life: 45 + Math.random() * 30, size });
  }

  /**
   * A bomb bursting on the ground: flash and fireball sized by the charge, a fountain of earth
   * thrown up and falling back, a dust column drifting on the wind. On water, a white plume.
   */
  bombBurst(x: number, y: number, z: number, explosiveKg: number, water: boolean): void {
    const size = bombBurstSize(explosiveKg);
    const p = new Vector3(x, y + 0.3, z);
    if (water) {
      this.flash({ x, y: y + size * 0.4, z, life: 0.2, size0: size * 2, size1: size * 4, color: [1, 0.7, 0.4], alpha0: 0.6, alpha1: 0 });
      for (let i = 0; i < 22; i++)
        this.puff({
          x: x + rnd(size * 0.4),
          y,
          z: z + rnd(size * 0.4),
          vx: rnd(size),
          vy: size * (4 + Math.random() * 4),
          vz: rnd(size),
          life: 2.5 + Math.random() * 1.5,
          size0: size * 0.5,
          size1: size * 2.2,
          color: [0.86, 0.89, 0.92],
          alpha0: 0.85,
          alpha1: 0,
          lift: -9.8,
          drag: 0.8,
        });
      return;
    }
    this.explosion(p, size, false);
    const lu = landUseAt(x, z, this.date);
    const chalk = lu === 'trench-zone' || lu === 'shell-cratered';
    const earth: [number, number, number] = chalk ? [0.6, 0.56, 0.48] : [0.34, 0.28, 0.21];
    // The earth fountain: a tall cone of soil, then clods raining back around the crater.
    for (let i = 0; i < 18; i++) {
      const a = Math.random() * Math.PI * 2,
        r = Math.random() * 0.35;
      this.puff({
        x,
        y,
        z,
        vx: Math.cos(a) * r * size * 6,
        vy: size * (3 + Math.random() * 3.5),
        vz: Math.sin(a) * r * size * 6,
        life: 1.8 + Math.random() * 1.4,
        size0: size * 0.5,
        size1: size * 1.8,
        color: earth.map((c) => c * (0.85 + Math.random() * 0.3)) as [number, number, number],
        alpha0: 0.9,
        alpha1: 0,
        lift: -9.8,
        drag: 0.6,
        spin: rnd(1),
      });
    }
    for (let i = 0; i < Math.round(10 + size * 6); i++) {
      this.puff({
        x,
        y,
        z,
        vx: rnd(size * 5),
        vy: size * (2 + Math.random() * 4),
        vz: rnd(size * 5),
        life: 2.5 + Math.random() * 2,
        size0: 0.2 + size * 0.06,
        size1: 0.2,
        color: [earth[0] * 0.6, earth[1] * 0.6, earth[2] * 0.6],
        alpha0: 1,
        alpha1: 1,
        lift: -9.8,
        drag: 0.25,
        shape: 1,
        spin: rnd(6),
      });
    }
    for (let i = 0; i < 6; i++)
      this.puff({
        x: x + rnd(size),
        y: y + size * 0.8,
        z: z + rnd(size),
        vx: rnd(1),
        vy: 1.5 + Math.random(),
        vz: rnd(1),
        life: 14 + Math.random() * 10,
        size0: size * 1.5,
        size1: size * 5,
        color: [earth[0] * 1.3, earth[1] * 1.3, earth[2] * 1.3],
        alpha0: 0.5,
        alpha1: 0,
        drag: 0.6,
        windFollow: 1,
        lift: 0.2,
      });
  }

  /** A kite balloon's hydrogen going up: a rolling fireball, a towering smoke plume, burning fabric. */
  hydrogenFireball(p: Vector3): void {
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.25, size0: 20, size1: 45, color: [1, 0.72, 0.42], alpha0: 0.8, alpha1: 0 });
    // Rolling flame billows: alpha-blended so they stay orange instead of summing to white,
    // with a few additive hot cores for glow.
    for (let i = 0; i < 20; i++) {
      const a = rnd(1),
        c = rnd(1),
        up = Math.random();
      this.puff({
        x: p.x + a * 10,
        y: p.y + rnd(5),
        z: p.z + c * 10,
        vx: a * 6,
        vy: 5 + up * 9,
        vz: c * 6,
        life: 1.6 + Math.random() * 1.8,
        size0: 8 + Math.random() * 6,
        size1: 18 + Math.random() * 14,
        color: [1.6, 0.55 + Math.random() * 0.35, 0.08],
        alpha0: 0.9,
        alpha1: 0,
        drag: 1.2,
        lift: 2,
        spin: rnd(0.5),
      });
    }
    for (let i = 0; i < 8; i++) {
      this.flash({
        x: p.x + rnd(6),
        y: p.y + rnd(4),
        z: p.z + rnd(6),
        vy: 6 + Math.random() * 6,
        life: 0.8 + Math.random() * 0.8,
        size0: 7,
        size1: 14,
        color: [1, 0.45, 0.1],
        alpha0: 0.45,
        alpha1: 0,
        drag: 1.5,
        lift: 2,
      });
    }
    for (let i = 0; i < 18; i++) {
      this.puff({
        x: p.x + rnd(8),
        y: p.y + 4 + Math.random() * 10,
        z: p.z + rnd(8),
        vx: rnd(3),
        vy: 6 + Math.random() * 6,
        vz: rnd(3),
        life: 30 + Math.random() * 20,
        size0: 8,
        size1: 30 + Math.random() * 20,
        color: [0.09, 0.075, 0.06],
        alpha0: 0.75,
        alpha1: 0,
        drag: 0.35,
        lift: 0.4,
        windFollow: 1,
        spin: rnd(0.2),
      });
    }
    for (let i = 0; i < 30; i++) {
      this.flash({
        x: p.x + rnd(6),
        y: p.y + rnd(4),
        z: p.z + rnd(6),
        vx: rnd(14),
        vy: rnd(8) + 3,
        vz: rnd(14),
        life: 3 + Math.random() * 4,
        size0: 0.6,
        size1: 0.3,
        color: [1, 0.55, 0.2],
        alpha0: 1,
        alpha1: 0.3,
        drag: 0.8,
        lift: -5,
        shape: 1,
      });
    }
  }

  /** Per-frame fire and smoke on a falling, burning balloon wreck (intensity 1 → 0). */
  balloonFire(p: Vector3, intensity: number, dt: number): void {
    if (intensity <= 0) return;
    const n = Math.random() < dt * 40 * intensity ? 2 : 0;
    for (let i = 0; i < n; i++)
      this.flash({
        x: p.x + rnd(4),
        y: p.y + rnd(3),
        z: p.z + rnd(4),
        vy: 6,
        life: 0.7,
        size0: 4 + 3 * intensity,
        size1: 8 + 4 * intensity,
        color: [1, 0.38 + Math.random() * 0.15, 0.08],
        alpha0: 0.5,
        alpha1: 0,
        drag: 2,
      });
    if (Math.random() < dt * 20 * intensity)
      this.puff({
        x: p.x + rnd(4),
        y: p.y + rnd(3),
        z: p.z + rnd(4),
        vy: 5,
        life: 1.2,
        size0: 4,
        size1: 9,
        color: [1.5, 0.55, 0.1],
        alpha0: 0.8,
        alpha1: 0,
        drag: 2,
      });
    if (Math.random() < dt * 12 * (0.3 + intensity))
      this.puff({
        x: p.x + rnd(3),
        y: p.y + 4,
        z: p.z + rnd(3),
        vy: 4,
        life: 20,
        size0: 5,
        size1: 20 + 10 * intensity,
        color: [0.08, 0.07, 0.06],
        alpha0: 0.7,
        alpha1: 0,
        drag: 0.5,
        windFollow: 1,
        lift: 0.8,
      });
  }

  groundImpact(p: Vector3): void {
    const lu = landUseAt(p.x, p.z, this.date);
    if (lu === 'water' || lu === 'sea') {
      for (let i = 0; i < 4; i++)
        this.puff({
          x: p.x,
          y: p.y,
          z: p.z,
          vx: rnd(1),
          vy: 6 + Math.random() * 5,
          vz: rnd(1),
          life: 0.9,
          size0: 0.4,
          size1: 1.4,
          color: [0.85, 0.88, 0.9],
          alpha0: 0.8,
          alpha1: 0,
          lift: -9.8,
          drag: 1,
        });
      return;
    }
    const chalk = lu === 'trench-zone' || lu === 'shell-cratered';
    const c: [number, number, number] = chalk ? [0.62, 0.58, 0.5] : [0.42, 0.36, 0.28];
    this.puff({
      x: p.x,
      y: p.y + 0.3,
      z: p.z,
      vx: rnd(0.5),
      vy: 1.5,
      vz: rnd(0.5),
      life: 1.6,
      size0: 0.4,
      size1: 2.4,
      color: c,
      alpha0: 0.75,
      alpha1: 0,
      drag: 2,
      windFollow: 1,
    });
  }

  /**
   * Faint exhaust haze behind a running engine, near the camera only. Rotaries (Camel,
   * Dr.I, Nieuports) throw out the unburnt castor oil they ran on, so their trail is the
   * thicker, bluish one; inlines leave a thin grey wisp at full throttle.
   */
  private exhaust(ac: AircraftEntity, moved: number): void {
    const p = ac.state.position;
    if (ac.outcome !== null || ac.state.engineRpm < 300) return;
    const dist2 = p.distanceToSquared(this.camPos);
    if (dist2 > 450 * 450) return;
    const perf = ac.spec.performance;
    const rotary = perf.engineType === 'rotary';
    const thr = Math.min(1, Math.max(0, ac.controls.throttle));
    const strength = rotary ? 0.35 + 0.65 * thr : thr * thr;
    if (strength < 0.05) return;
    const spacing = rotary ? 3 : 4.5;
    let acc = (this.exhaustAcc.get(ac.id) ?? 0) + moved;
    if (acc < spacing) {
      this.exhaustAcc.set(ac.id, acc);
      return;
    }
    const n = perf.engineCount ?? 1;
    const fade = 1 - Math.sqrt(dist2) / 450;
    const alpha = (rotary ? 0.34 : 0.18) * strength * (0.4 + 0.6 * fade);
    const col: [number, number, number] = rotary ? [0.6, 0.62, 0.66] : [0.5, 0.5, 0.52];
    let guard = 0;
    while (acc > spacing && guard++ < 6) {
      acc -= spacing;
      for (let e = 0; e < n; e++) {
        exhaustPoint(ac, e, this.tmp).applyQuaternion(ac.state.orientation).add(p);
        this.puff({
          x: this.tmp.x + rnd(0.15),
          y: this.tmp.y + rnd(0.15),
          z: this.tmp.z + rnd(0.15),
          vx: rnd(0.4),
          vy: rnd(0.3),
          vz: rnd(0.4),
          life: rotary ? 2.4 : 1.6,
          size0: 0.4,
          size1: rotary ? 3.6 : 2.6,
          color: col,
          alpha0: alpha,
          alpha1: 0,
          drag: 1.5,
          windFollow: 1,
          lift: 0.2,
        });
      }
    }
    this.exhaustAcc.set(ac.id, acc);
  }

  // --- events -------------------------------------------------------------------

  handleEvent(e: GameEvent): void {
    // Bombs are resolved in update(), where the world is at hand (the releasing aircraft's
    // velocity and bomb store, the ground height under a burst).
    this.bombs.handleEvent(e);
    switch (e.type) {
      case 'gun-fired':
        this.muzzleFlash(e.position);
        break;
      case 'bullet-hit':
        if (e.zone === 'ground') this.sparks(e.position, 4, [1, 0.7, 0.35]);
        else if (e.zone === 'balloon') this.sparks(e.position, 2, [1, 0.8, 0.5]);
        else {
          this.sparks(e.position, e.zone === 'engine' ? 6 : 3);
          this.splinters(e.position, 3, e.zone === 'leftWing' || e.zone === 'rightWing' || e.zone === 'tail');
        }
        break;
      case 'bullet-impact-ground':
        this.groundImpact(e.position);
        break;
      case 'flak-burst':
        this.flak(e.position, this.sideAt(e.position.x, e.position.z) === 'central');
        break;
      case 'explosion':
        this.explosion(e.position, Math.max(1, e.size), false);
        break;
      case 'aircraft-destroyed': {
        const onGround = e.outcome === 'crashed' || e.outcome === 'collided' || e.outcome === 'ditched';
        if (e.outcome === 'ditched') {
          this.groundImpact(e.position);
          break;
        }
        if (onGround || e.outcome === 'shot-down') this.explosion(e.position, onGround ? 4 : 2.5, onGround && e.outcome !== 'shot-down');
        break;
      }
      case 'collision':
        this.explosion(e.position, 2, false);
        break;
      case 'balloon-destroyed':
        this.hydrogenFireball(e.position);
        break;
      case 'ground-destroyed':
        this.explosion(e.position, 5, true);
        break;
      default:
        break;
    }
  }

  // --- per-frame ---------------------------------------------------------------

  update(
    dt: number,
    camera: Camera,
    world: WorldQuery,
    bullets: readonly BulletView[],
    bombs?: readonly BombView[],
    cameraMoved = false,
  ): void {
    this.tracers.update(bullets, camera, dt, cameraMoved);
    this.bombs.update(world, bombs);
    camera.getWorldPosition(this.camPos);
    // Smoke/fire trails from damaged aircraft (emitted by distance travelled).
    for (const ac of world.aircraft) {
      const d = ac.damage;
      const p = ac.state.position;
      const last = this.lastPos.get(ac.id);
      if (!last) {
        this.lastPos.set(ac.id, p.clone());
        continue;
      }
      const moved = last.distanceTo(p);
      last.copy(p);
      if (!(d.smoking || d.onFire || d.engineDead) && moved <= 200) this.exhaust(ac, moved);
      if (!(d.smoking || d.onFire || d.engineDead) || moved > 200) continue;
      const onGround = ac.state.onGround || ac.outcome === 'crashed';
      if (onGround && !d.onFire) continue;
      const spacing = d.onFire ? 2.4 : 4.5;
      let acc = (this.emitAcc.get(ac.id) ?? 0) + Math.max(moved, onGround ? dt * 6 : 0);
      const v = ac.state.velocity;
      let guard = 0;
      while (acc > spacing && guard++ < 12) {
        acc -= spacing;
        const back = acc / Math.max(1e-3, moved);
        const x = p.x - v.x * dt * back,
          y = p.y - v.y * dt * back,
          z = p.z - v.z * dt * back;
        if (d.onFire) {
          // Streaming flame: a hot core plus longer, redder licks trailing behind.
          this.flash({
            x: x + rnd(0.3),
            y: y + rnd(0.3),
            z: z + rnd(0.3),
            vx: v.x * 0.1,
            vy: 1,
            vz: v.z * 0.1,
            life: 0.25 + Math.random() * 0.2,
            size0: 1.2,
            size1: 2.2,
            color: [1, 0.72, 0.3],
            alpha0: 0.85,
            alpha1: 0,
            drag: 3,
          });
          this.flash({
            x: x + rnd(0.6),
            y: y + rnd(0.6),
            z: z + rnd(0.6),
            vx: v.x * 0.05,
            vy: 1.5,
            vz: v.z * 0.05,
            life: 0.5 + Math.random() * 0.45,
            size0: 1.8,
            size1: 3.6,
            color: [1, 0.36 + Math.random() * 0.14, 0.06],
            alpha0: 0.65,
            alpha1: 0,
            drag: 2.5,
          });
          this.puff({
            x: x + rnd(1.2),
            y: y + rnd(1.2),
            z: z + rnd(1.2),
            vx: rnd(2),
            vy: 0.8,
            vz: rnd(2),
            life: 8 + Math.random() * 7,
            size0: 1.6,
            size1: 11 + Math.random() * 10,
            color: [0.1, 0.09, 0.085],
            alpha0: 0.55 + Math.random() * 0.2,
            alpha1: 0,
            drag: 0.6,
            windFollow: 1,
            lift: 0.7,
            spin: rnd(0.4),
          });
        } else {
          const grey = d.engineDead ? 0.35 : 0.5;
          this.puff({
            x: x + rnd(0.5),
            y: y + rnd(0.5),
            z: z + rnd(0.5),
            vx: rnd(0.8),
            vy: 0.3,
            vz: rnd(0.8),
            life: 4 + Math.random() * 4,
            size0: 0.9,
            size1: 7 + Math.random() * 3,
            color: [grey, grey * 0.97, grey * 0.93],
            alpha0: d.engineDead ? 0.7 : 0.45,
            alpha1: 0,
            drag: 0.6,
            windFollow: 1,
            lift: 0.3,
          });
        }
      }
      this.emitAcc.set(ac.id, acc);
    }
    // Burning balloons are driven by the renderer from each visual's burn state (balloonFire).
    // Ground fires & wreck smoke columns.
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.t += dt;
      if (f.t > f.life) {
        this.fires.splice(i, 1);
        continue;
      }
      const k = 1 - f.t / f.life;
      if (Math.random() < dt * 30 * k)
        this.flash({
          x: f.x + rnd(f.size * 0.7),
          y: f.y + 0.5 + Math.random() * f.size * 0.5,
          z: f.z + rnd(f.size * 0.7),
          vy: 2 + f.size * 0.6,
          life: 0.6 + Math.random() * 0.5,
          size0: f.size * 1.1,
          size1: f.size * 1.8,
          color: [1, 0.33 + Math.random() * 0.12, 0.05],
          alpha0: 0.28 * k + 0.06,
          alpha1: 0,
          drag: 2,
        });
      if (Math.random() < dt * 9)
        this.puff({
          x: f.x + rnd(f.size * 0.3),
          y: f.y + f.size,
          z: f.z + rnd(f.size * 0.3),
          vy: 4 + f.size * 1.2,
          vx: rnd(0.6),
          vz: rnd(0.6),
          life: 22,
          size0: f.size * 0.9,
          size1: f.size * 9,
          color: [0.16, 0.15, 0.14],
          alpha0: 0.55 * k + 0.1,
          alpha1: 0,
          drag: 0.25,
          windFollow: 1,
          lift: 0.3,
        });
    }
    // Forget aircraft that left the world.
    if (this.lastPos.size > world.aircraft.length + 8) {
      const ids = new Set(world.aircraft.map((a) => a.id));
      for (const id of this.lastPos.keys()) if (!ids.has(id)) this.lastPos.delete(id);
      for (const id of this.exhaustAcc.keys()) if (!ids.has(id)) this.exhaustAcc.delete(id);
    }
    this.smoke.update(dt, this.wind, camera, true);
    this.glow.update(dt, this.wind, camera, false);
  }

  /** Nothing left in flight or on the ground (a replay jumping back). */
  clear(): void {
    this.smoke.clear();
    this.glow.clear();
    this.bombs.clear();
    this.fires.length = 0;
    this.emitAcc.clear();
    this.lastPos.clear();
    this.exhaustAcc.clear();
  }

  dispose(): void {
    this.smoke.dispose();
    this.glow.dispose();
    this.tracers.dispose();
    this.bombs.dispose();
  }
}
