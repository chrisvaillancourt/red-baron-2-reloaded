/**
 * The WebGPU trial's scenery beyond the terrain (gpuTrial.ts): trees as one batch per 500 m cell and kind (the
 * arrangement of visuals plan step 1), the game's town tiles with their shared instanced shapes, an aircraft model
 * near the camera, an object at cockpit distance and a see-through batch of cloud puffs.
 */
import {
  BoxGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
} from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { float, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import { getAircraft } from '../../data/aircraft';
import { terrainHeightAt } from '../../world/terrain';
import { loadTemplate } from '../aircraft/modelLoader';
import { QUALITY } from '../quality';
import { buildTreeCell, CELL, KIND_STUMP, KINDS, type Season } from '../treeCells';
import { TownLayer } from '../towns';
import { TreeLayer } from '../trees';

export interface Scenery {
  layers: Record<string, Object3D[]>;
  update(cam: Vector3): void;
  ready(): Promise<void>;
  counts(): Record<string, number>;
}

export function buildScenery(
  scene: Scene,
  camera: PerspectiveCamera,
  date: string,
  season: Season,
  hidden: Set<string>,
  sunColor: Vector3,
): Scenery {
  const q = QUALITY.high;
  const layers: Record<string, Object3D[]> = {};
  const counts: Record<string, number> = {};
  const cam = camera.position;

  // --- trees: the game's shapes (taken from a TreeLayer, whose own batches stay unused) and its cell builder.
  const trees = new Group();
  trees.name = 'trees';
  {
    const shapes = new TreeLayer(date, q).group.children as InstancedMesh[];
    // The stand-ins SceneryBatches makes, in its order: each kind's near shape, with the shared far shape after the first,
    // each of them twice (a small and a large batch).
    const [broadleaf, far, poplar, stump] = new Set(shapes.map((m) => m.geometry));
    const near: BufferGeometry[] = [broadleaf, poplar, stump];
    const mat = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    mat.name = 'trees-nodes';
    const r = q.treeRadius;
    let batches = 0;
    let instances = 0;
    const t0 = performance.now();
    for (let ix = Math.floor((cam.x - r) / CELL); ix <= Math.floor((cam.x + r) / CELL); ix++)
      for (let iz = Math.floor((cam.z - r) / CELL); iz <= Math.floor((cam.z + r) / CELL); iz++) {
        const cx = (ix + 0.5) * CELL;
        const cz = (iz + 0.5) * CELL;
        const d = Math.hypot(cx - cam.x, cz - cam.z);
        if (d > r + CELL) continue;
        const cell = buildTreeCell(ix, iz, date, season, q.treeDensity);
        for (let k = 0; k < KINDS; k++) {
          const kd = cell.kinds[k];
          if (!kd.n) continue;
          const close = d < 1300 || k === KIND_STUMP;
          const im = new InstancedMesh(close ? near[k] : far, mat, kd.n);
          im.instanceMatrix = new InstancedBufferAttribute(kd.m, 16);
          im.instanceColor = new InstancedBufferAttribute(kd.c, 3);
          im.receiveShadow = close;
          im.computeBoundingSphere();
          trees.add(im);
          batches++;
          instances += kd.n;
        }
      }
    counts.treeBatches = batches;
    counts.trees = instances;
    counts.treeBuildMs = Math.round(performance.now() - t0);
  }
  layers.trees = [trees];
  if (!hidden.has('trees')) scene.add(trees);

  // --- towns: the game's own layer (its tiles and shared shapes; facades are a GLSL hook the new renderer ignores).
  const towns = new TownLayer(date, q);
  layers.town = [towns.group];
  if (!hidden.has('town')) scene.add(towns.group);

  // --- an aircraft model 14 m ahead of the camera, and an object at cockpit distance (0.45 m).
  const aircraft = new Group();
  aircraft.name = 'aircraft';
  layers.aircraft = [aircraft];
  const fwd = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  aircraft.position.copy(cam).addScaledVector(fwd, 14).addScaledVector(right, 3).y -= 2;
  aircraft.quaternion.copy(camera.quaternion).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 2.4));
  const loaded = loadTemplate(getAircraft('sopwith_camel')).then((t) => {
    const m = t.clone();
    m.traverse((o) => {
      if ((o as Mesh).isMesh) o.castShadow = o.receiveShadow = true;
    });
    aircraft.add(m);
  });
  if (!hidden.has('aircraft')) scene.add(aircraft);

  const near = new Mesh(new BoxGeometry(0.05, 0.05, 0.3), new MeshStandardMaterial({ color: 0x3a3028, roughness: 0.6 }));
  near.name = 'cockpit-object';
  near.position.copy(cam).addScaledVector(fwd, 0.45).addScaledVector(right, 0.12);
  near.position.y -= 0.08;
  near.quaternion.copy(camera.quaternion);
  layers.near = [near];
  if (!hidden.has('near')) scene.add(near);

  // --- see-through batch: 400 soft cloud puffs from 300 m to 20 km, facing the camera, sorted as one batch.
  const puffs = new InstancedMesh(new PlaneGeometry(1, 1), cloudPuffMaterial(sunColor), 400);
  puffs.name = 'clouds';
  {
    const m = new Matrix4();
    const p = new Vector3();
    const s = new Vector3();
    let seed = 7;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < puffs.count; i++) {
      const d = 300 * Math.pow(20_000 / 300, rnd());
      const a = (rnd() - 0.5) * 1.6;
      p.copy(cam)
        .addScaledVector(new Vector3(fwd.x, 0, fwd.z).normalize(), d * Math.cos(a))
        .addScaledVector(new Vector3(right.x, 0, right.z).normalize(), d * Math.sin(a));
      p.y = Math.max(cam.y + 60, terrainHeightAt(p.x, p.z) + 700) + rnd() * 400 - 0.04 * d * rnd();
      const size = 40 + 90 * rnd();
      s.set(size, size, size);
      const face = new Matrix4().lookAt(cam, p, new Vector3(0, 1, 0));
      m.compose(p, new Quaternion().setFromRotationMatrix(face), s);
      puffs.setMatrixAt(i, m);
    }
    puffs.computeBoundingSphere();
  }
  layers.clouds = [puffs];
  if (!hidden.has('clouds')) scene.add(puffs);

  return {
    layers,
    update: (c) => towns.update(c),
    ready: async () => {
      await loaded;
      for (let i = 0; i < 600; i++) {
        towns.update(cam);
        if (towns.pendingCount === 0 && i > 5) break;
        await new Promise((r) => setTimeout(r, 30));
      }
    },
    counts: () => ({ ...counts, townPending: towns.pendingCount }),
  };
}

/** A soft white puff lit by the sun's colour: round falloff from the quad's centre, no depth writes. */
function cloudPuffMaterial(sunColor: Vector3): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  m.name = 'cloud-puffs';
  const sun = uniform(sunColor);
  const r = uv().sub(0.5).length().mul(2);
  m.colorNode = vec3(0.78, 0.8, 0.84).mul(sun.mul(0.35).add(0.25));
  m.opacityNode = float(1)
    .sub(smoothstep(0.35, 1, r))
    .mul(0.85);
  return m;
}
