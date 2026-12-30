/** The flight's route: legs, numbered waypoints and their tags. */
import type { Waypoint } from '../../core/types';
import { placeLabel, type Rect } from './labels';
import type { Sheet } from './sheet';

export function drawRoute({ ctx, view, W, H, u, sx, sy }: Sheet): void {
  const route = view.route;
  if (!route) return;
  const pts = [...(view.routeStart ? [view.routeStart] : []), ...route];
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = view.style === 'overlay' ? 'rgba(20,16,12,0.8)' : '#1d1813';
  ctx.lineWidth = 2.2 * u;
  ctx.setLineDash([9 * u, 6 * u]);
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(sx(p.x), sy(p.z)) : ctx.lineTo(sx(p.x), sy(p.z))));
  ctx.stroke();
  ctx.setLineDash([]);
  // arrowheads on each leg
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const mx = (sx(a.x) + sx(b.x)) / 2;
    const my = (sy(a.z) + sy(b.z)) / 2;
    const ang = Math.atan2(sy(b.z) - sy(a.z), sx(b.x) - sx(a.x));
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(ang);
    ctx.fillStyle = '#1d1813';
    ctx.beginPath();
    ctx.moveTo(7 * u, 0);
    ctx.lineTo(-5 * u, -5 * u);
    ctx.lineTo(-5 * u, 5 * u);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  // Waypoints that land on (almost) the same spot — "Cross the lines" and "Recross the
  // lines" often do — share one circle ("1·3") and one tag, instead of stacking.
  const groups = groupWaypoints(route.map((w) => ({ x: sx(w.x), y: sy(w.z) })), 16 * u);
  const radius = (g: number[]) => (g.includes(view.activeWaypoint ?? -1) ? 11 : 9) * u * (g.length > 1 ? 1.35 : 1);
  groups.forEach((g) => {
    const w = route[g[0]];
    const x = sx(w.x);
    const y = sy(w.z);
    const active = g.includes(view.activeWaypoint ?? -1);
    const r = radius(g);
    ctx.fillStyle = active ? '#a8262c' : 'rgba(255,250,235,0.95)';
    ctx.strokeStyle = '#1d1813';
    ctx.lineWidth = 2 * u;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = active ? '#fff' : '#1d1813';
    ctx.font = `bold ${(g.length > 1 ? 9.5 : 11) * u}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(g.map((i) => i + 1).join('·'), x, y + 0.5 * u);
  });
  // Tags after every circle, so no circle covers a tag, placed clear of the
  // circles and of each other (waypoints often bunch up at the lines).
  const taken: Rect[] = groups.map((g) => {
    const w = route[g[0]];
    const r = radius(g);
    return { x: sx(w.x) - r, y: sy(w.z) - r, w: 2 * r, h: 2 * r };
  });
  const bounds: Rect = { x: 16 * u, y: 16 * u, w: W - 32 * u, h: H - 32 * u };
  groups.forEach((g, gi) => {
    const texts = [
      ...new Set(
        g
          .map((i) => {
            const w = route[i];
            const label = w.label ?? actionLabel(w.action);
            if (!label) return '';
            // The landing waypoint sits on the (already labelled) home field: just say "Land".
            if (w.action === 'land') return 'Land';
            const alt = view.units === 'metric' ? `${Math.round(w.altitude / 100) * 100} m` : `${Math.round((w.altitude * 3.28084) / 500) * 500} ft`;
            return `${label} · ${alt}`;
          })
          .filter(Boolean),
      ),
    ];
    if (!texts.length) return;
    const text = texts.join(' / ');
    const w = route[g[0]];
    const x = sx(w.x);
    const y = sy(w.z);
    ctx.font = `${10 * u}px "Courier New", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width + 6 * u;
    const own = taken[gi];
    const box = placeLabel(x, y, radius(g), tw, 14 * u, 3 * u, taken.filter((t) => t !== own), bounds);
    taken.push(box);
    ctx.fillStyle = 'rgba(255,250,235,0.85)';
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.fillStyle = '#1d1813';
    ctx.fillText(text, box.x + 3 * u, box.y + box.h / 2);
  });
  ctx.restore();
}

/** Cluster screen points closer than `minDist` to a group's first point; groups keep route order. */
export function groupWaypoints(pts: readonly { x: number; y: number }[], minDist: number): number[][] {
  const groups: number[][] = [];
  pts.forEach((p, i) => {
    const g = groups.find((gr) => Math.hypot(pts[gr[0]].x - p.x, pts[gr[0]].y - p.y) < minDist);
    if (g) g.push(i);
    else groups.push([i]);
  });
  return groups;
}

function actionLabel(a: Waypoint['action']): string {
  switch (a) {
    case 'patrol':
      return 'Patrol';
    case 'attack-ground':
      return 'Attack';
    case 'attack-balloon':
      return 'Balloons';
    case 'rendezvous':
      return 'Rendezvous';
    case 'land':
      return 'Land';
    default:
      return '';
  }
}
