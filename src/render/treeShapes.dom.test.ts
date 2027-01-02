// In headless Chrome, on three's WebGL 2 fallback: how a leafy crown looks in the sun, drawn as the game draws it on High
// (the tree material, a multisampled target, a sun and a sky light), against the round crown of Low and Medium.
import {
  AmbientLight,
  Color,
  DataUtils,
  DirectionalLight,
  Float32BufferAttribute,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PerspectiveCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  Vector3,
  type BufferGeometry,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { broadleafGeometry, farPoplarGeometry, farTreeGeometry, leafyTreeGeometry, setTreeSun, treeMaterial } from './treeShapes';

const SIZE = 256;
/** A summer leaf tone of the woods (treeCells.ts). */
const LEAF = new Color('#4a6a30');
/** The game's sun at dawn (4 degrees up: warm and weak) and at midday (worldRenderer.ts), and a sky light. */
const DAWN = { el: 4, color: new Color(1, 0.75, 0.5), intensity: 1.6 };
const NOON = { el: 55, color: new Color(1, 1, 1), intensity: 2.6 };
const SKY = new Color(0.45, 0.55, 0.75);

let renderer: WebGPURenderer;
const target = new RenderTarget(SIZE, SIZE, { samples: 4, type: HalfFloatType });

beforeAll(async () => {
  renderer = new WebGPURenderer({
    canvas: Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }),
    forceWebGL: true,
  });
  await renderer.init();
});
afterAll(async () => {
  target.dispose();
  await renderer.dispose();
});

interface Shot {
  geometry: BufferGeometry;
  leafy: boolean;
  sun: typeof DAWN;
  /** The sun's bearing, degrees about y (0 = toward -z, away from a camera on +z). */
  sunYaw?: number;
  /** Where the camera stands and what it looks at. */
  eye: Vector3;
  at?: Vector3;
  fov?: number;
  /** Where the tree stands (its bend comes from its place); the eye and the view move with it. */
  place?: Vector3;
  /** Many trees in place of one: their instance matrices. */
  trees?: Matrix4[];
}

/** Linear RGB of every pixel (rows from the bottom), drawn over black. */
async function shoot(s: Shot): Promise<Float32Array> {
  const scene = new Scene();
  scene.background = new Color(0, 0, 0);
  const look = treeMaterial(s.leafy);
  const mats = s.trees ?? [new Matrix4()];
  const mesh = new InstancedMesh(s.geometry, look.material, mats.length);
  const place = s.place ?? new Vector3();
  const at = new Matrix4().makeTranslation(place);
  mesh.instanceMatrix = new InstancedBufferAttribute(new Float32Array(mats.flatMap((m) => at.clone().multiply(m).toArray())), 16);
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(mats.flatMap(() => [LEAF.r, LEAF.g, LEAF.b])), 3);
  mesh.frustumCulled = false;
  const el = (s.sun.el * Math.PI) / 180;
  const yaw = ((s.sunYaw ?? 0) * Math.PI) / 180;
  const toward = new Vector3(Math.sin(yaw) * Math.cos(el), Math.sin(el), -Math.cos(yaw) * Math.cos(el));
  const sun = new DirectionalLight(s.sun.color, s.sun.intensity);
  sun.position.copy(toward).multiplyScalar(100).add(place);
  sun.target.position.copy(place);
  setTreeSun(toward, s.sun.color.clone().multiplyScalar(s.sun.intensity));
  scene.add(mesh, sun, sun.target, new AmbientLight(SKY, 0.6));
  const camera = new PerspectiveCamera(s.fov ?? 14, 1, 0.2, 2000);
  camera.position.copy(s.eye).add(place);
  camera.lookAt((s.at ?? new Vector3(0, 5, 0)).clone().add(place));
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const half = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Uint16Array;
  const out = new Float32Array(SIZE * SIZE * 3);
  for (let i = 0, j = 0; i < half.length; i += 4, j += 3)
    for (let k = 0; k < 3; k++) out[j + k] = Math.max(0, DataUtils.fromHalfFloat(half[i + k]));
  look.material.dispose();
  return out;
}

