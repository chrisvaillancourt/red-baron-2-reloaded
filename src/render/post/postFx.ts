/**
 * Post effects on three's RenderPipeline (docs/world.md, "Renderer"), in this order:
 *
 * 1. a scene pass in high dynamic range (half float), multisampled when the preset has anti-aliasing. It is stored on a
 *    curve (`sceneEncoding.ts`), so that edges and see-through things average as they look, and decoded here;
 * 2. tone mapping (ACES, the renderer's exposure) and the sRGB encoding;
 * 3. on High and Ultra, a glow: three's bloom blur of the display picture's bright pass (`glowPass`), screen-blended
 *    over it. It is today's glow (D-123) on three's blur: the bright pass works on display values, so a white sky
 *    gives at most 1 − threshold and the glow stays on what is brighter than sky and sunlit cloud (sun, fire, flashes);
 * 4. the color grade (`grade.ts`, from sun height, overcast and visibility), vignette and film grain, on
 *    display values as before.
 *
 * Low has no post effects (`effects: false`: the pipeline only tone-maps, with an opaque result) and Medium no
 * bloom (quality.ts). With `enabled` off, render() draws the scene straight to the canvas, tone-mapped by the
 * renderer, with no effects: a diagnostic, in which alpha below 1 lets the page show through.
 *
 * An overlay (Airfield Defense's guns) is a second scene pass with its own camera and its own depth, laid over
 * the first by its alpha before the glow, so the effects cover both.
 */
