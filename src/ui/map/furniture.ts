/** What is printed on every sheet whatever it shows: paper, squared grid, compass rose, scale bar, title and frame. */
import { INK, INK_SOFT, PAPER, type Sheet } from './sheet';

let noiseCanvas: HTMLCanvasElement | null = null;
function noise(): HTMLCanvasElement {
  if (noiseCanvas) return noiseCanvas;
  const c = document.createElement('canvas');
  c.width = c.height = 160;
  const g = c.getContext('2d')!;
  const img = g.createImageData(160, 160);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rnd();
    img.data[i] = 90;
    img.data[i + 1] = 62;
    img.data[i + 2] = 25;
    img.data[i + 3] = v < 0.5 ? v * 30 : v > 0.985 ? 90 : 0;
  }
  g.putImageData(img, 0, 0);
  noiseCanvas = c;
  return c;
}

export function drawPaper({ ctx, W, H }: Sheet): void {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  const grad = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
  grad.addColorStop(0, 'rgba(255,248,230,0.25)');
  grad.addColorStop(1, 'rgba(120,80,30,0.28)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = ctx.createPattern(noise(), 'repeat')!;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;
}

export function drawGrid({ ctx, W, H, u, center, span, sx, sy }: Sheet): void {
  const step = span > 90_000 ? 20_000 : 10_000;
  ctx.strokeStyle = 'rgba(45,36,26,0.13)';
  ctx.lineWidth = u;
  ctx.fillStyle = 'rgba(45,36,26,0.4)';
  ctx.font = `${10 * u}px "Courier New", monospace`;
  const x0 = Math.floor((center.x - span) / step) * step;
  for (let x = x0; x < center.x + span; x += step) {
    const px = sx(x);
    if (px < 0 || px > W) continue;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, H);
    ctx.stroke();
  }
  const z0 = Math.floor((center.z - span) / step) * step;
  let row = 0;
  for (let z = z0; z < center.z + span; z += step, row++) {
    const py = sy(z);
    if (py < 0 || py > H) continue;
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(W, py);
    ctx.stroke();
  }
  // Square letters (trench-map style)
  const letters = 'ABCDEFGHJKLMNOPQRSTUVWX';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let x = x0; x < center.x + span; x += step)
    for (let z = z0; z < center.z + span; z += step) {
      const px = sx(x + step / 2);
      const py = sy(z + step / 2);
      if (px < 20 * u || px > W - 20 * u || py < 20 * u || py > H - 20 * u) continue;
      const i = Math.abs(Math.round(x / step) * 7 + Math.round(z / step) * 3) % letters.length;
      ctx.fillStyle = 'rgba(45,36,26,0.14)';
      ctx.font = `bold ${22 * u}px Georgia, serif`;
      ctx.fillText(letters[i], px, py);
    }
}

export function drawCompass({ ctx, W, u }: Sheet): void {
  const r = 40 * u;
  ctx.save();
  ctx.translate(W - 58 * u, 62 * u);
  ctx.strokeStyle = INK;
  ctx.fillStyle = 'rgba(255,250,235,0.7)';
  ctx.lineWidth = u;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.55, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const len = i % 2 === 0 ? r : r * 0.55;
    ctx.save();
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.lineTo(len * 0.14, 0);
    ctx.lineTo(0, len * 0.04);
    ctx.closePath();
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.lineTo(-len * 0.14, 0);
    ctx.lineTo(0, len * 0.04);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,250,235,0.95)';
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = INK;
  ctx.font = `bold ${13 * u}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('N', 0, -r - 2 * u);
  ctx.restore();
}

export function drawScale({ ctx, view, W, H, u, scale }: Sheet): void {
  const unitM = view.units === 'metric' ? 1000 : 1609.344;
  const target = 210 * u;
  const candidates = [1, 2, 5, 10, 20];
  let n = candidates[0];
  for (const c of candidates) if (c * unitM * scale <= target) n = c;
  const len = n * unitM * scale;
  const x = W - 30 * u - len;
  const y = H - 34 * u;
  ctx.save();
  ctx.fillStyle = PAPER;
  ctx.fillRect(x - 10 * u, y - 18 * u, len + 20 * u, 32 * u);
  ctx.strokeStyle = INK;
  ctx.lineWidth = u;
  ctx.strokeRect(x - 10 * u, y - 18 * u, len + 20 * u, 32 * u);
  const segs = n <= 2 ? n * 2 : n >= 10 ? 5 : n;
  for (let i = 0; i < segs; i++) {
    ctx.fillStyle = i % 2 === 0 ? INK : 'rgba(255,250,235,1)';
    ctx.fillRect(x + (len / segs) * i, y, len / segs, 5 * u);
  }
  ctx.strokeRect(x, y, len, 5 * u);
  ctx.fillStyle = INK;
  ctx.font = `${10 * u}px "Courier New", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('0', x, y - 2 * u);
  ctx.fillText(`${n} ${view.units === 'metric' ? 'km' : 'miles'}`, x + len, y - 2 * u);
  ctx.restore();
}

export function drawCartouche({ ctx, view, u }: Sheet): void {
  const text = view.title;
  if (!text) return;
  ctx.save();
  ctx.font = `bold ${14 * u}px Georgia, serif`;
  const w = Math.max(ctx.measureText(text).width, 140 * u) + 30 * u;
  const x = 22 * u;
  const y = 22 * u;
  ctx.fillStyle = 'rgba(250,243,225,0.9)';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.5 * u;
  ctx.fillRect(x, y, w, 46 * u);
  ctx.strokeRect(x, y, w, 46 * u);
  ctx.strokeRect(x + 3 * u, y + 3 * u, w - 6 * u, 40 * u);
  ctx.fillStyle = INK;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(text, x + 15 * u, y + 9 * u);
  ctx.font = `${10 * u}px "Courier New", monospace`;
  ctx.fillStyle = INK_SOFT;
  const [yy, mm, dd] = view.date.split('-');
  ctx.fillText(`Sheet 51b/57c · Corrected to ${dd}.${mm}.${yy}`, x + 15 * u, y + 28 * u);
  ctx.restore();
}

export function drawFrame({ ctx, W, H, u }: Sheet): void {
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3 * u;
  ctx.strokeRect(6 * u, 6 * u, W - 12 * u, H - 12 * u);
  ctx.lineWidth = 1 * u;
  ctx.strokeRect(11 * u, 11 * u, W - 22 * u, H - 22 * u);
}
