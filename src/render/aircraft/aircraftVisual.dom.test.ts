/**
 * The distant version inside a real aircraft visual: built in a browser, which has the canvases the
 * liveries are painted on. Nothing is drawn: the test does what three does while it collects what to
 * draw (the root's `update(camera)`, after `scene.updateMatrixWorld()`).
 */
import { Matrix4, Mesh, PerspectiveCamera, Scene, Vector3, type Object3D, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { defaultLivery } from './livery';
import { getAircraft } from '../../data/aircraft';
import { makeAircraft } from '../../sim/testUtil';
import type { AircraftId } from '../../core/types';
import { createAircraftVisual } from './aircraftVisual';
import { drawEverythingOnce } from '../prewarm';

const HEIGHT = 1290;

async function setup(id: AircraftId) {
  const spec = getAircraft(id);
  const visual = await createAircraftVisual(spec, defaultLivery(spec), 'high');
  expect(visual.object.userData.fallback, 'the model loaded').toBeFalsy();
  const scene = new Scene();
  scene.add(visual.object);
  const camera = new PerspectiveCamera(70, 16 / 9, 1, 20000);
  const root = visual.object as Object3D & { isLOD: boolean; autoUpdate: boolean; update(c: PerspectiveCamera): void };
  const detailed = root.getObjectByName('Detailed')!;
  const distant = root.getObjectByName('DistantVersion')!;
  const dot = root.getObjectByName('SpotDot')!;
  const renderer = { domElement: { height: HEIGHT }, getPixelRatio: () => 1 } as unknown as WebGLRenderer;
  /** One frame as three collects it: matrices, the root's choice, then the dot is drawn. */
  const frame = (camAt: Vector3) => {
    camera.position.copy(camAt);
    camera.lookAt(root.position);
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    if (root.isLOD && root.autoUpdate) root.update(camera);
    dot.onBeforeRender(renderer, scene, camera, undefined as never, undefined as never, undefined as never);
  };
  return { spec, visual, scene, camera, root, detailed, distant, frame };
}

/** Distance (m) at which the wingspan covers `px` pixels in a 1290 px tall picture at 70°. */
const distFor = (span: number, px: number) => (span * (HEIGHT / 2)) / Math.tan((35 * Math.PI) / 180) / px;

describe('aircraft visual: distant version', () => {
  it('is chosen by the size on screen, with hysteresis, from the camera of the frame being drawn', async () => {
    const { spec, root, detailed, distant, frame } = await setup('sopwith_camel');
    expect(root.isLOD).toBe(true);
    const at = (px: number) => new Vector3(0, 0, distFor(spec.geometry.span, px));
    frame(at(30));
    frame(at(30));
    expect([detailed.visible, distant.visible]).toEqual([true, false]);
    frame(at(14.5)); // between the limits: stays detailed
    expect(detailed.visible).toBe(true);
    frame(at(13));
    expect([detailed.visible, distant.visible]).toEqual([false, true]);
    frame(at(15)); // between the limits: stays distant
    expect(detailed.visible).toBe(false);
    frame(at(17));
    expect([detailed.visible, distant.visible]).toEqual([true, false]);
  });

  it('counts the stretch toward the edge of the picture, and keeps its choice out of view', async () => {
    const { spec, root, camera, detailed, distant } = await setup('sopwith_camel');
    const f = HEIGHT / 2 / Math.tan((35 * Math.PI) / 180);
    const width = HEIGHT * camera.aspect;
    const theta = Math.atan((0.88 * width) / 2 / f);
    /** One frame from a camera at the origin, looking down -z, with the aircraft at `at`. */
    const frame = (at: Vector3) => {
      root.position.copy(at);
      camera.updateMatrixWorld();
      root.updateMatrixWorld();
      if (root.isLOD && root.autoUpdate) root.update(camera);
    };
    const toward = (d: number, angle: number) => new Vector3(Math.sin(angle) * d, 0, -Math.cos(angle) * d);
    frame(toward(distFor(spec.geometry.span, 30), theta));
    expect(detailed.visible).toBe(true);
    // 13 px in the middle of the picture, but stretched to about twice that near its edge: still detailed.
    frame(toward(distFor(spec.geometry.span, 13), theta));
    expect(detailed.visible).toBe(true);
    frame(toward(distFor(spec.geometry.span, 13), 0));
    expect([detailed.visible, distant.visible]).toEqual([false, true]);
    // Behind the camera, near enough to be detailed if it were seen: it is not drawn, so nothing changes.
    frame(new Vector3(0, 0, distFor(spec.geometry.span, 30)));
    expect([detailed.visible, distant.visible]).toEqual([false, true]);
  });

  it('counts zoom, and the aircraft the camera sits in stays detailed', async () => {
    const { spec, visual, camera, detailed, frame } = await setup('sopwith_camel');
    const far = new Vector3(0, 0, distFor(spec.geometry.span, 10));
    frame(far);
    frame(far);
    expect(detailed.visible).toBe(false);
    camera.zoom = 2;
    frame(far);
    expect(detailed.visible).toBe(true);
    camera.zoom = 1;
    visual.setCockpitView(true);
    frame(far);
    expect(detailed.visible).toBe(true);
  });

  it('has its matrices right in the frame the detail comes back', async () => {
    const { spec, root, detailed, frame } = await setup('albatros_dv');
    const far = distFor(spec.geometry.span, 8);
    frame(new Vector3(0, 0, far));
    frame(new Vector3(0, 0, far));
    expect(detailed.visible).toBe(false);
    // The aircraft flies on while distant; its hidden parts' matrices are left alone.
    root.position.set(300, 50, -200);
    root.rotation.set(0.3, 1.2, -0.4);
    const wing = root.getObjectByName('Wing_Upper_L')!;
    frame(new Vector3(300, 50, -200 + far));
    const stale = wing.matrixWorld.clone();
    // Now the camera comes close: the same frame has to draw the wing where it is.
    frame(new Vector3(300, 50, -190));
    expect(detailed.visible).toBe(true);
    const expected = new Matrix4();
    for (let o: Object3D | null = wing; o; o = o.parent) expected.premultiply(o.matrix);
    expect(wing.matrixWorld.equals(stale)).toBe(false);
    expect(wing.matrixWorld.toArray().map((x) => +x.toFixed(4))).toEqual(expected.toArray().map((x) => +x.toFixed(4)));
  });

  it('chars with the detailed model and loses the same wing', async () => {
    const { visual, root, scene, frame } = await setup('sopwith_camel');
    const { ac } = makeAircraft('sopwith_camel', { altitude: 1000 });
    const mesh = root.getObjectByName('Distant') as Mesh;
    const colors = mesh.geometry.getAttribute('color');
    const before = Array.from(colors.array as Float32Array);
    visual.update(ac, 0.016);
    frame(new Vector3(0, 0, 2000));
    expect(Array.from(colors.array as Float32Array)).toEqual(before);

    ac.damage.zones.leftWing = 1;
    visual.update(ac, 0.016);
    const after = colors.array as Float32Array;
    let darker = 0;
    let same = 0;
    for (let i = 0; i < after.length; i += 3) {
      if (after[i] < before[i] * 0.7) darker++;
      else if (after[i] === before[i]) same++;
    }
    expect(darker).toBeGreaterThan(100);
    expect(same).toBeGreaterThan(darker);

    const drawn = () => Math.min(mesh.geometry.drawRange.count, mesh.geometry.getIndex()!.count);
    const all = drawn();
    const inScene = scene.children.length;
    ac.damage.structuralFailure = true;
    visual.update(ac, 0.016);
    expect(scene.children.length, 'the wing went to the scene').toBeGreaterThan(inScene);
    expect(root.getObjectByName('Wing_Upper_L')).toBeUndefined();
    expect(root.getObjectByName('Wing_Lower_L')).toBeTruthy();
    expect(drawn()).toBeLessThan(all);
    expect(drawn()).toBeGreaterThan(all * 0.7);
    visual.dispose();
  });

  it('is drawn with the detailed model behind the loading screen, and each is left as it was', async () => {
    for (const id of ['sopwith_camel', 'gotha_gv'] as const) {
      const { spec, root, scene, detailed, distant, frame } = await setup(id);
      frame(new Vector3(0, 0, distFor(spec.geometry.span, 30)));
      let during: boolean[] = [];
      drawEverythingOnce(scene, new Scene(), () => {
        frame(new Vector3(0, 0, distFor(spec.geometry.span, 30)));
        during = [detailed.visible, distant.visible, root.autoUpdate];
      });
      expect(during).toEqual([true, true, false]);
      expect([detailed.visible, distant.visible, root.autoUpdate]).toEqual([true, false, true]);
    }
  });
});

describe('aircraft visual: windscreen', () => {
  // The propeller, clouds, smoke, tracers and the dots of distant aircraft are drawn after it, because of their render order.
  it('hides nothing that is drawn after it, and casts no shadow', async () => {
    const { detailed } = await setup('se5a');
    const glass: Mesh[] = [];
    detailed.traverse((o) => {
      const m = (o as Mesh).material;
      if (m && [m].flat().some((x) => x.name === 'Glass')) glass.push(o as Mesh);
    });
    expect(glass.length).toBeGreaterThan(0);
    for (const g of glass) {
      for (const m of [g.material].flat()) if (m.name === 'Glass') expect(m.depthWrite, g.name).toBe(false);
      if (!Array.isArray(g.material)) expect(g.castShadow, g.name).toBe(false);
    }
  });
});
