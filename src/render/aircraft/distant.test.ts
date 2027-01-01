import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  Color,
  DataTexture,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  SRGBColorSpace,
  Vector3,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { getAircraft } from '../../data/aircraft';
import {
  buildDistantShape,
  CHAR_STEP,
  DETAILED_ABOVE_PX,
  DISTANT_BELOW_PX,
  DistantAircraft,
  distantShape,
  showDetailed,
  spanPixels,
  type Paint,
} from './distant';
import { bakeFixedParts } from './parts';
import { buildFallbackModel } from './fallbackModel';
import { detailedTriangles, distantTriangles, openings } from './testing/coverage';

const MODELS = fileURLToPath(new URL('../../../public/models/', import.meta.url));

async function template(id: string): Promise<Object3D> {
  const buf = readFileSync(`${MODELS}${id}.glb`);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new GLTFLoader().parseAsync(ab, '');
  const root = gltf.scene.getObjectByName(`Aircraft_${id}`)!;
  root.removeFromParent();
  root.updateMatrixWorld(true);
  bakeFixedParts(root);
  return root;
}

/** Triangles the detailed model draws (the fixed parts' originals are undrawn, parts.ts). */
function drawnTriangles(root: Object3D): number {
  let n = 0;
  root.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh && m.layers.mask !== 0) n += (m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3;
  });
  return n;
}

const white = (): Paint => ({ color: new Color(1, 1, 1), map: null, chars: true });
const material = new MeshStandardMaterial({ vertexColors: true });

describe('when the distant version is drawn', () => {
  const camel = getAircraft('sopwith_camel').geometry.span;
  const camera = new PerspectiveCamera(70, 1.76, 1, 10000);

  it('sees nothing past the far plane, with depth either way round', () => {
    for (const reversed of [false, true]) {
      const cam = new PerspectiveCamera(70, 1.76, 1, 10_000);
      (cam as unknown as { _reversedDepth: boolean })._reversedDepth = reversed; // the renderer sets it on first use
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      expect(spanPixels(camel, new Vector3(0, 0, -9_000), cam, 720), `reversed ${reversed}`).toBeGreaterThan(0);
      expect(spanPixels(camel, new Vector3(0, 0, -11_000), cam, 720), `reversed ${reversed}`).toBeNaN();
    }
  });
  /** Straight ahead of the camera, which stays at the origin looking down -z. */
  const ahead = (d: number) => new Vector3(0, 0, -d);
  const look = (cam: PerspectiveCamera) => {
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  };

  it('switches below 14 px of wingspan and back above 16, about 600 m for a Camel at 1290 px', () => {
    look(camera);
    const at = (d: number) => spanPixels(camel, ahead(d), camera, 1290);
    expect(at(600)).toBeGreaterThan(DISTANT_BELOW_PX - 2);
    expect(at(600)).toBeLessThan(DISTANT_BELOW_PX);
    expect(showDetailed(true, at(500))).toBe(true);
    expect(showDetailed(true, at(600))).toBe(false);
    // Between the two limits, it keeps what it has.
    const between = (DISTANT_BELOW_PX + DETAILED_ABOVE_PX) / 2;
    expect(showDetailed(true, between)).toBe(true);
    expect(showDetailed(false, between)).toBe(false);
    expect(showDetailed(false, at(480))).toBe(true);
  });

  it('counts zoom, the field of view and the picture height', () => {
    const d = 700;
    look(camera);
    const plain = spanPixels(camel, ahead(d), camera, 1290);
    camera.zoom = 2;
    look(camera);
    expect(spanPixels(camel, ahead(d), camera, 1290)).toBeCloseTo(plain * 2, 6);
    camera.zoom = 1;
    camera.fov = 35;
    look(camera);
    expect(showDetailed(false, spanPixels(camel, ahead(d), camera, 1290))).toBe(true);
    camera.fov = 70;
    look(camera);
    expect(spanPixels(camel, ahead(d), camera, 2580)).toBeCloseTo(plain * 2, 6);
    const ortho = new OrthographicCamera(-10, 10, 10, -10);
    expect(spanPixels(20, ahead(1e6), ortho, 1000)).toBeCloseTo(1000, 6);
  });

  // Off the middle of the picture, perspective stretches what is drawn there (the reviewer's cases).
  for (const [fov, w, h] of [
    [70, 1280, 720],
    [100, 1280, 720],
    [100, 1920, 810],
  ] as const) {
    it(`counts the stretch off the middle of the picture: ${fov}°, ${w}×${h}`, () => {
      const cam = new PerspectiveCamera(fov, w / h, 1, 20000);
      look(cam);
      const f = h / 2 / Math.tan((fov * Math.PI) / 360);
      // 88% of the way to the right edge, as far as a centered Camel that covers 13 px.
      const d = (camel * f) / 13;
      const theta = Math.atan((0.88 * w) / 2 / f);
      const at = new Vector3(Math.sin(theta) * d, 0, -Math.cos(theta) * d);
      // The wingspan lying across the line of sight, on the screen's horizontal: its drawn length.
      const across = new Vector3(Math.cos(theta), 0, Math.sin(theta)).multiplyScalar(camel / 2);
      const tip = (s: number) => ((at.clone().addScaledVector(across, s).project(cam).x + 1) * w) / 2;
      const drawn = tip(1) - tip(-1);
      expect(drawn, 'the case is stretched').toBeGreaterThan(2 * 13);
      const px = spanPixels(camel, at, cam, h);
      expect(px).toBeGreaterThanOrEqual(drawn * 0.98);
      expect(px).toBeLessThan(drawn * 1.05);
      expect(showDetailed(true, px)).toBe(true);
    });
  }

  it('says nothing for an aircraft behind or beside the camera, which is not drawn', () => {
    look(camera);
    expect(spanPixels(camel, new Vector3(0, 0, 2000), camera, 1290)).toBeNaN();
    expect(spanPixels(camel, new Vector3(2000, 0, 0), camera, 1290)).toBeNaN();
    expect(spanPixels(camel, new Vector3(2000, 0, -50), camera, 1290)).toBeNaN();
    // Moving the camera moves what is ahead of it.
    const moved = camera.clone();
    moved.position.set(0, 0, 5000);
    look(moved);
    expect(spanPixels(camel, new Vector3(0, 0, 2000), moved, 1290)).toBeCloseTo(spanPixels(camel, ahead(3000), camera, 1290), 6);
  });
});

