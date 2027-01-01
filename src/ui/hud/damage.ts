/** The damage drawing, its parts coloured by how badly they are hit, and what is failing under it. */
import { h, setChildren, svg } from '../dom';
import { live, liveAttr } from '../live';
import type { Instrument } from './instrument';

const DAMAGE_SVG = `<svg viewBox="0 0 100 90" aria-hidden="true">
  <g stroke="rgba(0,0,0,.6)" stroke-width="1">
    <path data-zone="leftWing" d="M4,22 H46 V36 H4 Q1,29 4,22 Z"/>
    <path data-zone="rightWing" d="M54,22 H96 Q99,29 96,36 H54 Z"/>
    <path data-zone="engine" d="M44,4 H56 V16 H44 Z"/>
    <path data-zone="fuelTank" d="M45,17 H55 V23 H45 Z"/>
    <path data-zone="fuselage" d="M44,24 H56 L53,70 H47 Z"/>
    <path data-zone="tail" d="M32,70 H68 V80 H32 Z M47,62 H53 V86 H47 Z"/>
  </g>
</svg>`;

/** The parts of the drawing. */
type DamageZone = 'leftWing' | 'rightWing' | 'engine' | 'fuelTank' | 'fuselage' | 'tail';

function damageColour(v: number): string {
  if (v < 0.08) return 'rgba(243,234,211,.55)';
  if (v < 0.35) return '#ffd27a';
  if (v < 0.7) return '#ff8a4a';
  if (v < 0.99) return '#ff4a3a';
  return '#5a0a05';
}

export function createDamage(): Instrument {
  const damageSvg = svg(DAMAGE_SVG);
  const damageFlags = h('div', { class: 'flags' });
  const damageWrap = h('div', { class: 'hud-damage' }, damageSvg, damageFlags);
  const zones = [...damageSvg.querySelectorAll<SVGElement>('[data-zone]')].map((z) => ({
    id: z.dataset.zone as DamageZone,
    fill: liveAttr(z, 'fill'),
  }));
  const setFlags = live((fire: boolean, engineOut: boolean, leak: boolean, wounded: boolean) => {
    const flags = [fire && 'FIRE', engineOut && 'ENGINE OUT', leak && 'FUEL LEAK', wounded && 'WOUNDED'];
    setChildren(damageFlags, ...flags.map((f) => f && h('span', null, f)));
  });

  return {
    elements: [damageWrap],
    update({ damage: d }) {
      for (const { id, fill } of zones) fill(damageColour(id === 'fuselage' ? Math.max(d.fuselage, d.controls * 0.8) : d[id]));
      setFlags(d.onFire, d.engineDead, d.fuelLeak, d.pilotWounded);
    },
  };
}