const lum = (px: Float32Array, j: number) => 0.2126 * px[j] + 0.7152 * px[j + 1] + 0.0722 * px[j + 2];

/** The tree's pixels (anything over the black), their mean brightness and green share, and the mean of a band of rows. */
function measure(px: Float32Array, rows?: [number, number]) {
  let n = 0,
    l = 0,
    g = 0,
    sum = 0;
  for (let j = 0; j < px.length; j += 3) {
    const y = Math.floor(j / 3 / SIZE) / SIZE;
    if (rows && (y < rows[0] || y >= rows[1])) continue;
    const s = px[j] + px[j + 1] + px[j + 2];
    if (s < 1e-4) continue;
    n++;
    l += lum(px, j);
    g += px[j + 1] / s;
    sum += s;
  }
  return { n, mean: l / Math.max(1, n), green: g / Math.max(1, n), sum };
}

const far = (d: number, down = 20) => {
  const a = (down * Math.PI) / 180;
  return new Vector3(0, 5 + d * Math.sin(a), d * Math.cos(a));
};

describe('a leafy crown in the sun', () => {
  it.each([60, 300])('at midday from %i m is as bright and as green as the round crown it replaces', async (d) => {
    const view = { sun: NOON, sunYaw: 120, eye: far(d), fov: d > 100 ? 3 : 14 };
    const old = measure(await shoot({ ...view, geometry: broadleafGeometry(true), leafy: false }));
    const now = measure(await shoot({ ...view, geometry: leafyTreeGeometry('broadleaf'), leafy: true }));
    // The crown may let some sky through, but no more than a fifth of what the round crown covers.
    expect(now.n, `pixels ${now.n} against ${old.n}`).toBeGreaterThan(old.n * 0.8);
    // In a wood the sky between one crown's clumps is another crown: its brightness is its pixels' mean.
    const bright = now.mean / old.mean;
    const said = `mean light ${now.mean.toFixed(4)} against ${old.mean.toFixed(4)}`;
    expect(bright, said).toBeGreaterThan(0.93);
    expect(bright, said).toBeLessThan(1.07);
    expect(now.green / old.green, `green share ${now.green.toFixed(3)} against ${old.green.toFixed(3)}`).toBeGreaterThan(0.95);
    expect(now.green / old.green).toBeLessThan(1.06);
  });

  it('no leaf card fills the view of a camera inside a crown', async () => {
    // A camera in the replay or photo mode, or a chase view low among trees: cards a meter or two away were dark shapes
    // across the whole picture. Looking out from 2.5 m off the axis, half way up the crown, there is mostly sky.
    const shares: number[] = [];
    for (const yaw of [0, 90, 180, 270]) {
      const out = new Vector3(Math.sin((yaw * Math.PI) / 180), 0, Math.cos((yaw * Math.PI) / 180));
      const eye = out.clone().multiplyScalar(2.5).setY(6);
      const px = await shoot({ geometry: leafyTreeGeometry('broadleaf'), leafy: true, sun: NOON, eye, at: eye.clone().add(out), fov: 70 });
      let covered = 0;
      for (let j = 0; j < px.length; j += 3) if (px[j] + px[j + 1] + px[j + 2] > 0.02) covered++;
      shares.push(covered / (SIZE * SIZE));
    }
    expect(Math.max(...shares), shares.map((v) => v.toFixed(2)).join(' ')).toBeLessThan(0.15);
  });

  it.each([
    ['broadleaf', farTreeGeometry],
    ['poplar', farPoplarGeometry],
  ] as const)('a wood of %s at the switch to its far shape, 1.3 km off, keeps its light and its cover', async (kind, farShape) => {
    // As the game sees it there: 1.7 m a pixel (70 degrees across 1,080 rows is 1.3 mm a metre). A wood of 144 trees,
    // each bent its own way, 9 m apart, so that its pixels are many and the jump a player sees is the wood's. Three
    // such woods, since one alone differs by up to 5% from the next. CI draws in software, where the near poplars
    // cover about 6% more than on a graphics card.
    const trees: Matrix4[] = [];
    for (let i = 0; i < 12; i++)
      for (let j = 0; j < 12; j++)
        trees.push(new Matrix4().makeTranslation(-50 + i * 9 + ((j * 3.7) % 4), 0, -50 + j * 9 + ((i * 2.3) % 4)));
    const view = {
      sun: NOON,
      sunYaw: 120,
      eye: far(1300, 5),
      fov: (2 * Math.atan((1.3e-3 * SIZE) / 2) * 180) / Math.PI,
      leafy: true,
      trees,
    };
    const near = { sum: 0, n: 0 };
    const farOne = { sum: 0, n: 0 };
    for (let k = 0; k < 3; k++) {
      const place = new Vector3(k * 37, 0, k * 13);
      for (const [total, geometry] of [[near, leafyTreeGeometry(kind)] as const, [farOne, farShape(true)] as const]) {
        const m = measure(await shoot({ ...view, place, geometry }));
        total.sum += m.sum;
        total.n += m.n;
      }
    }
    const said = `far against near: light ${(farOne.sum / near.sum).toFixed(3)}, pixels ${farOne.n} against ${near.n}`;
    expect(farOne.sum / near.sum, said).toBeGreaterThan(0.9);
    expect(farOne.sum / near.sum, said).toBeLessThan(1.1);
    expect(farOne.n / near.n, said).toBeGreaterThan(0.9);
    expect(farOne.n / near.n, said).toBeLessThan(1.1);
  });

  it('seen against a low sun, no leaf turns near-white: they stay a saturated green', async () => {
    const px = await shoot({
      geometry: leafyTreeGeometry('broadleaf'),
      leafy: true,
      sun: DAWN,
      sunYaw: 0,
      eye: new Vector3(0, 4, 30),
      fov: 30,
    });
    const m = measure(px);
    let pale = 0,
      brightest = 0;
    for (let j = 0; j < px.length; j += 3) {
      const hi = Math.max(px[j], px[j + 1], px[j + 2]);
      const lo = Math.min(px[j], px[j + 1], px[j + 2]);
      brightest = Math.max(brightest, lum(px, j));
      if (hi > 0.12 && lo > 0.5 * hi) pale++;
    }
    expect(m.n).toBeGreaterThan(2000);
    expect(pale / m.n, `pale share (brightest ${brightest.toFixed(2)})`).toBeLessThan(0.003);
  });

  it('with the sun behind the eye, the top of a crown catches the light and its underside is darker', async () => {
    const px = await shoot({
      geometry: leafyTreeGeometry('broadleaf'),
      leafy: true,
      sun: DAWN,
      sunYaw: 180,
      eye: new Vector3(0, 4, 30),
      fov: 30,
    });
    const top = measure(px, [0.58, 0.72]);
    const low = measure(px, [0.36, 0.5]);
    expect(top.mean, `top ${top.mean.toFixed(3)} against low ${low.mean.toFixed(3)}`).toBeGreaterThan(low.mean * 1.3);
    // Warm: the low sun's light shows in the red of the top.
    expect(top.green).toBeLessThan(0.62);
  });
});

