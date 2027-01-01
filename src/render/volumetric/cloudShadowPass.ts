/**
 * Cloud shadows from the volumetric clouds themselves (docs/world.md, "Clouds"): each texel of the ground shadow
 * map (cloudShadows.ts's square, in the drifting frame) looks up toward the sun through the same carved density
 * the march draws, so a shadow on the ground has the shape of the cloud over it, gaps and wisps included. It is
 * drawn when CloudShadows moves its square or the weather or sun changes, not every frame: the square drifts with
 * the wind like the clouds.
 *
 * The march reads the same map for the shafts of sunlight, so shade on the ground and in the air agree.
 */
import { Vector2, Vector3, type Data3DTexture, type DataTexture, type RenderTarget, type Vector4 } from 'three';
import { Fn, Loop, exp, float, max, screenUV, uniform, vec3, vec4 } from 'three/tsl';
import { NodeMaterial, QuadMesh, type Node, type WebGPURenderer } from 'three/webgpu';
import { EXTINCTION_GAIN, OPAQUE_PATH_M, auxAt, cloudDensity, mapAt, type ShapeUniforms } from './cloudShape';

export const SHADOW_N = 512;

export class CloudShadowPass {
  private readonly u: { square: Node<'vec4'>; sunDir: Node<'vec2'>; sunY: Node<'float'>; band: Node<'vec2'> };
  private readonly sunXZ = new Vector2();
  private readonly bandV = new Vector2();
  private readonly sunYU = uniform(1);
  private readonly quad: QuadMesh;
  private readonly mat: NodeMaterial;

  /**
   * Draws into `target` (CloudShadows.useGpu), over `square` (CloudShadows' rect: x0, z0 in the drifting frame, and
   * 1/span; read by reference, so it follows CloudShadows' moves).
   */
  constructor(
    private readonly target: RenderTarget,
    shape: { map: DataTexture; aux: DataTexture; shape: Data3DTexture; detail: Data3DTexture },
    rect: Node<'vec4'>,
    slab: Node<'vec3'>,
    square: Vector4,
  ) {
    const su: ShapeUniforms = { map: shape.map, aux: shape.aux, rect, shape: shape.shape, detail: shape.detail, slab };
    this.u = { square: uniform(square), sunDir: uniform(this.sunXZ), sunY: this.sunYU, band: uniform(this.bandV) };
    const u = this.u;
    const sigma = EXTINCTION_GAIN / OPAQUE_PATH_M;
    const fn = Fn(() => {
      // screenUV's v runs down the target; the square's z runs up the texture (v = (z - z0) / span), as CloudShadows.
      const g = u.square.xy.add(screenUV.div(u.square.zw)).toVar();
      const tau = float(0).toVar();
      const n = 16;
      const dy = u.band.y.sub(u.band.x).div(n).toVar();
      // From a ground point, the ray toward the sun reaches height y at g + sun.xz / sun.y · y.
      const slope = u.sunDir.div(max(u.sunY, 0.12)).toVar();
      Loop(n, ({ i }: { i: Node<'int'> }) => {
        const y = u.band.x.add(dy.mul(float(i).add(0.5)));
        const xz = g.add(slope.mul(y));
        const q = vec3(xz.x, y, xz.y);
        tau.addAssign(cloudDensity(su, q, mapAt(su, xz), auxAt(su, xz), false));
      });
      const path = dy.div(max(u.sunY, 0.12));
      return vec4(float(1).sub(exp(tau.mul(path).mul(sigma).negate())), 0, 0, 1);
    });
    this.mat = new NodeMaterial();
    this.mat.name = 'CloudShadowPass';
    this.mat.fragmentNode = fn();
    this.mat.depthTest = false;
    this.mat.depthWrite = false;
    this.quad = new QuadMesh(this.mat);
  }

  /** Draw the square for the sun direction `sun` and the clouds' height band (lowest, highest). */
  render(renderer: WebGPURenderer, sun: Vector3, band: Vector2): void {
    this.sunXZ.set(sun.x, sun.z);
    this.sunYU.value = sun.y;
    this.bandV.copy(band);
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
    renderer.setRenderTarget(null);
  }

  dispose(): void {
    this.mat.dispose();
  }
}
