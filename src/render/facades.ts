/**
 * Procedural house detail for the instanced town buildings (towns.ts): windows,
 * doors, sills and rising damp on the walls, tile courses and weathering on the
 * roofs. Everything is laid out in meters from the instance scale, so a long
 * farmhouse gets more bays than a cottage, and every feature averages out to its
 * mean tone once it shrinks below a few pixels (no shimmer from the air).
 *
 * Node materials (visuals plan step 2), a port of the GLSL this file patched into
 * MeshStandardMaterial. The pattern changes the color *after* the instance color
 * is applied (the GLSL ran after `<color_fragment>`: glass and doors are not tinted
 * by the wall's color), so it can't be a `colorNode`, which three multiplies by the
 * instance color afterwards. Each material overrides `setupDiffuseColor` instead.
 *
 * Nothing branches: WGSL allows derivatives only in uniform control flow, so every
 * feature is computed and chosen with `select`/`mix`, with `fwidth` taken first.
 */
import { MeshStandardNodeMaterial, type MeshStandardNodeMaterialParameters, type Node, type NodeBuilder } from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  diffuseColor,
  dot,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  normalGeometry,
  normalize,
  positionGeometry,
  referenceAttribute,
  renderGroup,
  select,
  sin,
  smoothstep,
  step,
  vec2,
  vec3,
  uniform,
  vec4,
  vertexStage,
} from 'three/tsl';

/**
 * Snow lying on the roofs, 0..1, so that they agree with the ground (groundState.ts; each world renderer writes its
 * own value before every drawing, 0 on Low). In renderGroup: the town materials are settled.
 */
export const roofSnow = uniform(0).setGroup(renderGroup);

type F = Node<'float'>;
type V3 = Node<'vec3'>;
type B = Node<'bool'>;

/** Box-filtered coverage of the interval [a, b] along x with filter width w. */
export const facCov = Fn(([x, a, b, w]: [F, F, F, F]) =>
  clamp(
    min(x.add(w.mul(0.5)), b)
      .sub(max(x.sub(w.mul(0.5)), a))
      .div(w),
    0,
    1,
  ),
).setLayout({
  name: 'facCov',
  type: 'float',
  inputs: [
    { name: 'x', type: 'float' },
    { name: 'a', type: 'float' },
    { name: 'b', type: 'float' },
    { name: 'w', type: 'float' },
  ],
});

/** The GLSL `fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453)`, plus an offset inside the sine. */
const sineHash = (p: Node<'vec2'>, add: F | number = 0): F => fract(sin(dot(p, vec2(12.9898, 78.233)).add(add)).mul(43758.5453));

interface Instance {
  /** The instance's scale on each local axis, m. */
  scale: V3;
  /** 0..1, from the instance's position on the map. */
  seed: F;
}

/**
 * Scale and seed of the instance being drawn, computed per vertex from its matrix (the GLSL's `vFacScale`,
 * `vFacSeed`). `referenceAttribute('instanceMatrix')` is how three itself binds an instanced mesh's matrices
 * (Instance.js), per drawn object, so instanced meshes of any size share the build. Not instanced: scale 1, seed 0.
 */
function instanceOf(builder: NodeBuilder): Instance {
  const object = builder.object as { isInstancedMesh?: boolean } | null;
  if (!object?.isInstancedMesh) return { scale: vec3(1), seed: float(0) };
  const m = referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'> & { element(i: number): Node<'vec4'> };
  const scale = vec3(length(m.element(0).xyz), length(m.element(1).xyz), length(m.element(2).xyz));
  return { scale: vertexStage(scale) as V3, seed: vertexStage(sineHash(m.element(3).xz)) as F };
}