describe('the distant shape', () => {
  for (const id of ['albatros_dv', 'sopwith_camel', 'gotha_gv'] as const) {
    it(`${id}: one mesh, fewer triangles, nothing nobody can see`, async () => {
      const t = await template(id);
      const shape = buildDistantShape(t);
      expect(shape.triangles).toBeGreaterThan(1000);
      // The sides the detailed model draws both ways go in twice, which takes back some of what the small parts save.
      expect(shape.triangles).toBeLessThan(0.95 * drawnTriangles(t));
      const names = new Set(shape.sources.map((s) => s.name));
      for (const n of ['Pilot', 'Skin', 'Glass', 'Gauge', 'Bomb']) expect(names.has(n), n).toBe(false);
      expect(names.has('Livery_WingTop')).toBe(true);
      const far = new DistantAircraft(shape, white, material);
      let meshes = 0;
      far.mesh.traverse((o) => (meshes += (o as Mesh).isMesh ? 1 : 0));
      expect(meshes).toBe(1);
      expect(far.drawnTriangles).toBe(shape.triangles);
      // As wide as the aircraft.
      const span = getAircraft(id).geometry.span;
      expect(shape.sphere.radius).toBeGreaterThan(span * 0.45);
      expect(shape.sphere.radius).toBeLessThan(span * 0.75);
    });
  }

  for (const id of ['albatros_dv', 'sopwith_camel', 'bristol_f2b'] as const)
    it(`${id}: leaves out the close-up detail of the finer models`, async () => {
      const t = await template(id);
      const details: Object3D[] = [];
      t.traverse((o) => {
        if (/^(Cockpit|Engine|Gear|Rotary)Detail$/.test(o.name)) details.push(o);
      });
      expect(details.map((d) => d.name)).toEqual(expect.arrayContaining(['CockpitDetail', 'GearDetail']));
      const bare = await template(id);
      for (const n of details.map((d) => d.name)) bare.getObjectByName(n)!.removeFromParent();
      expect(buildDistantShape(t).triangles).toBe(buildDistantShape(bare).triangles);
    });

  it('is worked out once per template', async () => {
    const t = await template('sopwith_camel');
    expect(distantShape(t)).toBe(distantShape(t));
  });
});

describe('openings in the distant version', () => {
  // The material is single-sided, so a part the detailed model draws on both sides, or leaves open
  // onto its inside, would show the sky through the fuselage (a Dr.I's cockpit at 264 m, for one).
  const ids = readdirSync(MODELS)
    .filter((f) => f.endsWith('.glb'))
    .map((f) => f.slice(0, -4));
  it('covers every model', () => expect(ids.length).toBeGreaterThanOrEqual(33));
  for (const id of ids)
    it(`${id}: none, from any of 14 directions`, async () => {
      const t = await template(id);
      expect(openings(detailedTriangles(t), distantTriangles(buildDistantShape(t)), buildDistantShape(t))).toEqual([]);
    });
  for (const id of ['sopwith_camel', 'gotha_gv', 'fokker_eiii'] as const)
    it(`the procedural ${id}: none`, () => {
      const t = buildFallbackModel(getAircraft(id));
      const shape = buildDistantShape(t);
      expect(openings(detailedTriangles(t), distantTriangles(shape), shape)).toEqual([]);
    });
  it('finds an opening where there is one', async () => {
    const t = await template('fokker_dri');
    const shape = buildDistantShape(t);
    const detailed = detailedTriangles(t);
    // The detailed model drawn single-sided, without its coaming and cockpit, as the first distant version was.
    const open = detailed.filter((x) => !/^(Coaming|CockpitInterior)/.test(x.name)).map((x) => ({ ...x, bothSides: false }));
    expect(openings(detailed, open, shape).find((o) => o.direction === 'from above')?.cells).toBeGreaterThan(20);
  });
});

