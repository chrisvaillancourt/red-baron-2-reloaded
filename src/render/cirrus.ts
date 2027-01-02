/**
 * High thin cloud, drawn in the sky dome with the volumetric clouds (volumetricShaders.ts; visuals plan step 4): streaks of cirrus at 9 km and,
 * on some days, a faint field of altocumulus cloudlets at 5 km. Each is a plane the view ray meets, patterned
 * with the shared value-noise fbm (nodes/shared.ts), drifting slowly with a high wind, lit by the sun's colour
 * (so gold and pink at dawn and dusk) with a forward-scattering glow, and faded toward the horizon.
 *
 * Which layers a day has, and how much, comes from `cirrusFor(date, weather)`: a hash of the date, so a mission
 * always has the same sky, less of it under a heavy overcast (which hides it) and none in a clear-day haze of
 * poor visibility.
 */
import { Color, Vector2, Vector3 } from 'three';
import { Fn, If, cameraPosition, dot, float, max, mix, pow, smoothstep, uniform, vec2 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import type { Weather } from '../core/types';
import { cloudHash } from '../world/clouds';
import { fbm5, n2 } from './nodes/shared';

type V3 = Node<'vec3'>;

export const CIRRUS_M = 9000;
export const ALTOCUMULUS_M = 5200;

export interface HighCloud {
  /** 0..1 cover of each layer. */
  cirrus: number;
  altocumulus: number;
  /** Direction the streaks lie along (unit, xz). */
  streak: [number, number];
}

/** The day's high cloud: deterministic for a date and weather. */
export function cirrusFor(date: string, w: Weather): HighCloud {
  let d = 0;
  for (let i = 0; i < date.length; i++) d = (d * 31 + date.charCodeAt(i)) | 0;
  const h = (k: number) => cloudHash(d, 911, k);
  const hidden = Math.max(0, 1 - Math.max(0, w.cloudCover - 0.6) / 0.3);
  const cirrus = h(1) < 0.75 ? (0.25 + 0.6 * h(2)) * hidden : 0;
  const altocumulus = h(3) < 0.35 ? (0.3 + 0.5 * h(4)) * hidden * (w.cloudCover < 0.7 ? 1 : 0.4) : 0;
  const a = h(5) * Math.PI * 2;
  return { cirrus, altocumulus, streak: [Math.cos(a), Math.sin(a)] };
}

export function createCirrusUniforms() {
  return {
    cirrusCover: uniform(0),
    altoCover: uniform(0),
    /** Drift of the high layers (m), a slow high wind times mission time. */
    drift: uniform(new Vector2()),
    streak: uniform(new Vector2(1, 0)),
    sunDir: uniform(new Vector3(0, 1, 0)),
    /** Sunlight on the high cloud (linear), and the sky's light on its shaded side. */
    sun: uniform(new Color(1, 1, 1)),
    sky: uniform(new Color(0.4, 0.45, 0.55)),
  };
}
export type CirrusUniforms = ReturnType<typeof createCirrusUniforms>;

/**
 * The high cloud over `base` (linear sky radiance) along `dir` (unit, world): `base` with the layers laid over it.
 */
export function withHighCloud(u: CirrusUniforms, dir: V3, base: V3): V3 {
  const out = base.toVar();
  If(dir.y.greaterThan(0.005).and(u.cirrusCover.add(u.altoCover).greaterThan(0)), () => {
    const c = max(dot(dir, u.sunDir), 0);
    // Thin ice and droplets scatter strongly forward: a bright glow around the sun.
    const glow = float(1).add(pow(c, 6).mul(1.5)).add(pow(c, 40).mul(3));
    const lit = u.sun.rgb.mul(glow).mul(0.22).add(u.sky.rgb.mul(0.9));
    // Altocumulus below, cirrus above: paint the lower first so the cirrus crosses over it.
    // A ray going up meets a layer only from below it, and close under it the pattern collapses onto the camera: each
    // layer fades out over the last 400 m below it (missions can start above the altocumulus).
    If(u.altoCover.greaterThan(0).and(cameraPosition.y.lessThan(ALTOCUMULUS_M)), () => {
      const t = float(ALTOCUMULUS_M).sub(cameraPosition.y).div(dir.y);
      const p = cameraPosition.xz.add(dir.xz.mul(t)).add(u.drift.mul(0.6)).div(900).toVar();
      const big = fbm5(p.mul(0.18));
      const cells = n2(p.mul(2.1))
        .mul(0.6)
        .add(n2(p.mul(4.7).add(3.1)).mul(0.4));
      const cov = smoothstep(0.62, 0.8, cells.mul(0.55).add(big.mul(0.6)).add(u.altoCover.mul(0.25)).sub(0.12));
      const fade = smoothstep(0.03, 0.2, dir.y).mul(smoothstep(0, 400, t.mul(dir.y)));
      const a = cov.mul(u.altoCover).mul(fade).mul(0.7);
      const shade = mix(float(0.75), float(1.05), n2(p.mul(4.7).add(3.1)));
      out.assign(mix(out, lit.mul(shade), a));
    });
    If(u.cirrusCover.greaterThan(0).and(cameraPosition.y.lessThan(CIRRUS_M)), () => {
      const t = float(CIRRUS_M).sub(cameraPosition.y).div(dir.y);
      const w = cameraPosition.xz.add(dir.xz.mul(t)).add(u.drift);
      // Streaks: stretched along the high wind, combed by a slow warp.
      const along = dot(w, u.streak);
      const across = dot(w, vec2(u.streak.y.negate(), u.streak.x));
      const q = vec2(along.div(12000), across.div(2600)).toVar();
      const warp = fbm5(q.mul(0.5).add(7.7));
      const f = fbm5(q.add(vec2(warp.mul(1.6), warp.mul(0.4))));
      // Fibres only where they are wider than a pixel or so: far off (and so near the horizon) they would alias
      // into dotted lines fanning out from the vanishing point.
      const fibres = float(1).sub(smoothstep(6000, 22000, t));
      const fine = n2(q.mul(vec2(3, 7)).add(warp.mul(3)))
        .sub(0.5)
        .mul(fibres);
      const cov = smoothstep(float(0.74).sub(u.cirrusCover.mul(0.26)), 1.02, f.add(fine.mul(0.14)));
      const fade = smoothstep(0.04, 0.35, dir.y).mul(smoothstep(0, 400, t.mul(dir.y)));
      const a = cov.mul(fade).mul(u.cirrusCover).mul(0.42);
      out.assign(mix(out, lit.mul(1.08), a));
    });
  });
  return out;
}

/** Fn form for the sky dome (one compiled function). */
export const highCloudFn = (u: CirrusUniforms) =>
  Fn(([dir, base]: [V3, V3]) => withHighCloud(u, dir, base)).setLayout({
    name: 'skyHighCloud',
    type: 'vec3',
    inputs: [
      { name: 'dir', type: 'vec3' },
      { name: 'base', type: 'vec3' },
    ],
  });
