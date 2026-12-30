/** The front line on the day: a hatched no-man's-land band with a trench line along each edge. */
import type { Side } from '../../core/types';
import { frontLineAt } from '../../world/frontline';
import { ALLIED, CENTRAL, roundPen, type Sheet } from './sheet';

interface Point {
  x: number;
  y: number;
}

/** Diagonal hatching for no-man's-land. Not kept between redraws: a pattern dies with the GPU's memory. */
function hatch(ctx: CanvasRenderingContext2D, u: number): CanvasPattern {
  const c = document.createElement('canvas');
  const s = Math.max(4, Math.round(6 * u));
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(70,50,30,0.55)';
  g.lineWidth = 0.9 * u;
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

/**
 * A polyline's points with the unit normal at each, so any number of lines parallel to it
 * need the normals (the dear part: a square root per point) only once.
 */
function withNormals(pts: readonly Point[]): (Point & { nx: number; ny: number })[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x, y: p.y, nx: -dy / len, ny: dx / len };
  });
}

/** Resample a polyline to roughly `step` spacing. */
function resample(pts: readonly Point[], step: number): Point[] {
  const out: Point[] = [pts[0]];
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
  roundPen(ctx);
  ctx.beginPath();
  line.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.strokeStyle = 'rgba(120,90,55,0.25)';
  ctx.lineWidth = bandW;
  ctx.stroke();
  ctx.strokeStyle = hatch(ctx, u);
  ctx.stroke();
  // Trench lines, zig-zag, either side. Line runs north->south; +normal (−dy, dx) points west (allied side).
  const dense = withNormals(resample(line, 5 * u));
  for (const [sideSign, color] of [
    [1, ALLIED],
    [-1, CENTRAL],
  ] as const) {
    // Crenellated trench trace: alternate between two parallel offsets.
    const inner = (sideSign * bandW) / 2;
    const outer = sideSign * (bandW / 2 + 3 * u);
    ctx.beginPath();
    dense.forEach((p, i) => {
      const d = Math.floor(i / 2) % 2 === 0 ? inner : outer;
      if (i === 0) ctx.moveTo(p.x + p.nx * d, p.y + p.ny * d);
      else ctx.lineTo(p.x + p.nx * d, p.y + p.ny * d);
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
  ctx.textBaseline = 'middle';
  const [at] = withNormals([mid, pMid]);
  for (const [d, side] of [
    [bandW / 2 + 16 * u, 'allied'],
    [-bandW / 2 - 16 * u, 'central'],
  ] as const) {
    ctx.save();
    ctx.translate(at.x + at.nx * d, at.y + at.ny * d);
    ctx.rotate(ang);
    ctx.fillStyle = side === 'allied' ? ALLIED : CENTRAL;
    ctx.fillText(labelFor(side).split('').join(String.fromCharCode(8202)), 0, 4 * u);
    ctx.restore();
  }
}