describe('damage on the distant version', () => {
  it('chars a zone in steps, and only the painted parts', async () => {
    const shape = buildDistantShape(await template('sopwith_camel'));
    const far = new DistantAircraft(
      shape,
      (s) => ({ color: new Color(1, 1, 1), map: null, chars: s.name.startsWith('Livery_') }),
      material,
    );
    const colors = far.mesh.geometry.getAttribute('color');
    const zoneOf = (t: number) => shape.zone[t];
    const left = shape.zone[[...shape.zone.keys()].find((t) => shape.sources[shape.source[t]].name === 'Livery_WingTop')!];
    const version = () => (colors as unknown as { version: number }).version;

    const v0 = version();
    far.char('leftWing', 1);
    expect(version()).toBeGreaterThan(v0);
    const charred = new Color(0x2a2018);
    let checked = 0;
    for (let t = 0; t < shape.triangles; t++) {
      const livery = shape.sources[shape.source[t]].name.startsWith('Livery_');
      const r = colors.getX(t * 3);
      if (zoneOf(t) === left && livery) {
        expect(r).toBeCloseTo(charred.r, 5);
        checked++;
      } else expect(r).toBe(1);
    }
    expect(checked).toBeGreaterThan(50);

    // Small changes inside one step send nothing.
    far.char('leftWing', 0.5);
    const v1 = version();
    far.char('leftWing', 0.5 + CHAR_STEP / 4);
    expect(version()).toBe(v1);
    expect(far.charOf('leftWing')).toBe(0.5);
  });

  it('loses a wing as the detailed model does, keeping the lower wing', async () => {
    const shape = buildDistantShape(await template('sopwith_camel'));
    const far = new DistantAircraft(shape, white, material);
    const all = far.drawnTriangles;
    let upper = 0;
    let lowerLeft = 0;
    for (let t = 0; t < shape.triangles; t++) {
      if (shape.part[t] === 1) upper++;
      else if (shape.zone[t] === 0) lowerLeft++;
    }
    expect(upper).toBeGreaterThan(100);
    expect(lowerLeft).toBeGreaterThan(100);
    const uploads = () => (far.mesh.geometry.getIndex() as unknown as { version: number }).version;
    const sent = uploads();
    far.drop('leftWing');
    expect(far.drawnTriangles).toBe(all - upper);
    expect(uploads(), 'the new index is sent to the graphics card').toBeGreaterThan(sent);
    const index = far.mesh.geometry.getIndex()!;
    for (let i = 0; i < far.drawnTriangles * 3; i += 3) expect(shape.part[index.getX(i) / 3]).not.toBe(1);
    far.drop('tail');
    expect(far.drawnTriangles).toBeLessThan(all - upper);
  });
});

describe('livery colors', () => {
  it('converts an sRGB texture to linear light, and leaves a linear one', async () => {
    const shape = buildDistantShape(await template('sopwith_camel'));
    // Mid grey: 128 in sRGB is about 0.216 in linear light.
    const grey = (space: typeof SRGBColorSpace | '') => {
      const tex = new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
      tex.colorSpace = space;
      const far = new DistantAircraft(
        shape,
        (s) => ({ color: new Color(1, 1, 1), map: s.name.startsWith('Livery_') ? tex : null, chars: false }),
        material,
      );
      const t = [...shape.source.keys()].find((i) => shape.sources[shape.source[i]].name.startsWith('Livery_'))!;
      return far.mesh.geometry.getAttribute('color').getX(t * 3);
    };
    expect(grey(SRGBColorSpace)).toBeCloseTo(new Color().setRGB(128 / 255, 0, 0, SRGBColorSpace).r, 5);
    expect(grey(SRGBColorSpace)).toBeCloseTo(0.216, 2);
    expect(grey('')).toBeCloseTo(128 / 255, 5);
  });

  it('takes each triangle its texture color, in linear light', async () => {
    const shape = buildDistantShape(await template('sopwith_camel'));
    // Left half red, right half blue.
    const tex = new DataTexture(new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), 2, 1);
    tex.colorSpace = SRGBColorSpace;
    const far = new DistantAircraft(
      shape,
      (s) => ({ color: new Color(1, 1, 1), map: s.name.startsWith('Livery_') ? tex : null, chars: false }),
      material,
    );
    const colors = far.mesh.geometry.getAttribute('color');
    let red = 0;
    let blue = 0;
    for (let t = 0; t < shape.triangles; t++) {
      if (!shape.sources[shape.source[t]].name.startsWith('Livery_')) continue;
      const u = (shape.uv[t * 6] + shape.uv[t * 6 + 2] + shape.uv[t * 6 + 4]) / 3;
      const r = colors.getX(t * 3);
      const b = colors.getZ(t * 3);
      expect(r + b).toBeCloseTo(1, 5);
      if (u < 0.2) {
        expect(r).toBe(1);
        red++;
      }
      if (u > 0.8) {
        expect(b).toBe(1);
        blue++;
      }
    }
    expect(red).toBeGreaterThan(10);
    expect(blue).toBeGreaterThan(10);
  });
});
