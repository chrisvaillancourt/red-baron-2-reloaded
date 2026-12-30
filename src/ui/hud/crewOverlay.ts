/**
 * HUD overlays for the crew stations (docs/bombers.md): the seat plate, the gunner's ring
 * sight and field-of-fire edge, the bombsight's drift wire, impact mark and release cue, and
 * the bomb count. Driven by `HudView.seat / gunnerSight / bombsight / bombs`.
 */
import { h } from '../dom';
import { live, liveAttr, liveClass, liveText } from '../live';
import type { HudBombs, HudBombsight, HudGunnerSight, HudReleaseCue, HudScreenPoint, HudSeat, HudView } from './types';

const NS = 'http://www.w3.org/2000/svg';

export function seatText(s: HudSeat): string {
  return `${s.label.toUpperCase()} ${s.index}/${s.count}${s.aiFlying ? ' · PILOT FLYING' : ''}`;
}

export function bombsText(b: HudBombs): string {
  return `BOMBS ${b.left}/${b.total}${b.next && b.left > 0 ? ` · ${b.next}` : ''}`;
}

/** Below this the run is on the wire: no steering call. */
const STEADY_M = 15;

export function cueText(b: HudBombsight, system: 'metric' | 'imperial'): string {
  switch (b.cue) {
    case 'release':
      return `RELEASE — ${b.releaseKey}`;
    case 'past':
      return 'OVERSHOT — COME ROUND AGAIN';
    case 'none':
      return 'NO TARGET ON THE TRACK';
    case 'run-in': {
      const t = `RUN-IN · ${Math.round(b.timeToRelease ?? 0)} s`;
      const off = Math.abs(b.crossM);
      if (off < STEADY_M) return `${t} · STEADY`;
      const dist = system === 'metric' ? `${Math.round(off / 10) * 10} m` : `${Math.round((off * 3.28084) / 10) * 10} ft`;
      return `${t} · STEER ${b.crossM > 0 ? 'RIGHT' : 'LEFT'} ${dist}`;
    }
  }
}