/** Each row's tree pixels: where the outline starts and ends, and how many of the pixels between are tree. */
function rows(px: Float32Array) {
  const out: { y: number; l: number; r: number; filled: number }[] = [];
  for (let y = 0; y < SIZE; y++) {
    let l = -1,
      r = -1,
      n = 0;
    for (let x = 0; x < SIZE; x++) {
      const j = (y * SIZE + x) * 3;
      if (px[j] + px[j + 1] + px[j + 2] < 1e-4) continue;
      if (l < 0) l = x;
      r = x;
      n++;
    }
    if (l >= 0) out.push({ y, l, r, filled: n / (r - l + 1) });
  }
  return out;
}

describe('a leafy crown against a low sun', () => {
  it('is mostly dark, with a thin warm glow at its edge', async () => {
    // Over eight trees, each bent its own way by where it stands: one tree's edge may lie a little lower or higher.
    let inner = 0,
      nIn = 0,
      outer = 0,
      nOut = 0,
      red = 0,
      green = 0;
    for (let k = 0; k < 8; k++) {
      const px = await shoot({
        geometry: leafyTreeGeometry('broadleaf'),
        leafy: true,
        sun: DAWN,
        sunYaw: 0,
        eye: new Vector3(0, 4, 30),
        fov: 30,
        place: new Vector3(k * 37, 0, k * 13),
      });
      for (const row of rows(px)) {
        const w = row.r - row.l + 1;
        if (w < 20) continue;
        for (let x = row.l; x <= row.r; x++) {
          const at = (x - row.l) / w;
          const j = (row.y * SIZE + x) * 3;
          if (px[j] + px[j + 1] + px[j + 2] < 1e-4) continue;
          if (at > 0.3 && at < 0.7) {
            inner += lum(px, j);
            nIn++;
          } else if (at < 0.1 || at > 0.9) {
            outer += lum(px, j);
            nOut++;
            red += px[j];
            green += px[j + 1];
          }
        }
      }
    }
    const said = `middle ${(inner / nIn).toFixed(4)}, edge ${(outer / nOut).toFixed(4)}`;
    expect(nIn).toBeGreaterThan(8000);
    // The middle of the crown is dark: 0.036 with the glow even over the crown, 0.015 with none.
    expect(inner / nIn, said).toBeLessThan(0.025);
    // Eight trees: 1.06 times the middle (one tree alone 1.0 to 1.17, by its bend).
    expect(outer / nOut, said).toBeGreaterThan((inner / nIn) * 1.04);
    // Warm: the glow at the edge has a good share of red.
    expect(red / green, said).toBeGreaterThan(0.5);
  });
});

