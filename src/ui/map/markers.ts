/** Aircraft, balloons and ground targets. */
import { ALLIED, CENTRAL, roundPen, type MapMarker, type Sheet } from './sheet';

export function drawMarkers(sheet: Sheet): void {
  roundPen(sheet.ctx);
  for (const m of sheet.view.markers ?? []) drawMarker(sheet, clearOfRoute(m, sheet));
}

/** The player's icon, nudged back along its heading when a waypoint sits on top of it. */
function clearOfRoute(m: MapMarker, { view, scale, u }: Sheet): MapMarker {
  if (m.kind !== 'aircraft' || !m.isPlayer || !view.route?.length) return m;
  const clash = view.route.some((w) => Math.hypot(w.x - m.x, w.z - m.z) * scale < 22 * u);
  if (!clash) return m;
  const d = (28 * u) / scale;
  const hdg = m.heading ?? 0;
  return { ...m, x: m.x - Math.sin(hdg) * d, z: m.z + Math.cos(hdg) * d };
}

function drawMarker({ ctx, view, u, sx, sy }: Sheet, m: MapMarker): void {
  const x = sx(m.x);
  const y = sy(m.z);
  const friendly = view.playerSide ? m.side === view.playerSide : m.side === 'allied';
  const col = m.isPlayer ? '#1d1813' : friendly ? ALLIED : CENTRAL;
  const fCol = view.playerSide ? (friendly ? '#2f4a86' : '#9a2a22') : m.side === 'allied' ? ALLIED : CENTRAL;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = m.destroyed ? 0.45 : 1;
  switch (m.kind) {
    case 'aircraft': {
      ctx.rotate(m.heading ?? 0);
      const s = (m.isPlayer ? 1.3 : 1) * u;
      ctx.fillStyle = m.isPlayer ? '#1d1813' : fCol;
      ctx.strokeStyle = 'rgba(255,250,235,0.9)';
      ctx.lineWidth = 1.5 * u;
      ctx.beginPath();
      // plan-view biplane glyph, nose up (north)
      ctx.moveTo(0, -10 * s);
      ctx.lineTo(1.6 * s, -5 * s);
      ctx.lineTo(10 * s, -4 * s);
      ctx.lineTo(10 * s, -1 * s);
      ctx.lineTo(1.6 * s, 0);
      ctx.lineTo(1.2 * s, 6 * s);
      ctx.lineTo(4.5 * s, 7 * s);
      ctx.lineTo(4.5 * s, 9 * s);
      ctx.lineTo(-4.5 * s, 9 * s);
      ctx.lineTo(-4.5 * s, 7 * s);
      ctx.lineTo(-1.2 * s, 6 * s);
      ctx.lineTo(-1.6 * s, 0);
      ctx.lineTo(-10 * s, -1 * s);
      ctx.lineTo(-10 * s, -4 * s);
      ctx.lineTo(-1.6 * s, -5 * s);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      break;
    }
    case 'balloon': {
      ctx.fillStyle = m.destroyed ? '#555' : fCol;
      ctx.strokeStyle = '#1d1813';
      ctx.lineWidth = 1.2 * u;
      ctx.beginPath();
      ctx.ellipse(0, -4 * u, 7 * u, 4.5 * u, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 7 * u);
      ctx.stroke();
      ctx.fillStyle = '#1d1813';
      ctx.fillRect(-2 * u, 7 * u, 4 * u, 2 * u);
      break;
    }
    case 'ground': {
      ctx.strokeStyle = m.destroyed ? '#555' : fCol;
      ctx.lineWidth = 2.6 * u;
      ctx.beginPath();
      ctx.moveTo(-6 * u, -6 * u);
      ctx.lineTo(6 * u, 6 * u);
      ctx.moveTo(6 * u, -6 * u);
      ctx.lineTo(-6 * u, 6 * u);
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
  if (m.label) {
    ctx.fillStyle = col;
    ctx.font = `${9 * u}px "Courier New", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(m.label, x, y + 11 * u);
  }
}