import { Vector3, type Camera, type Scene } from 'three';
import {
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  pass,
  renderOutput,
  screenCoordinate,
  screenSize,
  screenUV,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { RenderPipeline, type Node, type WebGPURenderer } from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { advanceNodeFrame } from '../gpuRenderer';
import { encodedOutput, sceneDecode } from './sceneEncoding';

/** Grade settings; `PostGrade` values come from the time of day and weather. */
export interface PostGrade {
  /** S-curve contrast blend: 0 = none, 1 = full smoothstep curve. */
  contrast: number;
  /** Saturation multiplier (1 = unchanged). */
  saturation: number;
  /** Per-channel multiplier applied after the curve (white balance / tint). */
  gain: [number, number, number];
  /** Black-level lift per channel (shadows tint). */
  lift: [number, number, number];
}

export interface PostFxOptions {
  /** Grade, vignette and grain (and bloom if `bloom`). Without: tone mapping only (Low). */
  effects: boolean;
  bloom: boolean;
  /** Glow strength: the blurred bright pass, screen-blended over the display picture. */
  bloomStrength: number;
  /** Display value (brightest channel, 0..1) above which pixels glow, with a soft knee of `GLOW_KNEE`. */
  bloomThreshold: number;
  vignette: number;
  grain: number;
}

export const NEUTRAL_GRADE: PostGrade = { contrast: 0, saturation: 1, gain: [1, 1, 1], lift: [0, 0, 0] };

type V3 = Node<'vec3'>;

/** Width of the glow's soft start below the threshold, in display values. */
export const GLOW_KNEE = 0.08;
/**
 * Three's bloom adds its five blur levels with weights that sum to 3 whatever the radius
 * (`mix(f, 1.2 − f, radius)` for f = 1, 0.8, 0.6, 0.4, 0.2), so a flat bright area comes back three times as bright.
 */
const BLOOM_WEIGHT_SUM = 3;

/** Today's bright pass on a display color: the part of the brightest channel above `threshold`, with a soft knee. */
export function glowWeightCpu(c: readonly [number, number, number], threshold: number): number {
  const l = Math.max(c[0], c[1], c[2]);
  let soft = Math.min(2 * GLOW_KNEE, Math.max(0, l - threshold + GLOW_KNEE));
  soft = (soft * soft) / (4 * GLOW_KNEE + 1e-4);
  return Math.max(soft, l - threshold) / Math.max(l, 1e-4);
}

/** `glowWeightCpu` as the bloom's high pass (BloomNode.highPassFn), on display values. */
const glowPass = ({ input, threshold }: { input: Node<'vec4'>; threshold: Node<'float'> }): Node<'vec4'> => {
  const c = input.rgb;
  const l = max(c.r, max(c.g, c.b));
  const s = clamp(l.sub(threshold).add(GLOW_KNEE), 0, 2 * GLOW_KNEE);
  const soft = s.mul(s).div(4 * GLOW_KNEE + 1e-4);
  const w = max(soft, l.sub(threshold)).div(max(l, 1e-4));
  return vec4(c.mul(w), 1);
};

/** COMPOSITE_FRAG of the WebGL game, after tone mapping: grade, vignette, grain on display values. */
function gradeNode(display: V3, u: PostUniforms): V3 {
  const l = dot(display, vec3(0.2126, 0.7152, 0.0722));
  let c: V3 = max(vec3(0), mix(vec3(l), display, u.saturation));
  c = clamp(c, vec3(0), vec3(1));
  c = mix(c, c.mul(c).mul(vec3(3).sub(c.mul(2))), u.contrast);
  c = c.mul(u.gain).add(u.lift.mul(vec3(1).sub(c)));
  const d = screenUV.sub(0.5).mul(vec2(screenSize.x.div(screenSize.y), 1));
  c = c.mul(float(1).sub(u.vignette.mul(smoothstep(0.45, 1.15, length(d).mul(1.25)))));
  // Grain: luminance-weighted so dark areas don't fizz.
  const p = floor(screenCoordinate.xy).add(fract(u.time).mul(917));
  const q = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const p3 = q.add(dot(q, q.yzx.add(33.33))); // no variables: this is built outside an Fn()
  const n = fract(p3.x.add(p3.y).mul(p3.z)).sub(0.5);
  c = c.add(n.mul(u.grain).mul(l.mul(0.65).add(0.35)));
  return clamp(c, vec3(0), vec3(1));
}

interface PostUniforms {
  contrast: Node<'float'>;
  saturation: Node<'float'>;
  gain: V3;
  lift: V3;
  vignette: Node<'float'>;
  grain: Node<'float'>;
  time: Node<'float'>;
}

export interface PostOverlay {
  scene: Scene;
  camera: Camera;
}

export class PostFx {
  enabled = true;
  readonly options: PostFxOptions;
  readonly grade: PostGrade = { ...NEUTRAL_GRADE, gain: [1, 1, 1], lift: [0, 0, 0] };
  private readonly u = {
    contrast: uniform(0),
    saturation: uniform(1),
    gain: uniform(new Vector3(1, 1, 1)),
    lift: uniform(new Vector3(0, 0, 0)),
    vignette: uniform(0),
    grain: uniform(0),
    time: uniform(0),
  };
  private time = 0;
  private pipeline: RenderPipeline | null = null;
  private built: {
    renderer: WebGPURenderer;
    scene: Scene;
    overlay: PostOverlay | null;
    passes: ReturnType<typeof pass>[];
  } | null = null;
  /** Laid over the scene before the effects (Airfield Defense's guns); null for none. */
  overlay: PostOverlay | null = null;

  constructor(options: PostFxOptions) {
    this.options = { ...options };
  }

  /** Draw `scene` through `camera` with the effects, or straight to the canvas when `enabled` is off. */
  render(renderer: WebGPURenderer, scene: Scene, camera: Camera, dt: number): void {
    advanceNodeFrame(renderer);
    if (!this.enabled) {
      renderer.render(scene, camera);
      if (this.overlay) drawOverlay(renderer, this.overlay);
      return;
    }
    this.time += dt;
    const pipeline = this.pipelineFor(renderer, scene, camera);
    const u = this.u;
    u.contrast.value = this.grade.contrast;
    u.saturation.value = this.grade.saturation;
    u.gain.value.set(...this.grade.gain);
    u.lift.value.set(...this.grade.lift);
    u.vignette.value = this.options.vignette;
    u.grain.value = this.options.grain;
    u.time.value = this.time;
    pipeline.render();
  }

  /**
   * Build the pipelines of everything in the scene and the overlay as the passes will use them, in parallel where the
   * browser can. `renderer.compileAsync` alone would build others: the passes' context is part of every shader.
   */
  async compile(renderer: WebGPURenderer, scene: Scene, camera: Camera): Promise<void> {
    if (!this.enabled) {
      await renderer.compileAsync(scene, camera);
      if (this.overlay) await renderer.compileAsync(this.overlay.scene, this.overlay.camera);
      return;
    }
    this.pipelineFor(renderer, scene, camera);
    for (const p of this.built!.passes) await p.compileAsync(renderer);
  }

  private pipelineFor(renderer: WebGPURenderer, scene: Scene, camera: Camera): RenderPipeline {
    const b = this.built;
    if (this.pipeline && b && b.renderer === renderer && b.scene === scene && b.overlay === this.overlay) {
      // Another camera on the same scene (a replay's views, photo mode): the pass looks through it. A new pass would
      // build every shader in view again, in a frame of the flight.
      b.passes[0].camera = camera;
      return this.pipeline;
    }
    this.pipeline?.dispose();
    const encoded = (s: Scene, c: Camera) => Object.assign(pass(s, c), { contextNode: encodedOutput() });
    const passes = [encoded(scene, camera)];
    let stored: V3 = (passes[0].getTextureNode('output') as unknown as Node<'vec4'>).rgb;
    if (this.overlay) {
      passes.push(encoded(this.overlay.scene, this.overlay.camera));
      const over = passes[1].getTextureNode('output') as unknown as Node<'vec4'>;
      // Its edges already carry their share of the empty background, which is black and has no alpha.
      stored = stored.mul(float(1).sub(over.a)).add(over.rgb);
    }
    // Tone mapping named here, not left to the context: the glow's high pass draws into a render target.
    const display = renderOutput(vec4(sceneDecode(stored), 1), renderer.toneMapping, renderer.outputColorSpace) as unknown as Node<'vec4'>;
    let shown: V3 = display.rgb;
    if (this.options.effects && this.options.bloom) {
      const glow = bloom(display, this.options.bloomStrength / BLOOM_WEIGHT_SUM, 0, this.options.bloomThreshold);
      (glow as unknown as { highPassFn: typeof glowPass }).highPassFn = glowPass;
      shown = vec3(1).sub(
        vec3(1)
          .sub(shown)
          .mul(vec3(1).sub(clamp(glow.rgb, vec3(0), vec3(1)))),
      );
    }
    // Alpha 1 always: the canvas must not let the page show through where a material wrote less.
    const pipeline = new RenderPipeline(renderer, vec4(this.options.effects ? gradeNode(shown, this.u) : shown, 1));
    pipeline.outputColorTransform = false;
    this.pipeline = pipeline;
    this.built = { renderer, scene, overlay: this.overlay, passes };
    return pipeline;
  }

  dispose(): void {
    this.pipeline?.dispose();
    this.pipeline = null;
    this.built = null;
  }
}

/** Without effects: the overlay drawn after clearing depth, as the WebGL game did. */
export function drawOverlay(renderer: WebGPURenderer, o: PostOverlay): void {
  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.clearDepth();
  renderer.render(o.scene, o.camera);
  renderer.autoClear = autoClear;
}
