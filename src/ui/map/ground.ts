/** The ground itself: sea and coast, woods, rivers, towns and the aerodromes in use on the day. */
import { latLonToWorld } from '../../core/geo';
import { AERODROMES, aerodromesActiveOn } from '../../data/aerodromes';
import { COASTLINE, FORESTS, RIVERS, TOWNS } from '../../data/geography';
import { ALLIED, CENTRAL, INK, PAPER, WATER, WATER_INK, WOOD, roundPen, type Sheet } from './sheet';

// The map data in world metres, converted once from its latitudes and longitudes.
const toWorld = (points: readonly [number, number][]) => points.map(([la, lo]) => latLonToWorld(la, lo));
const COAST = toWorld(COASTLINE);
const WOODS = FORESTS.map((f) => {
  const c = f.points.reduce((a, [la, lo]) => ({ la: a.la + la / f.points.length, lo: a.lo + lo / f.points.length }), { la: 0, lo: 0 });
  return { name: f.name, outline: toWorld(f.points), middle: latLonToWorld(c.la, c.lo) };
});
const STREAMS = RIVERS.map((r) => ({ name: r.name, width: r.width, course: toWorld(r.points) }));
const PLACES = TOWNS.map((t) => ({ name: t.name, size: t.size, ...latLonToWorld(t.lat, t.lon) }));
/** Aerodromes named after a nearby town ("Bertincourt"), which needn't repeat the name. */
const NAMED_BY_TOWN = new Set(
  AERODROMES.filter((a) => PLACES.some((p) => a.name.startsWith(p.name) && Math.hypot(p.x - a.x, p.z - a.z) < 5000)).map((a) => a.id),
);

export function drawSea({ ctx, u, sx, sy, trace }: Sheet): void {
  const first = COAST[0];
  const last = COAST[COAST.length - 1];
  ctx.beginPath();
  ctx.moveTo(sx(first.x - 200_000), sy(first.z));
  for (const p of COAST) ctx.lineTo(sx(p.x), sy(p.z));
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
    COAST.forEach((p, i) => {
      const x = sx(p.x) - k * 6 * u;
      const y = sy(p.z) - k * 6 * u;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  ctx.restore();
  trace(COAST);
  ctx.strokeStyle = WATER_INK;
  ctx.lineWidth = 1.6 * u;
  ctx.stroke();
}

export function drawForests({ ctx, u, scale, sx, sy, trace }: Sheet): void {
  ctx.textBaseline = 'middle';
  for (const { name, outline, middle } of WOODS) {
    trace(outline);
    ctx.closePath();
    ctx.fillStyle = WOOD;
    ctx.fill();
    ctx.strokeStyle = 'rgba(70,86,46,0.6)';
    ctx.lineWidth = u;
    ctx.setLineDash([2 * u, 2 * u]);
    ctx.stroke();
    ctx.setLineDash([]);
    // tree stipple
    const x = sx(middle.x);
    const y = sy(middle.z);
    ctx.fillStyle = 'rgba(60,76,40,0.55)';
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4;
      const r = (i % 3) * 5 * u + 3 * u;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r, y + Math.sin(a) * r, 1.5 * u, 0, Math.PI * 2);
      ctx.fill();
    }
    if (name && scale > 0.004) {
      ctx.fillStyle = 'rgba(60,76,40,0.9)';
      ctx.font = `italic ${10 * u}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.fillText(name, x, y + 14 * u);
    }
  }
}

export function drawRivers({ ctx, u, scale, sx, sy, trace }: Sheet): void {
  roundPen(ctx);
  ctx.textBaseline = 'middle';
  for (const { name, width, course } of STREAMS) {
    const w = Math.max(1.4 * u, width * scale * 6);
    for (const [col, lw] of [
      ['rgba(79,111,115,0.7)', w + 1.5 * u],
      [WATER, w],
    ] as const) {
      trace(course);
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
    // Label along the middle segment
    const mid = Math.floor(course.length / 2);
    const a = course[mid - 1] ?? course[0];
    const b = course[mid];
    let ang = Math.atan2(sy(b.z) - sy(a.z), sx(b.x) - sx(a.x));
    if (ang > Math.PI / 2) ang -= Math.PI;
    if (ang < -Math.PI / 2) ang += Math.PI;
    ctx.save();
    ctx.translate((sx(a.x) + sx(b.x)) / 2, (sy(a.z) + sy(b.z)) / 2);
    ctx.rotate(ang);
    ctx.fillStyle = WATER_INK;
    ctx.font = `italic ${11 * u}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.fillText(name, 0, -6 * u);
    ctx.restore();
  }
}

export function drawTowns({ ctx, u, span, sx, sy }: Sheet): void {
  ctx.textBaseline = 'middle';
  for (const t of PLACES) {
    if (t.size === 'village' && span > 110_000) continue;
    const x = sx(t.x);
    const y = sy(t.z);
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
      t.size === 'city'
        ? `bold ${13 * u}px Georgia, "Iowan Old Style", serif`
        : t.size === 'town'
          ? `${12 * u}px Georgia, serif`
          : `italic ${10 * u}px Georgia, serif`;
    ctx.fillText(t.size === 'city' ? t.name.toUpperCase() : t.name, x + r + 4 * u, y);
  }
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
    if (home || (span < 70_000 && !NAMED_BY_TOWN.has(a.id))) {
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
