/** The front line on the day: a hatched no-man's-land band with a trench line along each edge. */
import type { Side } from '../../core/types';
import { frontLineAt } from '../../world/frontline';
import { ALLIED, CENTRAL, type Sheet } from './sheet';

function hatch(ctx: CanvasRenderingContext2D, color: string, spacing: number, width: number): CanvasPattern {
  const c = document.createElement('canvas');
  const s = Math.max(4, Math.round(spacing));
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(-1, s + 1);
  g.lineTo(s + 1, -1);
  g.moveTo(-1, 1);
  g.lineTo(1, -1);
  g.moveTo(s - 1, s + 1);
  g.lineTo(s + 1, s - 1);
  g.stroke();
  return ctx.createPattern(c, 'repeat')!;
}

function offsetPolyline(pts: { x: number; y: number }[], d: number): { x: number; y: number }[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x + (-dy / len) * d, y: p.y + (dx / len) * d };
  });
}

/** Resample a polyline to roughly `step` spacing. */
function resample(pts: { x: number; y: number }[], step: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.round(len / step));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

export function drawFront({ ctx, view, u, scale, sx, sy }: Sheet): void {
  const line = frontLineAt(view.date).points.map((p) => ({ x: sx(p.x), y: sy(p.z) }));
  if (line.length < 2) return;
  const bandW = Math.max(10 * u, 1600 * scale);
  // No man's land band
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  line.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.strokeStyle = 'rgba(120,90,55,0.25)';
  ctx.lineWidth = bandW;
  ctx.stroke();
  ctx.strokeStyle = hatch(ctx, 'rgba(70,50,30,0.55)', 6 * u, 0.9 * u);
  ctx.stroke();
  // Trench lines, zig-zag, either side. Line runs north->south; +normal (−dy, dx) points west (allied side).
  const dense = resample(line, 5 * u);
  for (const [sideSign, color] of [
    [1, ALLIED],
    [-1, CENTRAL],
  ] as const) {
    // Crenellated trench trace: alternate between two parallel offsets.
    const inner = offsetPolyline(dense, (sideSign * bandW) / 2);
    const outer = offsetPolyline(dense, sideSign * (bandW / 2 + 3 * u));
    ctx.beginPath();
    inner.forEach((p, i) => {
      const q = Math.floor(i / 2) % 2 === 0 ? p : outer[i];
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8 * u;
    ctx.stroke();
  }
  // Side labels
  const mid = line[Math.floor(line.length / 2)];
  const pMid = line[Math.floor(line.length / 2) + 1] ?? mid;
  let ang = Math.atan2(pMid.y - mid.y, pMid.x - mid.x);
  const flip = ang > Math.PI / 2 || ang < -Math.PI / 2;
  if (flip) ang += Math.PI;
  const labelFor = (side: Side) => {
    if (!view.playerSide) return side === 'allied' ? 'ALLIED LINES' : 'GERMAN LINES';
    return side === view.playerSide ? 'OUR LINES' : 'ENEMY LINES';
  };
  ctx.font = `bold ${11 * u}px Georgia, serif`;
  ctx.textAlign = 'center';
  const west = offsetPolyline([mid, pMid], bandW / 2 + 16 * u)[0];
  const east = offsetPolyline([mid, pMid], -bandW / 2 - 16 * u)[0];
  for (const [p, side] of [
    [west, 'allied'],
    [east, 'central'],
  ] as const) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(ang);
    ctx.fillStyle = side === 'allied' ? ALLIED : CENTRAL;
    ctx.fillText(labelFor(side).split('').join(String.fromCharCode(8202)), 0, 4 * u);
    ctx.restore();
  }
  ctx.restore();
}
