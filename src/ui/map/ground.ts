/** The ground itself: sea and coast, woods, rivers, towns and the aerodromes in use on the day. */
import { latLonToWorld } from '../../core/geo';
import { aerodromesActiveOn } from '../../data/aerodromes';
import { COASTLINE, FORESTS, RIVERS, TOWNS } from '../../data/geography';
import { ALLIED, CENTRAL, INK, PAPER, WATER, WATER_INK, WOOD, roundPen, type Sheet } from './sheet';

export function drawSea({ ctx, u, sx, sy }: Sheet): void {
  const pts = COASTLINE.map(([la, lo]) => latLonToWorld(la, lo));
  const first = pts[0];
  const last = pts[pts.length - 1];
  ctx.beginPath();
  ctx.moveTo(sx(first.x - 200_000), sy(first.z));
  for (const p of pts) ctx.lineTo(sx(p.x), sy(p.z));
  ctx.lineTo(sx(last.x + 200_000), sy(last.z - 200_000));
  ctx.lineTo(sx(first.x - 200_000), sy(last.z - 200_000));
  ctx.closePath();
  ctx.save();
  ctx.fillStyle = WATER;
  ctx.globalAlpha = 0.55;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.clip();
  // Coast ripple lines
  ctx.strokeStyle = 'rgba(79,111,115,0.35)';
  ctx.lineWidth = u;
  for (let k = 1; k <= 5; k++) {
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = sx(p.x) - k * 6 * u;
      const y = sy(p.z) - k * 6 * u;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  ctx.restore();
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(sx(p.x), sy(p.z)) : ctx.lineTo(sx(p.x), sy(p.z))));
  ctx.strokeStyle = WATER_INK;
  ctx.lineWidth = 1.6 * u;
  ctx.stroke();
}

export function drawForests({ ctx, u, scale, sx, sy }: Sheet): void {
  ctx.textBaseline = 'middle';
  for (const f of FORESTS) {
    ctx.beginPath();
    f.points.forEach(([la, lo], i) => {
      const p = latLonToWorld(la, lo);
      if (i === 0) ctx.moveTo(sx(p.x), sy(p.z));
      else ctx.lineTo(sx(p.x), sy(p.z));
    });
    ctx.closePath();
    ctx.fillStyle = WOOD;
    ctx.fill();
    ctx.strokeStyle = 'rgba(70,86,46,0.6)';
    ctx.lineWidth = u;
    ctx.setLineDash([2 * u, 2 * u]);
    ctx.stroke();
    ctx.setLineDash([]);
    // tree stipple
    const c = f.points.reduce((a, [la, lo]) => ({ la: a.la + la / f.points.length, lo: a.lo + lo / f.points.length }), { la: 0, lo: 0 });
    const cp = latLonToWorld(c.la, c.lo);
    ctx.fillStyle = 'rgba(60,76,40,0.55)';
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4;
      const r = (i % 3) * 5 * u + 3 * u;
      ctx.beginPath();
      ctx.arc(sx(cp.x) + Math.cos(a) * r, sy(cp.z) + Math.sin(a) * r, 1.5 * u, 0, Math.PI * 2);
      ctx.fill();
    }
    if (f.name && scale > 0.004) {
      ctx.fillStyle = 'rgba(60,76,40,0.9)';
      ctx.font = `italic ${10 * u}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.fillText(f.name, sx(cp.x), sy(cp.z) + 14 * u);
    }
  }
}

export function drawRivers({ ctx, u, scale, sx, sy }: Sheet): void {
  roundPen(ctx);
  ctx.textBaseline = 'middle';
  for (const r of RIVERS) {
    const pts = r.points.map(([la, lo]) => latLonToWorld(la, lo));
    const w = Math.max(1.4 * u, r.width * scale * 6);
    for (const [col, lw] of [
      ['rgba(79,111,115,0.7)', w + 1.5 * u],
      [WATER, w],
    ] as const) {
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(sx(p.x), sy(p.z)) : ctx.lineTo(sx(p.x), sy(p.z))));
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
    // Label along the middle segment
    const mid = Math.floor(pts.length / 2);
    const a = pts[mid - 1] ?? pts[0];
    const b = pts[mid];
    let ang = Math.atan2(sy(b.z) - sy(a.z), sx(b.x) - sx(a.x));
    if (ang > Math.PI / 2) ang -= Math.PI;
    if (ang < -Math.PI / 2) ang += Math.PI;
    ctx.save();
    ctx.translate((sx(a.x) + sx(b.x)) / 2, (sy(a.z) + sy(b.z)) / 2);
    ctx.rotate(ang);
    ctx.fillStyle = WATER_INK;
    ctx.font = `italic ${11 * u}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.fillText(r.name, 0, -6 * u);
    ctx.restore();
  }
}

export function drawTowns({ ctx, u, span, sx, sy }: Sheet): void {
  ctx.textBaseline = 'middle';
  for (const t of TOWNS) {
    if (t.size === 'village' && span > 110_000) continue;
    const p = latLonToWorld(t.lat, t.lon);
    const x = sx(p.x);
    const y = sy(p.z);
    const r = t.size === 'city' ? 5 * u : t.size === 'town' ? 3.5 * u : 2.2 * u;
    ctx.fillStyle = INK;
    if (t.size === 'city') {
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.fillStyle = PAPER;
      ctx.fillRect(x - r * 0.45, y - r * 0.45, r * 0.9, r * 0.9);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.font =
      t.size === 'city' ? `bold ${13 * u}px Georgia, "Iowan Old Style", serif` : t.size === 'town' ? `${12 * u}px Georgia, serif` : `italic ${10 * u}px Georgia, serif`;
    ctx.fillText(t.size === 'city' ? t.name.toUpperCase() : t.name, x + r + 4 * u, y);
  }
}

/** An aerodrome named after a nearby town ("Bertincourt") needn't repeat the name. */
function townNamesAerodrome(name: string, x: number, z: number): boolean {
  return TOWNS.some((t) => {
    if (!name.startsWith(t.name)) return false;
    const p = latLonToWorld(t.lat, t.lon);
    return Math.hypot(p.x - x, p.z - z) < 5000;
  });
}

export function drawAerodromes({ ctx, view, W, u, span, sx, sy }: Sheet): void {
  roundPen(ctx);
  ctx.textBaseline = 'middle';
  for (const a of aerodromesActiveOn(view.date)) {
    const home = a.id === view.homeAerodromeId;
    if (!home && span > 100_000) continue;
    const x = sx(a.x);
    const y = sy(a.z);
    const r = (home ? 9 : 6) * u;
    const col = a.side === 'allied' ? ALLIED : CENTRAL;
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = col;
    ctx.fillStyle = home ? 'rgba(255,250,235,0.9)' : 'rgba(255,250,235,0.6)';
    ctx.lineWidth = (home ? 2 : 1.2) * u;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.rotate((a.runwayHeadingDeg * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.75);
    ctx.lineTo(0, r * 0.75);
    ctx.stroke();
    ctx.restore();
    if (home || (span < 70_000 && !townNamesAerodrome(a.name, a.x, a.z))) {
      ctx.fillStyle = col;
      ctx.font = `${home ? 'bold ' : ''}${(home ? 11 : 9) * u}px "Courier New", monospace`;
      ctx.textAlign = 'center';
      const name = home ? `${a.name} (home)` : a.name;
      // Keep the name on the sheet when the field sits near the map's edge.
      const half = ctx.measureText(name).width / 2;
      const margin = 20 * u;
      const tx = Math.min(Math.max(x, margin + half), W - margin - half);
      ctx.fillText(name, tx, y + r + 9 * u);
    }
  }
}
