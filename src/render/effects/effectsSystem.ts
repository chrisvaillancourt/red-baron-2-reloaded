/**
 * Visual effects driven by GameEvents and live entity state: tracers,
 * muzzle flashes, hit sparks and splinters, flak ("archie": black German,
 * white Allied), explosions, burning/smoking aircraft trails, balloon fires,
 * ground impacts and crash fires, and bombs: falling bombs, bursts sized by the charge and
 * the craters they leave (bombEffects.ts). Fires light what is around them (fireLights.ts).
 *
 * Colors: smoke colors are linear albedos, lit in the shader by the sun, the sky and the fires (particles.ts);
 * flame colors are linear radiance, well above 1 at the core, so that the glow on High and Ultra catches them.
 */
import { Color, Group, Vector3, type Camera } from 'three';
import type { BombView, BulletView, WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, GameEvent, Side } from '../../core/types';
import { AIRCRAFT_LIST } from '../../data/aircraft';
import { getCoefficients } from '../../sim/coefficients';
import { landUseAt } from '../../world/landuse';
import { BombEffects } from './bombEffects';
import { FireLights } from './fireLights';
import { FLAME_HOT, FLAME_SHAPE, ParticlePool, createSmokeLighting, type ParticleSpawn, type SmokeLighting } from './particles';
import { Tracers } from './tracers';

interface GroundFire {
  x: number;
  y: number;
  z: number;
  t: number;
  life: number;
  size: number;
  seed: number;
}

/** A burning scrap thrown by an explosion: it falls, and trails flame and smoke while it burns. */
interface Debris {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  t: number;
  life: number;
  size: number;
  /** Meters flown since its last puff of smoke, and of flame. */
  acc: number;
  flameAcc: number;
}

type RGB = [number, number, number];

const rnd = (a = 1) => (Math.random() * 2 - 1) * a;
const scale = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];

/** Smoke albedos (linear): black oily smoke from petrol and oil, grey from a hot engine, pale steam, dust. */
export const SMOKE = {
  oil: [0.08, 0.072, 0.064] as RGB,
  engine: [0.3, 0.29, 0.28] as RGB,
  steam: [0.72, 0.72, 0.72] as RGB,
  german: [0.06, 0.056, 0.052] as RGB,
  british: [0.74, 0.73, 0.7] as RGB,
  dust: [0.36, 0.33, 0.29] as RGB,
  chalk: [0.58, 0.55, 0.48] as RGB,
};
/** Flame radiance (linear) of the added flashes of explosions. Fires, flaming aircraft and wrecks use FLAME_SHAPE. */
const FLAME: RGB = [2.6, 0.95, 0.2];
const FIRE_LIGHT: RGB = [1, 0.55, 0.22];
/** Meters flown between the puffs of a damage trail: close enough for the smoke to read as one rope from 800 m. */
export const TRAIL_SPACING = { fire: 2.4, smoke: 2.25 };
/** Meters flown between the flame puffs of a burning aircraft, before its random factor of 0.6 to 1.4 (flameSheet). */
export const FLAME_GAP = 1.3;
/** Meters of a burning aircraft's flight a flame puff lives for: about how long the flame is (flameSheet). */
const FLAME_LENGTH = 17;
/**
 * Meters of a burning aircraft's flight over which its smoke thickens from none to full (smoothly): it starts in
 * the flame's tail, some 8 to 15 m back, and is black and thick a few meters past it.
 */
const SMOKE_TAKEOVER = 20;
/** How much wider a burning aircraft's flame is drawn at 400 m and beyond than up close (flameSheet). */
const FLAME_FAR_GROWTH = 1.7;
/**
 * Meters a second of flight an aircraft covers at most: the highest never-exceed speed of any aircraft (112 m/s, the
 * S.E.5a, SPAD XIII and D.H.4) with half again to spare, for a wreck falling past it and true airspeed at height. A step
 * longer than this times the time compression in force (setTimeScale) and the frame's dt, plus a meter, is a jump,
 * not flight (EffectsSystem.update). Computed when first needed.
 */
/**
 * A damaged aircraft's trail laid at once when its effects start from nothing (a replay's jump, photo mode after one):
 * the last LAID_SECONDS of it, or LAID_METERS of flight if that is shorter, in LAID_STEPS steps (layTrail), so a
 * burning aircraft shows its whole flame and the start of its smoke with a bounded number of puffs.
 */
const LAID_SECONDS = 1.5;
const LAID_METERS = 90;
const LAID_STEPS = 12;
let fastest = 0;
function fastestFlight(): number {
  if (fastest === 0) fastest = 1.5 * Math.max(...AIRCRAFT_LIST.map((s) => getCoefficients(s).vne));
  return fastest;
}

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

export interface EffectsOptions {
  /** Point lights kept for fire (quality preset); 0 = none. */
  fireLights?: number;
  /** Low: the simple smoke shader (particles.ts). */
  simple?: boolean;
}