/** Walls: unit box (base at y = 0) scaled to w × (h + 0.5) × d, sunk 0.5 m into the ground. */
export function wallPattern(base: V3, local: V3, normal: V3, scale: V3, seed: F): V3 {
  const n = normalize(normal);
  const alongX = abs(n.z).greaterThan(0.5);
  const faceW = select(alongX, scale.x, scale.z);
  const u = select(alongX, local.x, local.z).mul(faceW).add(faceW.mul(0.5)); // 0..faceW, meters
  const v = local.y.mul(scale.y).sub(0.5); // height above ground, m
  const wallH = scale.y.sub(0.5);
  // Derivatives first, in uniform control flow.
  const fw = max(fwidth(u), fwidth(v)).add(1e-4);
  // Rising damp and grime near the ground, sun-bleached higher up.
  const damp = float(1).sub(float(0.16).mul(float(1).sub(smoothstep(0, 0.9, v))));
  const k = damp.mul(seed.mul(0.08).add(0.96));
  // Barns and sheds (low or windowless by chance) keep plain walls.
  const plain = seed.lessThan(0.12);
  const bayW = fract(seed.mul(7.3)).mul(0.6).add(2.6);
  const bays = max(1, floor(faceW.sub(0.8).div(bayW)));
  const margin = faceW.sub(bays.mul(bayW)).mul(0.5);
  const bu = u.sub(margin);
  const bay = floor(bu.div(bayW));
  const inBays = step(0, bu).mul(step(bu, bays.mul(bayW)));
  const lu = bu.sub(bay.mul(bayW)); // 0..bayW within the bay
  const storey = floor(v.div(2.9));
  const lv = v.sub(storey.mul(2.9)); // 0..2.9 within the storey
  const winT = float(2.25);
  // Only storeys whose whole window fits under the eaves.
  const topStorey = floor(wallH.sub(winT).div(2.9));
  const winW = float(0.85);
  const winB = select(storey.lessThan(0.5), float(0.95), float(0.8));
  const wc = bayW.mul(0.5);
  const rows = inBays.mul(step(storey, topStorey));
  // One door on the ground floor, in a bay picked by the seed.
  const doorBay = floor(fract(seed.mul(13.1)).mul(bays));
  const door: B = storey
    .lessThan(0.5)
    .and(abs(bay.sub(doorBay)).lessThan(0.5))
    .and(select(alongX, n.z, n.x).greaterThan(0));
  const winCov = facCov(lu, wc.sub(winW.mul(0.5)), wc.add(winW.mul(0.5)), fw).mul(facCov(lv, winB, winT, fw));
  const doorCov = facCov(lu, wc.sub(0.5), wc.add(0.5), fw).mul(facCov(lv, float(0), float(2.15), fw));
  let win: F = select(door, doorCov, winCov).mul(rows);
  // Shutters either side of the windows on some houses.
  const shuttered = fract(seed.mul(3.7)).greaterThan(0.45);
  const shutCov = facCov(lu, wc.sub(winW.mul(0.5)).sub(0.42), wc.sub(winW.mul(0.5)), fw)
    .add(facCov(lu, wc.add(winW.mul(0.5)), wc.add(winW.mul(0.5)).add(0.42), fw))
    .mul(facCov(lv, winB, winT, fw))
    .mul(rows);
  let shut: F = select(door.not().and(shuttered), shutCov, float(0));
  // facCov filters one bay's window only; once a bay shrinks to a few pixels, blend to
  // the repeating pattern's mean coverage so the facade keeps its average tone.
  const far = smoothstep(0.15, 0.6, fw.div(bayW)).mul(rows);
  const rowFill = winT.sub(winB).div(2.9);
  win = mix(win, winW.div(bayW).mul(rowFill), far);
  shut = mix(shut, select(shuttered, float(0.84).div(bayW).mul(rowFill), float(0)), far);
  const sill = facCov(lu, wc.sub(winW.mul(0.5)).sub(0.1), wc.add(winW.mul(0.5)).add(0.1), fw)
    .mul(facCov(lv, winB.sub(0.12), winB, fw))
    .mul(rows)
    .mul(select(door, float(0), float(1)));
  // Sub-pixel features fade to their average tone (coverage already box-filtered).
  const glass = vec3(0.11, 0.12, 0.14).add(seed.mul(0.06));
  const wood = mix(vec3(0.26, 0.2, 0.15), vec3(0.3, 0.36, 0.3), step(0.5, fract(seed.mul(5.1))));
  let c: V3 = mix(base, wood.mul(1.4), shut.mul(0.85));
  c = mix(c, c.mul(1.25).add(0.05), sill.mul(0.7));
  c = mix(c, select(door, wood, glass), win);
  const walled = select(plain, base, c).mul(k);
  return select(abs(n.y).lessThan(0.5), walled, base);
}

