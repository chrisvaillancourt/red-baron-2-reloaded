/**
 * Light from fire: a fixed pool of point lights, present from the first frame, given each frame to the fires that
 * matter most from where the camera is (burning aircraft, wrecks and balloons, explosions, muzzle flashes).
 *
 * The count never changes in flight: three builds the lights into every lit material's shader, so adding a light
 * later would rebuild them all. An unused light stays in the scene, far away at zero intensity. Cloud shadows dim
 * only the sun (cloudShadowNodes.ts), so these light the ground under a cloud too.
 *
 * The first `FIRE_LIGHT_SLOTS` chosen are also handed to the smoke shader (particles.ts), which lights the smoke
 * near a fire with a falloff of its own: `color × power × (1 − d²/r²) / (d² + 9)`, softer than three's up close.
 */
import { Group, PointLight, Vector3 } from 'three';
import { FIRE_LIGHT_SLOTS, type SmokeLighting } from './particles';

interface Source {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  power: number;
  radius: number;
  seed: number;
  score: number;
}

interface Flash {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  power: number;
  radius: number;
  t: number;
  life: number;
}

/** Fires offered in one frame, at most: the pool of sources grows to this, reused from frame to frame. */
const MAX_SOURCES = 1024;
const MAX_FLASHES = 48;
const FAR = -1e5;
const ANY_CAMERA = new Vector3();

export class FireLights {
  readonly group = new Group();
  readonly lights: PointLight[] = [];
  /** Every fire offered this frame, far ones too: update() drops those out of reach before it chooses. */
  private readonly sources: Source[] = [];
  private readonly picked: Source[] = [];
  private n = 0;
  private readonly flashes: Flash[] = [];
  /** Live flashes: the first `nf` of `flashes`. */
  private nf = 0;
  private clock = 0;

  constructor(
    count: number,
    private readonly lighting: SmokeLighting,
  ) {
    this.group.name = 'fire-lights';
    for (let i = 0; i < count; i++) {
      const l = new PointLight(0xffa040, 0, 40, 2);
      l.castShadow = false;
      l.position.set(0, FAR, 0);
      this.lights.push(l);
      this.group.add(l);
    }
  }

  /** How many fires are lit now (diagnostics and tests). */
  get active(): number {
    return this.picked.length;
  }

  /** Offer a steady fire for this frame: `power` ≈ candela (irradiance `power / d²`), `radius` where it ends. */
  add(x: number, y: number, z: number, power: number, radius: number, rgb: readonly [number, number, number], seed: number): void {
    this.offer(x, y, z, power, radius, rgb[0], rgb[1], rgb[2], seed);
  }

  private offer(x: number, y: number, z: number, power: number, radius: number, r: number, g: number, b: number, seed: number): void {
    if (power <= 0 || this.n >= MAX_SOURCES) return;
    if (this.n === this.sources.length) this.sources.push({ x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, power: 0, radius: 1, seed: 0, score: 0 });
    const s = this.sources[this.n++];
    s.x = x;
    s.y = y;
    s.z = z;
    s.r = r;
    s.g = g;
    s.b = b;
    s.power = power;
    s.radius = radius;
    s.seed = seed;
  }

  /** A flash that fades over `life` seconds (explosions, flak, muzzle flashes). */
  flash(p: Vector3, power: number, radius: number, life: number, rgb: readonly [number, number, number]): void {
    if (this.lights.length === 0 && this.lighting.firePos.length === 0) return;
    let f: Flash;
    if (this.nf < MAX_FLASHES) {
      // Flash objects are kept when they end and used again, so a flash makes nothing new once the pool is warm.
      if (this.nf === this.flashes.length) this.flashes.push({ x: 0, y: 0, z: 0, r: 0, g: 0, b: 0, power: 0, radius: 1, t: 0, life: 1 });
      f = this.flashes[this.nf++];
    } else {
      // Replace the one nearest its end.
      f = this.flashes[0];
      for (let i = 1; i < this.nf; i++) {
        const o = this.flashes[i];
        if (o.life - o.t < f.life - f.t) f = o;
      }
    }
    f.x = p.x;
    f.y = p.y;
    f.z = p.z;
    f.r = rgb[0];
    f.g = rgb[1];
    f.b = rgb[2];
    f.power = power;
    f.radius = radius;
    f.t = 0;
    f.life = life;
  }

  /** Age the flashes, choose the fires that matter most from `cam` and hand them to the lights and the smoke. */
  update(dt: number, cam: Vector3, enabled: boolean): void {
    this.clock += dt;
    for (let i = this.nf - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.t += dt;
      if (f.t >= f.life) {
        // Swap the spent one past the live ones, where it waits to be used again.
        const last = --this.nf;
        this.flashes[i] = this.flashes[last];
        this.flashes[last] = f;
        continue;
      }
      const k = 1 - f.t / f.life;
      this.offer(f.x, f.y, f.z, f.power * k * k, f.radius, f.r, f.g, f.b, -1);
    }
    const picked = this.picked;
    picked.length = 0;
    const slots = enabled ? Math.max(this.lights.length, FIRE_LIGHT_SLOTS) : 0;
    for (let i = 0; i < (slots > 0 ? this.n : 0); i++) {
      const s = this.sources[i];
      const dx = s.x - cam.x,
        dy = s.y - cam.y,
        dz = s.z - cam.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      // What it adds to the nearest lit things in view, roughly: a fire out of its own reach counts for little.
      s.score = s.power / (d2 + s.radius * s.radius);
      if (d2 > (s.radius + 1500) ** 2) continue;
      // Keep the best `slots` in descending order (the lists are short).
      if (picked.length < slots || s.score > picked[picked.length - 1].score) {
        let j = picked.length < slots ? picked.length : picked.length - 1;
        if (picked.length < slots) picked.push(s);
        while (j > 0 && picked[j - 1].score < s.score) {
          picked[j] = picked[j - 1];
          j--;
        }
        picked[j] = s;
      }
    }
    const t = this.clock;
    for (let i = 0; i < Math.max(this.lights.length, FIRE_LIGHT_SLOTS); i++) {
      const s = picked[i];
      let power = 0;
      if (s) {
        // Flames flicker; flashes (seed < 0) only fade.
        const flick = s.seed < 0 ? 1 : 0.72 + 0.18 * Math.sin(t * 13.1 + s.seed * 7.3) + 0.1 * Math.sin(t * 29.7 + s.seed * 3.1);
        power = s.power * flick;
      }
      const l = this.lights[i];
      if (l) {
        if (s) {
          l.position.set(s.x, s.y, s.z);
          l.color.setRGB(s.r, s.g, s.b);
          l.intensity = power;
          l.distance = s.radius;
        } else {
          l.intensity = 0;
          l.position.set(0, FAR, 0);
        }
      }
      if (i < FIRE_LIGHT_SLOTS) {
        const P = this.lighting.firePos[i];
        const C = this.lighting.fireCol[i];
        if (s) {
          P.set(s.x, s.y, s.z, s.radius);
          C.set(s.r * power, s.g * power, s.b * power, 0);
        } else {
          P.set(0, FAR, 0, 1);
          C.set(0, 0, 0, 0);
        }
      }
    }
    this.n = 0;
  }

  /** Put every fire and flash out at once (a replay jumping): the lights go dark and the smoke stops glowing. */
  clear(): void {
    this.nf = 0;
    this.n = 0;
    this.update(0, ANY_CAMERA, false);
  }

  dispose(): void {
    for (const l of this.lights) l.dispose();
  }
}
