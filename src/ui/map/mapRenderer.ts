/**
 * Stylised period map (canvas 2D): trench-map paper, coast, rivers, woods,
 * towns, the front line as a hatched no-man's-land band with trench lines,
 * aerodromes, a 10 km squared grid, compass rose and scale bar. Mission
 * overlays: route + waypoints, balloons, ground targets, aircraft markers.
 *
 * Used for the briefing map and the in-flight map overlay.
 */
import type { MissionDefinition } from '../../core/types';
import { getAerodrome } from '../../data/aerodromes';
import type { UnitSystem } from '../format';
import { drawFront } from './front';
import { drawCartouche, drawCompass, drawFrame, drawGrid, drawPaper, drawScale } from './furniture';
import { drawAerodromes, drawForests, drawRivers, drawSea, drawTowns } from './ground';
import { drawMarkers } from './markers';
import { drawRoute } from './route';
import type { Layer, MapMarker, MapView, Sheet, WorldPoint } from './sheet';

export type { MapMarker, MapView } from './sheet';

/** Fit a view to a mission's route, targets and home field. */
export function fitMission(m: MissionDefinition, aspect = 1.4): { center: { x: number; z: number }; spanM: number } {
  const pts: { x: number; z: number }[] = [];
  const player = m.flights.find((f) => f.role === 'player-flight') ?? m.flights[0];
  if (player) {
    pts.push({ x: player.start.x, z: player.start.z });
    for (const w of player.waypoints) pts.push(w);
  }
  for (const b of m.balloons) pts.push(b);
  for (const g of m.groundTargets) pts.push(g);
  const home = getAerodrome(m.homeAerodromeId);
  if (home) pts.push(home);
  if (!pts.length) return { center: { x: 0, z: 0 }, spanM: 60_000 };
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const w = Math.max(maxX - minX, (maxZ - minZ) * aspect);
  return { center: { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 }, spanM: Math.max(22_000, w * 1.45) };
}

export function missionMapView(m: MissionDefinition, units: UnitSystem, aspect = 1.4): MapView {
  const player = m.flights.find((f) => f.role === 'player-flight') ?? m.flights[0];
  const fit = fitMission(m, aspect);
  const markers: MapMarker[] = [
    ...m.balloons.map((b) => ({ kind: 'balloon' as const, x: b.x, z: b.z, side: b.side })),
    ...m.groundTargets.map((g) => ({ kind: 'ground' as const, x: g.x, z: g.z, side: g.side, label: g.type.replace(/-/g, ' ') })),
  ];
  if (player)
    markers.push({
      kind: 'aircraft',
      x: player.start.x,
      z: player.start.z,
      heading: player.start.heading,
      side: player.side,
      isPlayer: true,
    });
  return {
    date: m.date,
    units,
    playerSide: player?.side,
    ...fit,
    route: player?.waypoints,
    routeStart: player ? { x: player.start.x, z: player.start.z } : undefined,
    markers,
    homeAerodromeId: m.homeAerodromeId,
    title: m.title,
    style: 'briefing',
  };
}

/** Bottom to top: later layers cover earlier ones. */
const LAYERS: readonly Layer[] = [
  drawPaper,
  drawGrid,
  drawSea,
  drawForests,
  drawRivers,
  drawFront,
  drawTowns,
  drawAerodromes,
  // Markers first, route on top, so waypoint numbers are never hidden under the
  // player's aircraft icon.
  drawMarkers,
  drawRoute,
  drawCompass,
  drawScale,
  drawCartouche,
  drawFrame,
];

/** Draw the map into `canvas` (sized to its CSS box × devicePixelRatio). */
export function drawMap(canvas: HTMLCanvasElement, view: MapView): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const ch = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d')!;
  const W = cw;
  const H = ch;
  const u = Math.max(1, Math.min(W, H) / 700); // UI scale unit
  const center = view.center ?? { x: 0, z: 0 };
  const span = view.spanM ?? 60_000;
  const scale = W / span;
  const sx = (x: number) => (x - center.x) * scale + W / 2;
  const sy = (z: number) => (z - center.z) * scale + H / 2;
  const trace = (points: readonly WorldPoint[]) => {
    ctx.beginPath();
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(sx(p.x), sy(p.z)) : ctx.lineTo(sx(p.x), sy(p.z))));
  };
  const sheet: Sheet = { ctx, view, W, H, u, center, span, scale, sx, sy, trace };

  for (const draw of LAYERS) {
    ctx.save();
    draw(sheet);
    ctx.restore();
  }
}

/** A map canvas that draws itself when it appears on the page and again whenever its size changes. */
export function createMapCanvas(view: MapView): { canvas: HTMLCanvasElement; dispose(): void } {
  const canvas = document.createElement('canvas');
  // The observer reports a canvas's first size too, before the frame that shows it is painted.
  const ro = new ResizeObserver(() => {
    if (canvas.isConnected) drawMap(canvas, view);
  });
  ro.observe(canvas);
  return { canvas, dispose: () => ro.disconnect() };
}