/** Roofs: gable (towns.ts gableRoof) scaled to w × roofH × d; ridge along local z. */
export function roofPattern(base: V3, local: V3, normal: V3, scale: V3, seed: F): V3 {
  const n = normalize(normal);
  // Distance up the slope from the eaves, meters; derivatives in uniform control flow.
  const run = float(0.55).sub(abs(local.x)).mul(scale.x);
  const rise = local.y.mul(scale.y);
  const s = length(vec2(run, rise));
  const along = local.z.mul(scale.z);
  const fw = max(fwidth(s), fwidth(along)).add(1e-4);
  // Tile courses: a dark line every 0.32 m, fading to its mean when sub-pixel.
  const course = fract(s.div(0.32));
  const line = float(1).sub(smoothstep(0, min(0.5, fw.div(0.32).add(0.12)), course));
  const lineK = clamp(float(1).sub(fw.div(0.25)), 0, 1);
  let tone: F = mix(float(0.94), float(1).sub(line.mul(0.28)), lineK);
  // Patchy weathering and moss, more toward the eaves.
  const patchN = sineHash(floor(vec2(s.div(0.9), along.div(0.7))), seed.mul(31));
  tone = tone.mul(mix(float(1), patchN.mul(0.24).add(0.86), clamp(float(1).sub(fw.div(0.6)), 0, 1)));
  tone = tone.mul(smoothstep(0, 2.5, s).mul(0.1).add(0.9));
  // Snow on the slopes, thinning to a ragged line at the eaves; the courses still show through a little.
  const snowK = roofSnow.mul(smoothstep(0.1, patchN.mul(0.5).add(0.5), s)).mul(clamp(float(1).sub(fw.div(1.5)), 0.85, 1));
  const tiled = mix(base.mul(tone), vec3(0.64, 0.66, 0.7).mul(tone.mul(0.25).add(0.75)), snowK);
  return select(abs(n.z).lessThan(0.5), tiled, base);
}

type Pattern = typeof wallPattern;

/** A lit material whose diffuse color, instance color included, is then painted by its pattern. */
abstract class PatternedMaterial extends MeshStandardNodeMaterial {
  protected abstract readonly pattern: Pattern;

  override setupDiffuseColor(builder: NodeBuilder): void {
    super.setupDiffuseColor(builder);
    const { scale, seed } = instanceOf(builder);
    const rgb = this.pattern(diffuseColor.rgb, positionGeometry, normalGeometry, scale, seed);
    diffuseColor.assign(vec4(rgb, diffuseColor.a));
  }
}

/** The walls of intact houses: windows, a door, shutters, sills and rising damp. */
export class FacadeMaterial extends PatternedMaterial {
  protected readonly pattern = wallPattern;
  constructor(params?: MeshStandardNodeMaterialParameters) {
    super(params);
    this.name = 'facades';
  }
}

/** House roofs: tile courses and patchy weathering. */
export class RoofTileMaterial extends PatternedMaterial {
  protected readonly pattern = roofPattern;
  constructor(params?: MeshStandardNodeMaterialParameters) {
    super(params);
    this.name = 'roof-tiles';
  }
}
