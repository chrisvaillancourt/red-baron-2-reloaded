/** The marks over the view: target box, lead point, waypoint, gun reticle, mouse aim and the threat ring. */
import type { GameSettings } from '../../core/types';
import { h, setChildren, type Child } from '../dom';
import { formatDistance, speedValue } from '../format';
import { live, liveBar, liveClass, liveList, liveStyle } from '../live';
import { declutter, visibleThreats } from './declutter';
import type { HudFrame, Instrument } from './instrument';
import type { HudScreenPoint, HudThreat } from './types';

/** A mark somewhere on the screen; `move` takes its CSS transform, or null to hide it. */
function marker(...mark: Child[]) {
  const el = h('div', { class: 'hud-marker hidden' }, ...mark);
  const hide = liveClass(el, 'hidden');
  const setTransform = liveStyle(el, 'transform');
  const move = (transform: string | null) => {
    hide(transform === null);
    if (transform !== null) setTransform(transform);
  };
  return { el, move };
}
type Marker = ReturnType<typeof marker>;

/** Put a marker on a point in view, or else its `edge` arrow at the edge of the screen; neither without a point. */
function place({ W, H }: HudFrame, p: HudScreenPoint | null | undefined, m: Marker, edge?: Marker): void {
  m.move(p?.onScreen ? `translate(${(p.x * W).toFixed(1)}px, ${(p.y * H).toFixed(1)}px)` : null);
  if (!edge) return;
  const a = p && !p.onScreen ? p.edgeAngle : undefined;
  if (a === undefined) return edge.move(null);
  const x = W / 2 + Math.sin(a) * W * 0.44;
  const y = H / 2 - Math.cos(a) * H * 0.42;
  edge.move(`translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${a.toFixed(3)}rad)`);
}

export function createMarkers(settings: GameSettings): Instrument {
  const boxInfo = h('div', { class: 'info' });
  const boxHpFill = h('div');
  const boxHp = h('div', { class: 'hp' }, boxHpFill);
  const box = h('div', { class: 'hud-box' }, boxInfo, boxHp);
  const targetArrow = h('div', { class: 'hud-edge' });
  const targetMarker = marker(box);
  const targetEdge = marker(targetArrow);
  const setFriendly = live((friendly: boolean) => {
    box.classList.toggle('friendly', friendly);
    targetArrow.classList.toggle('friendly', friendly);
  });
  const setInfoLeft = liveClass(box, 'info-left');
  const setPadlocked = liveClass(box, 'padlocked');
  const boxRange = h('div');
  const setTargetName = live((name: string, type: string, ace: boolean) => {
    setChildren(boxInfo, h('div', { class: `nm ${ace ? 'ace' : ''}` }, name), name !== type ? h('div', null, type) : null, boxRange);
  });
  const setTargetRange = live((range: string, closure: number, closing: boolean) => {
    boxRange.textContent = `${range}  ${closing ? '▼' : '▲'}${Math.abs(closure)}`;
  });
  const hideHp = liveClass(boxHp, 'hidden');
  const setHp = liveBar(boxHpFill, 'width');
  const leadMarker = marker(h('div', { class: 'hud-lead' }));

  const wpLabel = h('div', { class: 'hud-wp-label' });
  const wpMarker = marker(h('div', { class: 'hud-wp' }), wpLabel);
  const wpEdge = marker(h('div', { class: 'hud-edge wp' }));
  const setWaypoint = live((index: number, total: number, label: string, distance: string) => {
    wpLabel.textContent = `${index + 1}/${total} ${label} · ${distance}`;
  });
  const hideWpLabel = liveClass(wpLabel, 'hidden');
  const setWpOpacity = live((opacity: number) => {
    wpMarker.el.style.opacity = String(opacity);
    wpEdge.el.style.opacity = opacity > 0 ? String(opacity) : '0.35';
  });

  const reticle = marker(h('div', { class: 'hud-reticle' }));
  const aimRing = h('div', { class: 'hud-aim' });
  const aimMarker = marker(aimRing);
  const setAligned = liveClass(aimRing, 'aligned');
  const noseMarker = marker(h('div', { class: 'hud-nose' }));

  const threats = h('div', { class: 'hud-threats' });
  let threatRing = 0; // radius, px
  const setThreats = liveList<HudThreat>(threats, () => {
    const el = h('div', { class: 'hud-threat' });
    const setDanger = liveClass(el, 'danger');
    const turn = liveStyle(el, 'transform');
    return {
      el,
      update(t) {
        setDanger(t.danger);
        turn(`rotate(${t.angle.toFixed(3)}rad) translateY(${(-threatRing).toFixed(0)}px)`);
      },
    };
  });

  return {
    elements: [reticle.el, aimMarker.el, noseMarker.el, leadMarker.el, wpMarker.el, wpEdge.el, targetMarker.el, targetEdge.el, threats],
    update(v, f) {
      const { units } = f;
      const labels = settings.realism.targetLabels;
      const t = v.target;
      const combat = (!!t && !t.friendly && t.kind === 'aircraft') || v.threats.some((x) => x.danger);
      const dc = declutter({
        w: f.W,
        h: f.H,
        target: t && labels ? t.screen : null,
        waypoint: v.waypoint?.screen ?? null,
        aim: v.mouseAim?.aim ?? null,
        nose: v.mouseAim?.nose ?? null,
        reticle: v.gunReticle && v.view !== 'cockpit' ? v.gunReticle : null,
        combat,
      });

      // Target box
      if (t && labels) {
        setFriendly(t.friendly);
        setInfoLeft(dc.targetInfoLeft);
        setPadlocked(v.padlock.active && !v.padlock.lost);
        setTargetName(t.name, t.type, !!t.isAce);
        setTargetRange(formatDistance(t.range, units.system), Math.round(speedValue(t.closure, units.speed)), t.closure >= 0);
        setHp(Math.round((1 - (t.damage ?? 0)) * 100));
        hideHp(t.damage === undefined);
        place(f, t.screen, targetMarker, targetEdge);
        place(f, settings.realism.flightModel === 'relaxed' ? t.lead : null, leadMarker);
      } else {
        place(f, null, targetMarker, targetEdge);
        place(f, null, leadMarker);
      }

      // Waypoint
      const wp = v.waypoint;
      if (wp) {
        setWaypoint(wp.index, wp.total, wp.label, formatDistance(wp.distance, units.system));
        hideWpLabel(!dc.waypointLabel);
        setWpOpacity(dc.waypointOpacity);
      }
      place(f, wp && dc.waypointOpacity > 0 ? wp.screen : null, wpMarker, wpEdge);

      place(f, dc.showReticle ? v.gunReticle : null, reticle);
      place(f, v.mouseAim?.aim, aimMarker);
      setAligned(dc.aimAligned);
      place(f, dc.showNose ? v.mouseAim?.nose : null, noseMarker);

      threatRing = Math.min(f.W, f.H) * 0.2;
      setThreats(labels ? visibleThreats(v.threats) : v.threats.filter((x) => x.danger));
    },
  };
}
