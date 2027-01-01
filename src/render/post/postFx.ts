/**
 * Post effects on three's RenderPipeline (docs/world.md, "Renderer"), in this order:
 *
 * 1. a scene pass, in linear high dynamic range (half float), multisampled when the preset has anti-aliasing;
 * 2. on High and Ultra, three's bloom on that high-range picture (it replaced D-123's display-space glow);
 * 3. tone mapping (ACES, the renderer's exposure) and the sRGB encoding;
 * 4. the color grade (`grade.ts`, from sun height, overcast and visibility), vignette and film grain, on
 *    display values as before.
 *
 * Low has no post effects (`effects: false`: the pipeline only tone-maps, with an opaque result) and Medium no
 * bloom (quality.ts). With `enabled` off, render() draws the scene straight to the canvas, tone-mapped by the
 * renderer, with no effects: a diagnostic, in which alpha below 1 lets the page show through.
 *
 * An overlay (Airfield Defense's guns) is a second scene pass with its own camera and its own depth, laid over
 * the first by its alpha before the bloom, so the effects cover both.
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
  /** Bloom strength: how much of the blurred bright light is added to the high-range picture. */
  bloomStrength: number;
  /** Linear luminance above which pixels glow (0.8 tone-maps to about 0.86 on screen, the old display threshold). */
  bloomThreshold: number;
  /** Bloom radius, 0..1 (three's BloomNode). */
  bloomRadius: number;
  vignette: number;
  grain: number;
}

export const NEUTRAL_GRADE: PostGrade = { contrast: 0, saturation: 1, gain: [1, 1, 1], lift: [0, 0, 0] };

type V3 = Node<'vec3'>;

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
  private built: { renderer: WebGPURenderer; scene: Scene; camera: Camera; overlay: PostOverlay | null } | null = null;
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

  private pipelineFor(renderer: WebGPURenderer, scene: Scene, camera: Camera): RenderPipeline {
    const b = this.built;
    if (this.pipeline && b && b.renderer === renderer && b.scene === scene && b.camera === camera && b.overlay === this.overlay)
      return this.pipeline;
    this.pipeline?.dispose();
    const scenePass = pass(scene, camera);
    let color: Node<'vec4'> = scenePass.getTextureNode('output');
    if (this.overlay) {
      const over = pass(this.overlay.scene, this.overlay.camera).getTextureNode('output') as unknown as Node<'vec4'>;
      color = vec4(mix(color.rgb, over.rgb, over.a), 1);
    }
    let hdr: V3 = color.rgb;
    if (this.options.effects && this.options.bloom)
      hdr = hdr.add(bloom(color, this.options.bloomStrength, this.options.bloomRadius, this.options.bloomThreshold).rgb);
    const display = renderOutput(vec4(hdr, 1)) as unknown as Node<'vec4'>;
    // Alpha 1 always: the canvas must not let the page show through where a material wrote less.
    const pipeline = new RenderPipeline(renderer, vec4(this.options.effects ? gradeNode(display.rgb, this.u) : display.rgb, 1));
    pipeline.outputColorTransform = false;
    this.pipeline = pipeline;
    this.built = { renderer, scene, camera, overlay: this.overlay };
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
