import { afterEach, expect, it, vi } from 'vitest';
import type { WorldRenderer } from '../../core/interfaces';
import { savePicture } from './savePicture';

afterEach(() => vi.restoreAllMocks());

it('saves what the renderer draws on, which is not the first canvas after a lost graphics device', async () => {
  const drawnOn = document.createElement('canvas');
  drawnOn.style.cssText = 'width:40px;height:30px';
  document.body.append(drawnOn);
  const renderer = {
    renderer: { domElement: drawnOn },
    resize: (w: number, h: number) => Object.assign(drawnOn, { width: Math.round(w), height: Math.round(h) }),
  } as unknown as WorldRenderer;
  renderer.resize(40, 30);
  let saved: Blob | null = null;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
    saved = b as Blob;
    return 'blob:test';
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await savePicture(renderer, (aspect) => {
    expect(aspect).toBeCloseTo(4 / 3);
    const g = drawnOn.getContext('2d')!;
    g.fillStyle = '#ff0000';
    g.fillRect(0, 0, drawnOn.width, drawnOn.height);
  });
  const picture = await createImageBitmap(saved!);
  expect(picture.width).toBe(Math.round(40 * Math.max(1, devicePixelRatio)));
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.drawImage(picture, 0, 0);
  expect([...probe.getImageData(5, 5, 1, 1).data]).toEqual([255, 0, 0, 255]);
  drawnOn.remove();
});