/** SVG path data for screen polylines (fractions) in a W×H pixel box; single points are dropped. */
export function polylinePath(lines: readonly { x: number; y: number }[][], W: number, H: number): string {
  let d = '';
  for (const l of lines) {
    if (l.length < 2) continue;
    l.forEach((p, i) => (d += `${i === 0 ? 'M' : 'L'}${(p.x * W).toFixed(1)} ${(p.y * H).toFixed(1)}`));
  }
  return d;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** A drawing that moves to a point of the screen, and hides when there is none in view. */
function mark(drawing: SVGElement) {
  const hide = liveClass(drawing, 'hidden');
  const move = liveAttr(drawing, 'transform');
  return {
    el: drawing,
    place(p: HudScreenPoint | null | undefined, W: number, H: number): void {
      hide(!p?.onScreen);
      if (p?.onScreen) move(`translate(${(p.x * W).toFixed(1)} ${(p.y * H).toFixed(1)})`);
    },
  };
}

export interface CrewOverlay {
  readonly elements: Element[];
  update(v: HudView, W: number, H: number, system: 'metric' | 'imperial'): void;
}

export function createCrewOverlay(): CrewOverlay {
  const seat = h('div', { class: 'hud-seat hidden' });
  const setSeat = live((text: string, aiFlying: boolean) => {
    seat.textContent = text;
    seat.classList.toggle('hidden', !text);
    seat.classList.toggle('ai', aiFlying);
  });
  const bombs = h('div', { class: 'hud-bombs hidden' });
  const setBombs = live((text: string) => {
    bombs.textContent = text;
    bombs.classList.toggle('hidden', !text);
  });
  const cue = h('div', { class: 'hud-cue hidden' });
  const setCue = live((kind: HudReleaseCue | null) => {
    cue.className = `hud-cue ${kind ? `cue-${kind}` : 'hidden'}`;
  });
  const setCueText = liveText(cue);

  const overlay = el('svg', { class: 'hud-crew', width: '100%', height: '100%' });
  const setSize = live((W: number, H: number) => {
    overlay.setAttribute('viewBox', `0 0 ${W} ${H}`);
  });
  // Gunner: field-of-fire edge, then the ring-and-bead sight.
  const arc = el('path', { class: 'arc' });
  const hideArc = liveClass(arc, 'hidden');
  const setArc = liveAttr(arc, 'd');
  const ring = mark(el('g', { class: 'ring' }));
  const outer = el('circle', { class: 'outer', r: 1 });
  const inner = el('circle', { class: 'inner', r: 1 });
  const spokes = el('path', { class: 'spokes' });
  ring.el.append(outer, inner, el('circle', { class: 'bead', r: 2.5 }), spokes);
  const setRadius = live((R: number) => {
    outer.setAttribute('r', R.toFixed(1));
    inner.setAttribute('r', (R / 2).toFixed(1));
    spokes.setAttribute('d', `M${-R} 0H${-R / 2}M${R / 2} 0H${R}M0 ${-R}V${-R / 2}M0 ${R / 2}V${R}`);
  });
  const setLimited = live((limited: boolean) => {
    arc.classList.toggle('limited', limited);
    ring.el.classList.toggle('limited', limited);
  });
  // Bombsight: drift wire through the centre, the impact mark, the target diamond.
  const wire = el('g', { class: 'wire' });
  const wireLine = el('path', { class: 'line' });
  const wireTicks = el('path', { class: 'ticks' });
  wire.append(wireLine, wireTicks);
  const hideWire = liveClass(wire, 'hidden');
  const turnWire = liveAttr(wire, 'transform');
  const setWireLine = liveAttr(wireLine, 'd');
  const setWireTicks = liveAttr(wireTicks, 'd');
  const impact = mark(el('g', { class: 'impact' }));
  impact.el.append(el('circle', { r: 9 }), el('path', { d: 'M-16 0H-5M5 0H16M0 -16V-5M0 5V16' }));
  const lightImpact = liveClass(impact.el, 'on');
  const target = mark(el('path', { class: 'target', d: 'M0 -9L9 0L0 9L-9 0Z' }));
  overlay.append(arc, ring.el, wire, impact.el, target.el);

  function gunner(s: HudGunnerSight | null | undefined, W: number, H: number): void {
    hideArc(!s);
    ring.place(s?.ring, W, H);
    if (!s) return;
    setArc(polylinePath(s.arcEdges, W, H));
    setLimited(s.limited);
    // A Lewis ring sight: the outer ring leads a crossing target at about 100 mph at 200 yd.
    setRadius(Math.min(W, H) * 0.09);
  }

  function bombsight(b: HudBombsight | null | undefined, W: number, H: number, system: 'metric' | 'imperial'): void {
    hideWire(!b);
    setCue(b ? b.cue : null);
    impact.place(b?.impact, W, H);
    target.place(b?.target, W, H);
    if (!b) return;
    let ticks = '';
    if (b.wire.length >= 2) {
      // The ground track projected into the sight, with a tick every other point (500 m).
      turnWire('');
      setWireLine(polylinePath([b.wire], W, H));
      b.wire.forEach((p, i) => {
        if (i % 2 === 0) ticks += `M${(p.x * W - 6).toFixed(1)} ${(p.y * H).toFixed(1)}h12`;
      });
    } else {
      const L = Math.hypot(W, H);
      turnWire(`translate(${(W / 2).toFixed(1)} ${(H / 2).toFixed(1)}) rotate(${((b.driftAngle * 180) / Math.PI).toFixed(2)})`);
      setWireLine(`M0 ${-L}V${L}`);
      for (let i = -8; i <= 8; i++) if (i) ticks += `M-6 ${i * H * 0.06}H6`;
    }
    setWireTicks(ticks);
    lightImpact(b.cue === 'release');
    setCueText(cueText(b, system));
  }

  return {
    elements: [overlay, seat, bombs, cue],
    update(v, W, H, system) {
      setSize(Math.round(W), Math.round(H));
      setSeat(v.seat ? seatText(v.seat) : '', !!v.seat?.aiFlying);
      setBombs(v.bombs ? bombsText(v.bombs) : '');
      gunner(v.view === 'gunner' ? v.gunnerSight : null, W, H);
      bombsight(v.view === 'bombsight' ? v.bombsight : null, W, H, system);
    },
  };
}