export class EffectsSystem {
  readonly group = new Group();
  private readonly smoke: ParticlePool;
  private readonly glow: ParticlePool;
  private readonly tracers = new Tracers();
  readonly bombs = new BombEffects();
  readonly lighting: SmokeLighting = createSmokeLighting();
  readonly fireLights: FireLights;
  private readonly simple: boolean;
  private readonly wind = new Vector3();
  private readonly fires: GroundFire[] = [];
  private readonly debris: Debris[] = [];
  private readonly emitAcc = new Map<number, number>();
  private readonly twist = new Map<number, number>();
  private readonly flameAcc = new Map<number, number>();
  private readonly flameGap = new Map<number, number>();
  private readonly lastPos = new Map<number, Vector3>();
  private readonly exhaustAcc = new Map<number, number>();
  private readonly camPos = new Vector3();
  private readonly tmp = new Vector3();
  private timeScale = 1;
  /** Seconds old the puffs spawned now are born (layTrail), else 0. */
  private aged = 0;
  private readonly laidAt = new Vector3();
  /** Set by clear(): the next update lays the trail of each damaged aircraft (layTrail). */
  private fromNothing = false;
  private readonly side = new Vector3();
  private readonly upv = new Vector3();
  private date = '1917-06-01';

  constructor(
    maxParticles: number,
    private readonly sideAt: (x: number, z: number) => Side,
    opts: EffectsOptions = {},
  ) {
    this.group.name = 'effects';
    this.simple = opts.simple === true;
    const po = { simple: this.simple, lighting: this.lighting };
    this.smoke = new ParticlePool(Math.round(maxParticles * 0.7), false, po);
    this.glow = new ParticlePool(Math.round(maxParticles * 0.3), true, po);
    this.fireLights = new FireLights(opts.fireLights ?? 0, this.lighting);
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

  setFog(density: number, sunTint: Color): void {
    for (const p of [this.smoke, this.glow]) {
      p.material.uniforms.uFogDensity.value = density;
      p.material.uniforms.uSunTint.value.copy(sunTint);
    }
  }

  /**
   * What lights the smoke: the sun's direction and its colour × intensity, and the sky above and the ground below
   * (linear). The world renderer calls this with the environment.
   */
  setLighting(sunDir: Vector3, sunColor: Color, sky: Color, ground: Color): void {
    this.lighting.sunDir.copy(sunDir).normalize();
    this.lighting.sunColor.copy(sunColor);
    this.lighting.sky.copy(sky);
    this.lighting.ground.copy(ground);
  }

  setDate(date: string): void {
    this.date = date;
  }

  get activeCount(): number {
    return this.smoke.count + this.glow.count;
  }

  private puff(s: ParticleSpawn): void {
    if (this.aged > 0) s.age = this.aged;
    this.smoke.spawn(s);
  }

  private flash(s: ParticleSpawn): void {
    if (this.aged > 0) s.age = this.aged;
    this.glow.spawn(s);
  }

  // --- composite effects ------------------------------------------------------

  muzzleFlash(p: Vector3): void {
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.05, size0: 0.35, size1: 0.6, color: [4, 2.6, 1.1], alpha0: 1, alpha1: 0.2 });
    // Lights the cowling and the cockpit for an instant.
    this.fireLights.flash(p, 14, 9, 0.06, [1, 0.72, 0.4]);
  }

  sparks(p: Vector3, n: number, color: RGB = [1, 0.8, 0.4]): void {
    const hot = scale(color, 4);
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
        color: hot,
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
    const c: RGB = fabric ? [0.78, 0.74, 0.62] : [0.45, 0.33, 0.2];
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
    // A light hit: a pale puff.
    this.puff({
      x: p.x,
      y: p.y,
      z: p.z,
      life: 0.8,
      size0: 0.4,
      size1: 1.6,
      color: SMOKE.steam,
      alpha0: 0.5,
      alpha1: 0,
      drag: 2,
      windFollow: 1,
      dens: 0.3,
    });
  }

  /**
   * An archie burst: a sharp star of fire, then a compact, hard-edged ball that softens, spreads and lingers for
   * half a minute, black for German shells and white for British.
   */
  flak(p: Vector3, german: boolean): void {
    const base = german ? SMOKE.german : SMOKE.british;
    const dens = german ? 0.95 : 0.4;
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.1, size0: 2.5, size1: 7, color: [6, 3.4, 1.3], alpha0: 1, alpha1: 0 });
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.04, size0: 6, size1: 9, color: [3, 2.4, 1.6], alpha0: 0.8, alpha1: 0 });
    // The star: short, fast streaks of burning filling and splinters.
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2,
        e = rnd(1);
      const c = Math.sqrt(1 - e * e);
      const sp = 70 + Math.random() * 40;
      this.flash({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: Math.cos(a) * c * sp,
        vy: e * sp,
        vz: Math.sin(a) * c * sp,
        life: 0.1 + Math.random() * 0.08,
        size0: 0.35,
        size1: 0.2,
        color: [7, 3.8, 1.4],
        alpha0: 1,
        alpha1: 0,
        drag: 6,
        shape: 1,
        stretch: 6,
      });
    }
    this.fireLights.flash(p, 2500, 60, 0.15, FIRE_LIGHT);
    // The ball: a dense core, then lumps that start crisp and soften as they spread.
    const k = german ? 1 : 0.9;
    this.puff({
      x: p.x,
      y: p.y,
      z: p.z,
      life: 26 + Math.random() * 8,
      size0: 2.5,
      size1: 13,
      color: scale(base, 0.85),
      alpha0: 0.95 * k,
      alpha1: 0,
      drag: 1,
      windFollow: 1,
      lift: 0.04,
      hard: 1,
      dens,
      heat: 3,
      heatTau: 0.06,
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
        color: scale(base, 0.9 + Math.random() * 0.2),
        alpha0: (0.5 + Math.random() * 0.3) * k,
        alpha1: 0,
        drag: 1.3,
        windFollow: 1,
        lift: 0.05,
        spin: rnd(0.3),
        hard: 0.9,
        dens,
      });
    }
  }

  /**
   * An explosion in stages, sized by what blew up (`size` 1 a fuel tank .. 5 an ammunition dump): a flash; a
   * fireball of glowing billows that roll upward and cool into black smoke; burning debris thrown out, each
   * trailing flame and smoke; a lingering cloud. On the ground it leaves a burning wreck.
   */
  explosion(p: Vector3, size: number, onGround: boolean): void {
    this.flash({
      x: p.x,
      y: p.y + size * 0.5,
      z: p.z,
      life: 0.3,
      size0: size * 3,
      size1: size * 7,
      color: [5, 3.2, 1.5],
      alpha0: 0.8,
      alpha1: 0,
    });
    this.fireLights.flash(p, 1600 * size * size, 35 + 18 * size, 0.6, FIRE_LIGHT);
    // The fireball: hot billows, glowing from inside, that cool into smoke as they rise.
    for (let i = 0; i < 12; i++) {
      const dx = rnd(1),
        dy = rnd(1),
        dz = rnd(1);
      this.puff({
        x: p.x + dx * size * 0.6,
        y: p.y + dy * size * 0.6,
        z: p.z + dz * size * 0.6,
        vx: dx * size * 3.2,
        vy: dy * size * 2 + size * 1.6,
        vz: dz * size * 3.2,
        life: 7 + Math.random() * 6,
        size0: size * (1 + Math.random() * 0.5),
        size1: size * (4.5 + Math.random() * 2),
        color: SMOKE.oil,
        alpha0: 0.9,
        alpha1: 0,
        drag: 1.6,
        lift: 1.3,
        windFollow: 1,
        spin: rnd(0.6),
        heat: 5 + Math.random() * 2,
        heatTau: 0.3 + Math.random() * 0.25,
        dens: 0.95,
      });
    }
    // Flame tongues at the heart of it.
    for (let i = 0; i < 8; i++) {
      this.flash({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: rnd(size * 4),
        vy: rnd(size * 3) + size * 2,
        vz: rnd(size * 4),
        life: 0.5 + Math.random() * 0.5,
        size0: size * 1.2,
        size1: size * 2.4,
        color: FLAME,
        alpha0: 0.6,
        alpha1: 0,
        drag: 2.5,
        lift: 3,
      });
    }
    // Burning debris, each trailing smoke.
    const nd = Math.round(3 + size * 1.5);
    for (let i = 0; i < nd; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = size * (4 + Math.random() * 5);
      this.debris.push({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: Math.cos(a) * sp,
        vy: size * (2 + Math.random() * 5),
        vz: Math.sin(a) * sp,
        t: 0,
        life: 1.2 + Math.random() * 1.8,
        size: 0.5 + size * 0.12,
        acc: 0,
        flameAcc: 0,
      });
    }
    if (this.debris.length > 96) this.debris.splice(0, this.debris.length - 96);
    // Dark scraps.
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
    // The lingering cloud.
    for (let i = 0; i < 5; i++) {
      this.puff({
        x: p.x + rnd(size),
        y: p.y + size * (0.5 + Math.random()),
        z: p.z + rnd(size),
        vx: rnd(size),
        vy: size * 0.6,
        vz: rnd(size),
        life: 18 + Math.random() * 12,
        size0: size * 2,
        size1: size * 8,
        color: SMOKE.oil,
        alpha0: 0.45,
        alpha1: 0,
        drag: 0.8,
        lift: 0.4,
        windFollow: 1,
        spin: rnd(0.15),
        dens: 0.85,
      });
    }
    if (onGround) this.fires.push({ x: p.x, y: p.y, z: p.z, t: 0, life: 45 + Math.random() * 30, size, seed: Math.random() * 100 });
  }

  /**
   * A bomb bursting on the ground: flash and fireball sized by the charge, a fountain of earth
   * thrown up and falling back, a ring of dust on dry ground, a dust column drifting on the wind.
   * On water, a white plume.
   */
  bombBurst(x: number, y: number, z: number, explosiveKg: number, water: boolean): void {
    const size = bombBurstSize(explosiveKg);
    const p = new Vector3(x, y + 0.3, z);
    if (water) {
      this.flash({ x, y: y + size * 0.4, z, life: 0.2, size0: size * 2, size1: size * 4, color: [4, 2.8, 1.6], alpha0: 0.6, alpha1: 0 });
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
          dens: 0.25,
        });
      return;
    }
    this.explosion(p, size, false);
    const lu = landUseAt(x, z, this.date);
    const chalk = lu === 'trench-zone' || lu === 'shell-cratered';
    const earth: RGB = chalk ? [0.6, 0.57, 0.5] : [0.3, 0.27, 0.23];
    const dust = chalk ? SMOKE.chalk : SMOKE.dust;
    // The earth fountain: a fan of soil, then clods raining back around the crater.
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
        color: scale(earth, 0.85 + Math.random() * 0.3),
        alpha0: 0.9,
        alpha1: 0,
        lift: -9.8,
        drag: 0.6,
        spin: rnd(1),
        dens: 0.9,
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
        color: scale(earth, 0.6),
        alpha0: 1,
        alpha1: 1,
        lift: -9.8,
        drag: 0.25,
        shape: 1,
        spin: rnd(6),
      });
    }
    // The shock ring: dust blown out along dry ground.
    if (lu !== 'forest' && lu !== 'town') {
      const n = 14;
      for (let i = 0; i < n; i++) {
        const a = ((i + Math.random() * 0.5) / n) * Math.PI * 2;
        const sp = size * (6 + Math.random() * 2);
        this.puff({
          x: x + Math.cos(a) * size * 0.5,
          y: y + size * 0.25,
          z: z + Math.sin(a) * size * 0.5,
          vx: Math.cos(a) * sp,
          vy: 0.3,
          vz: Math.sin(a) * sp,
          life: 5 + Math.random() * 3,
          size0: size * 0.6,
          size1: size * 3,
          color: scale(dust, 0.75 + Math.random() * 0.15),
          alpha0: 0.55,
          alpha1: 0,
          drag: 2.2,
          windFollow: 0.6,
          lift: 0.1,
          dens: 0.5,
        });
      }
    }
    // The column, drifting.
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
        color: scale(dust, 1.1),
        alpha0: 0.5,
        alpha1: 0,
        drag: 0.6,
        windFollow: 1,
        lift: 0.2,
        dens: 0.55,
      });
  }

  /**
   * A kite balloon's hydrogen going up in seconds: a great soft ball of fire rolling upward, burning fabric, and
   * a column of black smoke that stays for a minute. The falling envelope then burns (balloonFire).
   */
  hydrogenFireball(p: Vector3): void {
    this.flash({ x: p.x, y: p.y, z: p.z, life: 0.3, size0: 20, size1: 45, color: [4, 2.6, 1.3], alpha0: 0.8, alpha1: 0 });
    this.fireLights.flash(p, 60_000, 260, 3.5, FIRE_LIGHT);
    // The ball of fire: billows glowing for a second or two, then rolling on as smoke.
    for (let i = 0; i < 22; i++) {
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
        life: 9 + Math.random() * 6,
        size0: 8 + Math.random() * 6,
        size1: 26 + Math.random() * 16,
        color: SMOKE.oil,
        alpha0: 0.9,
        alpha1: 0,
        drag: 1.2,
        lift: 2,
        windFollow: 1,
        spin: rnd(0.5),
        heat: 6 + Math.random() * 2,
        heatTau: 0.5 + Math.random() * 0.5,
        dens: 0.9,
      });
    }
    for (let i = 0; i < 10; i++) {
      this.flash({
        x: p.x + rnd(6),
        y: p.y + rnd(4),
        z: p.z + rnd(6),
        vy: 6 + Math.random() * 6,
        life: 1 + Math.random() * 1,
        size0: 7,
        size1: 15,
        color: FLAME,
        alpha0: 0.45,
        alpha1: 0,
        drag: 1.5,
        lift: 2,
      });
    }
    // The column that stays.
    for (let i = 0; i < 18; i++) {
      this.puff({
        x: p.x + rnd(8),
        y: p.y + 4 + Math.random() * 10,
        z: p.z + rnd(8),
        vx: rnd(3),
        vy: 6 + Math.random() * 6,
        vz: rnd(3),
        life: 50 + Math.random() * 20,
        size0: 8,
        size1: 34 + Math.random() * 20,
        color: SMOKE.oil,
        alpha0: 0.75,
        alpha1: 0,
        drag: 0.35,
        lift: 0.4,
        windFollow: 1,
        spin: rnd(0.2),
        dens: 0.9,
      });
    }
    // Burning fabric.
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
        color: [4, 2.2, 0.8],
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
    // Strong enough to light the ground and the rigging; at 4000 it lit its own black smoke tan.
    this.fireLights.add(p.x, p.y, p.z, 2500 * intensity, 150, FIRE_LIGHT, 3.7);
    // Rolling fire: round puffs of uneven size (no stretch, so no streaks), spun and thrown outward as they rise,
    // so the fire boils up the envelope; the hottest at the heart, the outer ones cooler, all cooling to dark red
    // tips. Glowing billows of black smoke roll off the top (below).
    const n = Math.random() < dt * 40 * intensity ? 2 : 0;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const out = Math.random();
      const l = 0.7 + Math.random() * 0.6;
      this.puff({
        x: p.x + Math.cos(a) * out * 4,
        y: p.y + rnd(3),
        z: p.z + Math.sin(a) * out * 4,
        vx: Math.cos(a) * (0.8 + out * 2),
        vy: 3.5 + Math.random() * 3,
        vz: Math.sin(a) * (0.8 + out * 2),
        life: l,
        size0: (2 + 2 * intensity) * (0.7 + Math.random() * 0.5),
        size1: (5 + 3.5 * intensity) * (0.8 + Math.random() * 0.5),
        color: FLAME,
        alpha0: 0.95,
        alpha1: 0.55,
        drag: 1.2,
        lift: 3,
        spin: rnd(1.6),
        shape: FLAME_SHAPE,
        heat: FLAME_HOT * (1 + 0.25 * intensity) * (1.15 - out * 0.3),
        heatTau: l * 0.8,
      });
    }
    if (Math.random() < dt * 20 * intensity)
      this.puff({
        x: p.x + rnd(4),
        y: p.y + rnd(3),
        z: p.z + rnd(4),
        vy: 5,
        life: 5,
        size0: 4,
        size1: 12,
        color: SMOKE.oil,
        alpha0: 0.8,
        alpha1: 0,
        drag: 2,
        heat: 5,
        heatTau: 0.5,
        dens: 0.9,
      });
    if (Math.random() < dt * 12 * (0.3 + intensity))
      this.puff({
        x: p.x + rnd(3),
        y: p.y + 4,
        z: p.z + rnd(3),
        vy: 4,
        life: 45,
        size0: 5,
        size1: 24 + 12 * intensity,
        color: SMOKE.oil,
        alpha0: 0.7,
        alpha1: 0,
        drag: 0.5,
        windFollow: 1,
        lift: 0.8,
        dens: 0.9,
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

  /**
   * A burning aircraft's flames: a few large puffs of flame (FLAME_SHAPE, drawn over the scene from a temperature
   * ramp in the alpha pool, sorted with the smoke), laid at uneven gaps (0.6 to 1.4 times FLAME_GAP) and each
   * stretched back from its head along its motion (a negative stretch: nothing reaches forward over the airframe, which
   * hid the target from a pursuer), so they overlap into one licking flame; at 45 m/s the typical puff ends 8 to 15 m
   * behind, and it is longer faster and seen from afar (world.md). Each is born at the
   * yellow-white heart and cools through orange to dark red as it falls behind, where the smoke takes over. About one
   * in five is a tongue that licks out sideways and up, cooler, and tears off. The gas keeps a third of the
   * aircraft's speed and loses it to drag, and a puff lives about FLAME_LENGTH's worth of the aircraft's flight, so
   * the flame's length holds with speed until its lifetime floor (0.36 s) makes it longer; on the ground, with no speed, the flames stand up from the wreck.
   */
  private flameSheet(ac: AircraftEntity, moved: number, dt: number): void {
    const p = ac.state.position;
    const v = ac.state.velocity;
    const speed = v.length();
    // Seen from afar the flame grows, up to FLAME_FAR_GROWTH times as wide and about a third longer by 400 m, so
    // a burning target still reads as burning at 200 to 400 m, where the true flame is a few pixels.
    const far = 1 + (FLAME_FAR_GROWTH - 1) * Math.min(1, Math.max(0, (p.distanceTo(this.camPos) - 60) / 340));
    const life = Math.min(0.9, Math.max(0.36, FLAME_LENGTH / Math.max(1, speed))) * (0.5 + 0.5 * far);
    let acc = (this.flameAcc.get(ac.id) ?? 0) + moved;
    let gap = this.flameGap.get(ac.id) ?? FLAME_GAP;
    let guard = 0;
    while (acc > gap && guard++ < 24) {
      acc -= gap;
      gap = FLAME_GAP * (0.6 + Math.random() * 0.8);
      const back = acc / Math.max(1e-3, moved);
      const x = p.x - v.x * dt * back,
        y = p.y - v.y * dt * back,
        z = p.z - v.z * dt * back;
      const h = Math.max(1e-3, Math.hypot(v.x, v.z));
      const sx = -v.z / h,
        sz = v.x / h;
      // A wreck's flames stand up. In flight they leave along the flight path and rise only as they age (lift), past
      // the tail: seen from a pursuer's place below, a flame rising from its birth lay over the airframe.
      const rise = speed < 8 ? 3 : 0;
      if (Math.random() < 0.2) {
        // A tongue licking out of the flame, cooler, tearing off into the smoke.
        const out = (Math.random() < 0.5 ? -1 : 1) * (2.2 + Math.random() * 2);
        const l = life * (1 + Math.random() * 0.5);
        this.puff({
          x: x + rnd(0.3),
          y: y + rnd(0.3),
          z: z + rnd(0.3),
          vx: v.x * 0.3 + sx * out,
          vy: v.y * 0.3 + rise + (speed < 8 ? 1.2 + Math.random() * 1.8 : 0.5 + Math.random() * 0.7),
          vz: v.z * 0.3 + sz * out,
          life: l,
          size0: (0.5 + Math.random() * 0.3) * Math.sqrt(far),
          size1: (1.3 + Math.random() * 0.6) * Math.sqrt(far),
          color: FLAME,
          alpha0: 0.9,
          alpha1: 0.6,
          drag: 2.2,
          lift: 1.5,
          stretch: -(1.6 + Math.random() * 1.2),
          shape: FLAME_SHAPE,
          heat: FLAME_HOT * (0.62 + Math.random() * 0.2),
          heatTau: l * 0.55,
        });
        continue;
      }
      this.puff({
        x: x + sx * rnd(0.3),
        y: y + rnd(0.25),
        z: z + sz * rnd(0.3),
        vx: v.x * 0.33 + sx * rnd(0.9),
        vy: v.y * 0.33 + rise + Math.random() * 0.8,
        vz: v.z * 0.33 + sz * rnd(0.9),
        life: life * (0.6 + Math.random() * 0.4),
        size0: (0.9 + Math.random() * 0.35) * far,
        size1: (2.1 + Math.random() * 0.8) * far,
        color: FLAME,
        alpha0: 0.95,
        alpha1: 0.7,
        drag: 2.5,
        lift: 2,
        spin: rnd(0.6),
        stretch: speed < 8 ? 0.5 : -(0.8 + Math.random() * 0.7),
        shape: FLAME_SHAPE,
        heat: FLAME_HOT * (1.05 + Math.random() * 0.15),
        heatTau: life * 0.95,
      });
    }
    this.flameAcc.set(ac.id, acc);
    this.flameGap.set(ac.id, gap);
  }

  // --- per-frame ---------------------------------------------------------------

  /**
   * The trail of a damaged aircraft, emitted by distance flown. Burning: flame tongues licking back from the fire
   * and glowing billows that cool into one rope of black oily smoke, twisting round the flight path, with sparks
   * and burning scraps. Smoking: pale grey (a light hit) or dark oily grey (a dead engine).
   */
  private damageTrail(ac: AircraftEntity, moved: number, dt: number, light = true): void {
    const d = ac.damage;
    const p = ac.state.position;
    const onGround = ac.state.onGround || ac.outcome === 'crashed';
    if (onGround && !d.onFire) return;
    if (d.onFire) {
      // The light sits in the flame, a few metres behind the engine, and lights the fuselage and wings near it.
      const v = ac.state.velocity;
      // Far enough back and low enough that no part of the aircraft is within about 5 m of it: closer, its
      // 1/d² falloff bleached the upper wing white (power 190, then a hot spot at 100 and 5 m back).
      const k = 7 / Math.max(7, v.length());
      if (light) this.fireLights.add(p.x - v.x * k, p.y - 0.3 - v.y * k, p.z - v.z * k, 50, 45, FIRE_LIGHT, ac.id);
      this.flameSheet(ac, Math.max(moved, onGround ? dt * 6 : 0), dt);
    }
    const spacing = d.onFire ? TRAIL_SPACING.fire : TRAIL_SPACING.smoke;
    let acc = (this.emitAcc.get(ac.id) ?? 0) + Math.max(moved, onGround ? dt * 6 : 0);
    const v = ac.state.velocity;
    // The rope twists round the flight path: a slow helix in the plane across it.
    const speed = Math.max(1, v.length());
    this.side.set(-v.z, 0, v.x).divideScalar(Math.max(1e-3, Math.hypot(v.x, v.z)));
    this.upv.crossVectors(this.side, v).divideScalar(speed);
    let phase = this.twist.get(ac.id) ?? Math.random() * 6;
    let guard = 0;
    while (acc > spacing && guard++ < 12) {
      acc -= spacing;
      phase += spacing * 0.09;
      const back = acc / Math.max(1e-3, moved);
      const x = p.x - v.x * dt * back,
        y = p.y - v.y * dt * back,
        z = p.z - v.z * dt * back;
      const tw = d.onFire ? 0.7 : 0.4;
      const ox = (this.side.x * Math.cos(phase) + this.upv.x * Math.sin(phase)) * tw;
      const oy = (this.side.y * Math.cos(phase) + this.upv.y * Math.sin(phase)) * tw;
      const oz = (this.side.z * Math.cos(phase) + this.upv.z * Math.sin(phase)) * tw;
      if (d.onFire) {
        // Smoke, born inside the flame and glowing dull red there. It thickens over SMOKE_TAKEOVER meters of the
        // flight, so it is thin and red-brown in the flame's tail and black a few meters past it, with no gap
        // between (the default fade-in, a twelfth of its life, left some 40 m of see-through brown). (The
        // flames have their own, finer spacing: flameSheet.)
        this.puff({
          x: x + ox + rnd(0.5),
          y: y + oy + rnd(0.5),
          z: z + oz + rnd(0.5),
          vx: rnd(2),
          vy: 0.8,
          vz: rnd(2),
          life: 9 + Math.random() * 7,
          size0: 1.2,
          size1: 11 + Math.random() * 10,
          color: SMOKE.oil,
          alpha0: 0.5 + Math.random() * 0.18,
          alpha1: 0,
          drag: 0.6,
          windFollow: 1,
          lift: 0.7,
          spin: rnd(0.4),
          fadeIn: Math.min(1, SMOKE_TAKEOVER / speed),
          heat: 1,
          heatTau: 0.15,
          dens: 0.95,
        });
        if (Math.random() < 0.18)
          this.flash({
            x,
            y,
            z,
            vx: rnd(6),
            vy: rnd(4) + 1,
            vz: rnd(6),
            life: 0.6 + Math.random() * 0.8,
            size0: 0.18,
            size1: 0.08,
            // Orange embers: added, so a brighter colour would sum to white specks.
            color: [1.4, 0.32, 0.04],
            alpha0: 1,
            alpha1: 0.2,
            drag: 1.2,
            lift: -6,
            shape: 1,
            stretch: 2,
          });
      } else {
        const oily = d.engineDead;
        this.puff({
          x: x + ox + rnd(0.3),
          y: y + oy + rnd(0.3),
          z: z + oz + rnd(0.3),
          vx: rnd(0.8),
          vy: 0.3,
          vz: rnd(0.8),
          life: 4 + Math.random() * 4,
          size0: 0.9,
          size1: 7 + Math.random() * 3,
          color: oily ? SMOKE.engine : SMOKE.steam,
          alpha0: oily ? 0.36 : 0.23,
          alpha1: 0,
          drag: 0.6,
          windFollow: 1,
          lift: 0.3,
          spin: rnd(0.3),
          dens: oily ? 0.8 : 0.4,
        });
      }
    }
    this.twist.set(ac.id, phase);
    this.emitAcc.set(ac.id, acc);
  }

  /** Seconds of flight in each second of `update`'s dt: the flight's time compression (flightSession.ts), else 1. */
  setTimeScale(scale: number): void {
    this.timeScale = Math.max(1, scale);
  }

  /**
   * Lay the last moments of a damaged aircraft's trail at once, along its path as its velocity gives it now, each puff
   * born as old as it would be had the aircraft flown there (LAID_SECONDS): its effects start from nothing after a
   * replay's jump, and a paused replay or photo mode has no flight to lay them by. On the ground a wreck's flames
   * stand up where it lies.
   */
  private layTrail(ac: AircraftEntity): void {
    const p = ac.state.position;
    const v = ac.state.velocity;
    const speed = v.length();
    const h = Math.min(LAID_SECONDS, LAID_METERS / Math.max(1, speed)) / LAID_STEPS;
    const at = this.laidAt.copy(p);
    try {
      for (let k = LAID_STEPS - 1; k >= 0; k--) {
        this.aged = k * h;
        p.copy(at).addScaledVector(v, -k * h);
        this.damageTrail(ac, speed * h, h, k === 0);
      }
    } finally {
      p.copy(at);
      this.aged = 0;
    }
  }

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
        if (this.fromNothing && (d.smoking || d.onFire || d.engineDead)) this.layTrail(ac);
        continue;
      }
      const moved = last.distanceTo(p);
      last.copy(p);
      if (moved > fastestFlight() * this.timeScale * dt + 1) {
        // Farther than it can fly in the frame (a replay's jump, a respawn): not flight, so nothing is laid over
        // the distance, and the emitters start again from here.
        this.emitAcc.delete(ac.id);
        this.flameAcc.delete(ac.id);
        this.exhaustAcc.delete(ac.id);
        continue;
      }
      if (!(d.smoking || d.onFire || d.engineDead)) this.exhaust(ac, moved);
      if (!(d.smoking || d.onFire || d.engineDead)) continue;
      this.damageTrail(ac, moved, dt);
    }
    this.fromNothing = false;
    // Burning balloons are driven by the renderer from each visual's burn state (balloonFire).
    // Burning debris thrown by explosions.
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const b = this.debris[i];
      b.t += dt;
      const k = Math.exp(-0.6 * dt);
      b.vx *= k;
      b.vz *= k;
      b.vy = b.vy * k - 9.8 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      if (b.t > b.life) {
        this.debris[i] = this.debris[this.debris.length - 1];
        this.debris.pop();
        continue;
      }
      const step = Math.hypot(b.vx, b.vy, b.vz) * dt;
      b.acc += step;
      b.flameAcc += step;
      const burn = 1 - b.t / b.life;
      while (b.flameAcc > 0.5) {
        b.flameAcc -= 0.5;
        // A small ragged flame: puffs of uneven size and stretch, thrown a little sideways and licking up, so no
        // two are alike (equal puffs along the path read as orange capsules). Each cools to dark red as it falls
        // behind the scrap, and a short trail of black smoke follows.
        const l = 0.14 + Math.random() * 0.16;
        const k = b.size * (0.5 + 0.5 * burn) * (0.45 + Math.random() * 0.55);
        this.puff({
          x: b.x + rnd(0.15),
          y: b.y + rnd(0.15),
          z: b.z + rnd(0.15),
          vx: b.vx * 0.15 + rnd(1.4),
          vy: b.vy * 0.15 + 1.2 + Math.random() * 1.5,
          vz: b.vz * 0.15 + rnd(1.4),
          life: l,
          size0: k * 0.8,
          size1: k * 1.5,
          color: FLAME,
          alpha0: 0.95,
          alpha1: 0.55,
          drag: 2.5,
          lift: 3,
          spin: rnd(2),
          stretch: 0.15 + Math.random() * 0.9,
          shape: FLAME_SHAPE,
          heat: FLAME_HOT * (0.75 + 0.4 * burn) * (0.85 + Math.random() * 0.3),
          heatTau: l * 0.5,
        });
      }
      while (b.acc > 1.2) {
        b.acc -= 1.2;
        this.puff({
          x: b.x,
          y: b.y,
          z: b.z,
          vx: rnd(0.5),
          vy: 0.5,
          vz: rnd(0.5),
          life: 0.6 + Math.random() * 0.5,
          size0: b.size * 0.5,
          size1: b.size * 3,
          color: SMOKE.oil,
          alpha0: 0.45 * burn + 0.2,
          alpha1: 0,
          drag: 1,
          windFollow: 1,
          lift: 0.4,
          fadeIn: 0.08,
          heat: 1.2,
          heatTau: 0.12,
          dens: 0.95,
        });
      }
    }
    // Ground fires: wrecks burning on the ground, with a tall column of smoke seen from kilometers away.
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.t += dt;
      if (f.t > f.life) {
        this.fires.splice(i, 1);
        continue;
      }
      const k = 1 - f.t / f.life;
      this.fireLights.add(f.x, f.y + 1 + f.size * 0.8, f.z, 260 * f.size * (0.4 + 0.6 * k), 25 + 12 * f.size, FIRE_LIGHT, f.seed);
      // Flames standing up from it, licking and cooling to dark red at their tips (the alpha pool's FLAME_SHAPE).
      if (Math.random() < dt * 16 * (0.3 + 0.7 * k)) {
        const l = 0.7 + Math.random() * 0.5;
        this.puff({
          x: f.x + rnd(f.size * 0.6),
          y: f.y + 0.3 + Math.random() * f.size * 0.3,
          z: f.z + rnd(f.size * 0.6),
          vx: rnd(0.6),
          vy: 1.5 + f.size * 0.5,
          vz: rnd(0.6),
          life: l,
          size0: f.size * (0.55 + Math.random() * 0.25),
          size1: f.size * (1.1 + Math.random() * 0.4),
          color: FLAME,
          alpha0: 0.95,
          alpha1: 0.6,
          drag: 1.2,
          lift: 2.5,
          windFollow: 0.3,
          spin: rnd(0.5),
          stretch: 0.4 + Math.random() * 0.5,
          shape: FLAME_SHAPE,
          heat: FLAME_HOT * (0.85 + 0.3 * k + Math.random() * 0.1),
          heatTau: l * 0.6,
        });
      }
      // Glowing smoke leaving the flames.
      if (Math.random() < dt * 4 * (0.3 + k))
        this.puff({
          x: f.x + rnd(f.size * 0.4),
          y: f.y + f.size * 0.6,
          z: f.z + rnd(f.size * 0.4),
          vy: 3 + f.size * 0.8,
          life: 4,
          size0: f.size * 0.9,
          size1: f.size * 2.5,
          color: SMOKE.oil,
          alpha0: 0.7,
          alpha1: 0,
          drag: 1,
          heat: 3 * k + 0.8,
          heatTau: 0.5,
          dens: 0.9,
        });
      // The column.
      if (Math.random() < dt * 6)
        this.puff({
          x: f.x + rnd(f.size * 0.3),
          y: f.y + f.size,
          z: f.z + rnd(f.size * 0.3),
          vy: 8 + f.size * 2,
          vx: rnd(0.6),
          vz: rnd(0.6),
          life: 34 + Math.random() * 10,
          size0: f.size * 0.9,
          size1: f.size * 16,
          color: SMOKE.oil,
          alpha0: 0.6 * k + 0.12,
          alpha1: 0,
          drag: 0.08,
          windFollow: 1,
          lift: 0.5,
          spin: rnd(0.15),
          dens: 0.9,
        });
    }
    // Forget aircraft that left the world.
    if (this.lastPos.size > world.aircraft.length + 8) {
      const ids = new Set(world.aircraft.map((a) => a.id));
      for (const id of this.lastPos.keys()) if (!ids.has(id)) this.lastPos.delete(id);
      for (const id of this.exhaustAcc.keys()) if (!ids.has(id)) this.exhaustAcc.delete(id);
      for (const id of this.emitAcc.keys()) if (!ids.has(id)) this.emitAcc.delete(id);
      for (const id of this.twist.keys()) if (!ids.has(id)) this.twist.delete(id);
      for (const id of this.flameAcc.keys()) if (!ids.has(id)) this.flameAcc.delete(id);
      for (const id of this.flameGap.keys()) if (!ids.has(id)) this.flameGap.delete(id);
    }
    this.fireLights.update(dt, this.camPos, !this.simple);
    this.smoke.update(dt, this.wind, camera, true);
    this.glow.update(dt, this.wind, camera, false);
  }

  /**
   * Nothing left in flight or on the ground (a replay jumping): puffs, flashes, fires, fire lights and the emitters'
   * distance counts. `keepCraters` (a jump forward) keeps the craters already made. The next update lays the last
   * moments of each damaged aircraft's trail again (layTrail).
   */
  clear(keepCraters = false): void {
    this.smoke.clear();
    this.glow.clear();
    this.bombs.clear(keepCraters);
    this.fires.length = 0;
    this.debris.length = 0;
    this.emitAcc.clear();
    this.lastPos.clear();
    this.exhaustAcc.clear();
    this.twist.clear();
    this.flameAcc.clear();
    this.flameGap.clear();
    this.fireLights.clear();
    this.fromNothing = true;
  }

  dispose(): void {
    this.smoke.dispose();
    this.glow.dispose();
    this.tracers.dispose();
    this.bombs.dispose();
    this.fireLights.dispose();
  }
}