describe('a Lombardy poplar', () => {
  it.each([40, 300])('from %i m is one tall, narrow, closed flame, not a stack of balls', async (d) => {
    const px = await shoot({
      geometry: leafyTreeGeometry('poplar'),
      leafy: true,
      sun: NOON,
      sunYaw: 120,
      eye: new Vector3(0, 8, d),
      at: new Vector3(0, 8, 0),
      fov: (2 * Math.atan(9 / d) * 180) / Math.PI,
    });
    // The crown's rows: from where the trunk gives way to leaves up to the tip.
    const all = rows(px);
    const widest = Math.max(...all.map((r) => r.r - r.l + 1));
    const crown = all.filter((r) => r.r - r.l + 1 > widest * 0.15);
    const filled = crown.reduce((a, r) => a + r.filled, 0) / crown.length;
    // Its light from the foot of the crown to the tip, smoothed over a twentieth of it: a stack of balls, each lit
    // on top and dark below, goes up and down several times; one flame changes about once.
    const light = crown.map((r) => {
      let l = 0;
      for (let x = r.l; x <= r.r; x++) l += lum(px, (r.y * SIZE + x) * 3);
      return l / (r.r - r.l + 1);
    });
    const k = Math.round(crown.length / 40);
    const smooth = light.map((_, i) => {
      const part = light.slice(Math.max(0, i - k), i + k + 1);
      return part.reduce((a, v) => a + v, 0) / part.length;
    });
    let swing = 0;
    for (let i = 1; i < smooth.length; i++) swing += Math.abs(smooth[i] - smooth[i - 1]);
    const bands = swing / (Math.max(...smooth) - Math.min(...smooth));
    const said = `light bands ${bands.toFixed(2)}, filled ${filled.toFixed(3)}, ${crown.length} rows high, ${widest} wide`;
    // Narrow: over four times as tall as it is wide (a stack of round masses was three and a half).
    expect(crown.length / widest, said).toBeGreaterThan(3.9);
    expect(bands, said).toBeLessThan(1.5);
    // Closed: sky shows through no more than a tenth of its outline.
    expect(filled, said).toBeGreaterThan(0.9);
  });
});

