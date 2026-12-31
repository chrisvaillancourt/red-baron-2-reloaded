import { afterEach, expect, it, vi } from 'vitest';
import { FORESTS, RIVERS, TOWNS } from '../../data/geography';
import { createMapCanvas, drawMap, type MapView } from './mapRenderer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const VIEW: MapView = {
  date: '1917-06-01',
  units: 'metric',
  playerSide: 'allied',
  center: { x: 5000, z: 2000 },
  spanM: 60_000,
  route: [
    { x: 9000, z: -4000, altitude: 2500, action: 'patrol' },
    { x: 20_000, z: -8000, altitude: 100, action: 'land' },
  ],
  activeWaypoint: 0,
  markers: [
    { kind: 'aircraft', x: 5000, z: 2000, side: 'allied', heading: 1, isPlayer: true },
    { kind: 'ground', x: 12_000, z: 3000, side: 'central', label: 'ammo dump' },
  ],
  homeAerodromeId: 'douai',
  title: 'Test sheet',
};

function sized(w: number, h: number, canvas = document.createElement('canvas')): HTMLCanvasElement {
  canvas.style.cssText = `display:block;width:${w}px;height:${h}px`;
  document.body.append(canvas);
  return canvas;
}

/** The canvas's pixels, read through a copy so the map's own canvas isn't read from. */
function pixels(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const g = copy.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(canvas, 0, 0);
  return g.getImageData(0, 0, copy.width, copy.height).data;
}

function differingBytes(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Infinity;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

it('draws the layers in order, so each covers the ones below', () => {
  // Every layer but the paper and the frame writes something, so the lettering gives the order.
  const drawn: string[] = [];
  const proto = CanvasRenderingContext2D.prototype;
  const { fillText, strokeRect } = proto;
  vi.spyOn(proto, 'fillText').mockImplementation(function (this: CanvasRenderingContext2D, ...a) {
    drawn.push(a[0]);
    fillText.apply(this, a);
  });
  vi.spyOn(proto, 'strokeRect').mockImplementation(function (this: CanvasRenderingContext2D, ...a) {
    drawn.push('(box)');
    strokeRect.apply(this, a);
  });
  drawMap(sized(800, 600), VIEW);

  expect(drawn[0]).toMatch(/^[A-X]$/); // grid square letters
  const layers = {
    woods: FORESTS.find((f) => f.name)!.name!,
    rivers: RIVERS[0].name,
    front: [...'OUR LINES'].join('\u200a'),
    towns: TOWNS.find((t) => t.size === 'town')!.name,
    aerodromes: 'Douai (home)',
    markers: 'ammo dump',
    route: '1',
    compass: 'N',
    scale: '0',
    cartouche: 'Test sheet',
    frame: '(box)',
  };
  const found = Object.entries(layers).map(([layer, text]) => ({ layer, at: drawn.lastIndexOf(text) }));
  expect(found.filter((f) => f.at < 0)).toEqual([]);
  expect([...found].sort((a, b) => a.at - b.at).map((f) => f.layer)).toEqual(Object.keys(layers));
  expect(drawn.at(-1)).toBe('(box)');
});

it('gives the same picture on a canvas that has drawn other maps as on a new one', () => {
  // Drawn by the CPU: a GPU's first drawing and its second differ by a shade here and there.
  const { getContext } = HTMLCanvasElement.prototype;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return getContext.call(this, '2d', { willReadFrequently: true });
  });
  const used = document.createElement('canvas');
  const moved: MapView = { ...VIEW, center: { x: 5432.1, z: 1234.5 } };
  const steps: [string, MapView, number, number, number][] = [
    ['first', VIEW, 640, 480, 1],
    ['same again', VIEW, 640, 480, 1],
    ['moved', moved, 640, 480, 1],
    ['other date, units and side', { ...moved, date: '1918-06-01', units: 'imperial', playerSide: 'central' }, 640, 480, 1],
    ['bare', { date: '1916-07-01', units: 'metric' }, 640, 480, 1],
    ['resized', VIEW, 500, 610, 1],
    ['resized, again', moved, 500, 610, 1],
    ['fractional pixel ratio', VIEW, 500, 610, 1.25],
    ['fractional pixel ratio, again', moved, 500, 610, 1.25],
    ['back to the first size', VIEW, 640, 480, 1],
  ];
  for (const [step, view, w, h, dpr] of steps) {
    vi.stubGlobal('devicePixelRatio', dpr);
    drawMap(sized(w, h, used), view);
    const fresh = sized(w, h);
    drawMap(fresh, view);
    expect([fresh.width, fresh.height], step).toEqual([Math.round(w * dpr), Math.round(h * dpr)]);
    expect(differingBytes(pixels(used), pixels(fresh)), step).toBe(0);
    fresh.remove();
  }
});

it('draws a mounted map once when it appears and once for each new size', async () => {
  const proto = CanvasRenderingContext2D.prototype;
  const { fillText } = proto;
  let draws = 0;
  vi.spyOn(proto, 'fillText').mockImplementation(function (this: CanvasRenderingContext2D, ...a) {
    if (a[0] === VIEW.title) draws++;
    fillText.apply(this, a);
  });
  const settled = async () => {
    for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done));
  };
  const map = createMapCanvas(VIEW);
  map.canvas.style.cssText = 'display:block;width:100%;height:100%';
  const frame = document.createElement('div');
  frame.style.cssText = 'width:400px;height:300px';
  frame.append(map.canvas);
  document.body.append(frame);
  await settled();
  expect(draws).toBe(1);
  expect(map.canvas.width).toBe(Math.round(400 * Math.min(devicePixelRatio, 2)));

  frame.style.width = '500px';
  await settled();
  expect(draws).toBe(2);
  expect(map.canvas.width).toBe(Math.round(500 * Math.min(devicePixelRatio, 2)));

  map.dispose();
  frame.style.width = '450px';
  await settled();
  expect(draws).toBe(2);
});
