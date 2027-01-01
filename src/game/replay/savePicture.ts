/**
 * Save what the canvas shows as a PNG at the screen's full resolution (devicePixelRatio), without
 * the interface, which is not in the canvas. The picture is drawn and read in the same task,
 * through `WorldRenderer` alone: nothing here reaches into the graphics context.
 */
import type { WorldRenderer } from '../../core/interfaces';

/** `draw(aspect)`: draw one picture at that aspect ratio. */
export async function savePicture(renderer: WorldRenderer, draw: (aspect: number) => void): Promise<void> {
  // The canvas being drawn on: after a lost graphics device it is not the flight's first one (rendererRecovery.ts).
  const canvas = renderer.renderer.domElement;
  const w = canvas.clientWidth || canvas.width;
  const hgt = canvas.clientHeight || canvas.height;
  // The renderer may draw fewer pixels than the screen has (the quality preset caps its pixel ratio).
  const k = ((window.devicePixelRatio || 1) * w) / Math.max(1, canvas.width);
  const grow = k > 1.01;
  if (grow) renderer.resize(w * k, hgt * k);
  let blob: Promise<Blob | null>;
  try {
    draw(w / Math.max(1, hgt));
    blob = new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } finally {
    if (grow) renderer.resize(w, hgt);
  }
  const png = await blob;
  if (!png) throw new Error('The picture could not be read from the canvas.');
  const url = URL.createObjectURL(png);
  const a = document.createElement('a');
  a.href = url;
  a.download = pictureName(new Date());
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function pictureName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `red-baron-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`;
}