describe('a leaf card', () => {
  /** One card of leaves 2 m square, the size of a broadleaf's, facing +z, as `leafyTreeGeometry` makes them (uv in a leaf square, crown 1). */
  const card = () => {
    const g = new PlaneGeometry(2, 2).toNonIndexed().translate(0, 5, 0);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + 3, uv.getY(i) + 2);
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new Float32BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    g.setAttribute('crown', new Float32BufferAttribute(new Float32Array(n).fill(1), 1));
    return g;
  };
  const seen = async (deg: number) => {
    const a = (deg * Math.PI) / 180;
    const px = await shoot({ geometry: card(), leafy: true, sun: NOON, eye: new Vector3(Math.sin(a) * 10, 5, Math.cos(a) * 10), fov: 20 });
    return measure(px).n;
  };

  it('fades out as it turns edge-on to the eye, so no flat plate is seen from its side', async () => {
    const face = await seen(0);
    expect(face).toBeGreaterThan(3000);
    // A plate would keep cos(angle) of its face-on area.
    expect(await seen(40), 'at 40 degrees').toBeGreaterThan(face * Math.cos((40 * Math.PI) / 180) * 0.6);
    expect(await seen(82), 'at 82 degrees').toBeLessThan(face * Math.cos((82 * Math.PI) / 180) * 0.3);
  });

  it('is full of small leaves with sky between them, not one solid plate', async () => {
    const px = await shoot({ geometry: card(), leafy: true, sun: NOON, eye: new Vector3(0, 5, 4.5), fov: 30 });
    // Inside the middle half of the card, where the old mask was solid, a good share is holes between leaves.
    let holes = 0,
      all = 0;
    for (let y = SIZE * 0.35; y < SIZE * 0.65; y++)
      for (let x = SIZE * 0.35; x < SIZE * 0.65; x++) {
        const j = (Math.floor(y) * SIZE + Math.floor(x)) * 3;
        all++;
        if (px[j] + px[j + 1] + px[j + 2] < 1e-4) holes++;
      }
    expect(holes / all, `holes ${(holes / all).toFixed(3)}`).toBeGreaterThan(0.12);
    expect(holes / all).toBeLessThan(0.5);
  });
});

describe('the round crowns of Low, Medium and phones', () => {
  /** The shaders that draw a batch of trees of this material, into a multisampled target or straight to the canvas. */
  const shaders = async (leafy: boolean, samples: boolean) => {
    const look = treeMaterial(leafy);
    const geometry = leafy ? leafyTreeGeometry('broadleaf') : broadleafGeometry(true);
    const mesh = new InstancedMesh(geometry, look.material, 1);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array([LEAF.r, LEAF.g, LEAF.b]), 3);
    const camera = new PerspectiveCamera(30, 1, 0.2, 2000);
    camera.position.set(0, 5, 30);
    renderer.setRenderTarget(samples ? target : null);
    const s = await renderer.debug.getShaderAsync(new Scene().add(mesh, new DirectionalLight()), camera, mesh);
    renderer.setRenderTarget(null);
    look.material.dispose();
    return `${s.vertexShader}\n${s.fragmentShader}`;
  };

  // A phone pays for all the code of a shader, run or not, and for a discard (D-145): the round crowns' shaders
  // must carry nothing of the leafy ones.
  it.each([true, false])('carry none of the leafy crowns in their shaders (multisampled: %s)', async (samples) => {
    const leafy = await shaders(true, samples);
    const round = await shaders(false, samples);
    // The leaf mask's derivatives and noise, each tree's own bend (its seed from its place), and without samples the cutout.
    const parts = ['fwidth', 'fxN2', '73856093', ...(samples ? [] : ['discard'])];
    for (const part of parts) {
      expect(leafy, part).toContain(part);
      expect(round, part).not.toContain(part);
    }
  });
});
