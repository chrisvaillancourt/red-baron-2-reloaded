/**
 * SVG artwork generated in code: national insignia, medals and ribbons,
 * squadron badges, pilot portrait silhouettes and aircraft side profiles.
 * All functions return SVG markup strings (use `svg()` from ./dom to mount).
 */
import type { SquadronInfo } from '../core/campaignTypes';
import type { AircraftSpec, Livery, Nation } from '../core/types';
import type { MedalDisplay } from './catalog';

type Insignia = Livery['insignia'];

/** German aircraft switched from the Eisernes Kreuz to the Balkenkreuz in spring 1918. */
export function insigniaFor(nation: Nation, date = '1917-01-01'): Insignia {
  switch (nation) {
    case 'germany':
      return date >= '1918-04-15' ? 'balkenkreuz' : 'iron-cross-patee';
    case 'britain':
      return 'roundel-rfc';
    case 'france':
      return 'roundel-france';
    case 'usa':
      return 'roundel-usa';
  }
}

export function nationalInsignia(style: Insignia, size = 64): string {
  const s = size;
  switch (style) {
    case 'iron-cross-patee':
      return `<svg viewBox="-50 -50 100 100" width="${s}" height="${s}" class="insignia" aria-hidden="true">
        <rect x="-50" y="-50" width="100" height="100" fill="#f2ede0" rx="4"/>
        <path d="M-12,-44 L12,-44 L6,-8 L44,-12 L44,12 L6,8 L12,44 L-12,44 L-6,8 L-44,12 L-44,-12 L-6,-8 Z" fill="#141210"/>
      </svg>`;
    case 'balkenkreuz':
      return `<svg viewBox="-50 -50 100 100" width="${s}" height="${s}" class="insignia" aria-hidden="true">
        <path d="M-15,-48 H15 V-15 H48 V15 H15 V48 H-15 V15 H-48 V-15 H-15 Z" fill="#f2ede0"/>
        <path d="M-9,-42 H9 V-9 H42 V9 H9 V42 H-9 V9 H-42 V-9 H-9 Z" fill="#141210"/>
      </svg>`;
    case 'roundel-rfc':
      return roundel(s, ['#2b3f8f', '#f2ede0', '#b3202a']);
    case 'roundel-france':
      return roundel(s, ['#b3202a', '#f2ede0', '#2b3f8f']);
    case 'roundel-usa':
      return roundel(s, ['#b3202a', '#2b3f8f', '#f2ede0']);
  }
}

function roundel(size: number, [outer, middle, inner]: [string, string, string]): string {
  return `<svg viewBox="-50 -50 100 100" width="${size}" height="${size}" class="insignia" aria-hidden="true">
    <circle r="48" fill="${outer}"/><circle r="32" fill="${middle}"/><circle r="16" fill="${inner}"/>
  </svg>`;
}

// ---------------------------------------------------------------------------
// Medals
// ---------------------------------------------------------------------------

function ribbonStripes(m: MedalDisplay, x: number, y: number, w: number, hgt: number): string {
  const total = m.ribbon.reduce((a, [, r]) => a + r, 0);
  let cx = x;
  return m.ribbon
    .map(([c, r]) => {
      const sw = (r / total) * w;
      const rect = `<rect x="${cx.toFixed(2)}" y="${y}" width="${(sw + 0.3).toFixed(2)}" height="${hgt}" fill="${c}"/>`;
      cx += sw;
      return rect;
    })
    .join('');
}

/** A single ribbon bar (for the dossier ribbon rack). */
export function ribbonBar(m: MedalDisplay, width = 36, height = 11): string {
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="ribbon-bar" aria-hidden="true">
    ${ribbonStripes(m, 0, 0, width, height)}
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="rgba(0,0,0,.35)"/>
  </svg>`;
}

function medalBody(m: MedalDisplay): string {
  const metal = m.metal;
  const enamel = m.enamel ?? m.metal;
  const rim = 'rgba(40,28,10,.8)';
  switch (m.shape) {
    case 'cross-patee':
      return `<path d="M-10,-38 L10,-38 L5,-6 L38,-10 L38,10 L5,6 L10,38 L-10,38 L-5,6 L-38,10 L-38,-10 L-5,-6 Z" fill="${metal}" stroke="${rim}" stroke-width="1.5"/>
        <path d="M-7,-33 L7,-33 L3.5,-4 L33,-7 L33,7 L3.5,4 L7,33 L-7,33 L-3.5,4 L-33,7 L-33,-7 L-3.5,-4 Z" fill="${enamel}"/>`;
    case 'maltese':
      return `<path d="M0,-4 L-14,-40 L0,-30 L14,-40 Z M4,0 L40,-14 L30,0 L40,14 Z M0,4 L14,40 L0,30 L-14,40 Z M-4,0 L-40,14 L-30,0 L-40,-14 Z" fill="${enamel}" stroke="${metal}" stroke-width="3" stroke-linejoin="round"/>
        <circle r="5" fill="${metal}"/>
        <path d="M-10,-10 l6,3 l-3,-6 z M10,-10 l-6,3 l3,-6 z M10,10 l-6,-3 l3,6 z M-10,10 l6,-3 l-3,6 z" fill="${metal}"/>`;
    case 'cross':
      return `<path d="M-7,-38 H7 V-7 H38 V7 H7 V38 H-7 V7 H-38 V-7 H-7 Z" fill="${metal}" stroke="${rim}" stroke-width="1.5"/>
        <path d="M-4,-33 H4 V-4 H33 V4 H4 V33 H-4 V4 H-33 V-4 H-4 Z" fill="${enamel}" opacity=".85"/>
        <circle r="9" fill="${metal}" stroke="${rim}"/>`;
    case 'cross-flory':
      return `<path d="M-5,-30 Q0,-42 5,-30 V-5 H30 Q42,0 30,5 H5 V30 Q0,42 -5,30 V5 H-30 Q-42,0 -30,-5 H-5 Z" fill="${metal}" stroke="${rim}" stroke-width="1.5"/>
        <path d="M-26,-26 L26,26 M26,-26 L-26,26" stroke="${metal}" stroke-width="4" stroke-linecap="round"/>
        <circle r="8" fill="${metal}" stroke="${rim}"/>`;
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 38 : 16;
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
      }
      return `<polygon points="${pts.join(' ')}" fill="${enamel}" stroke="${metal}" stroke-width="3" stroke-linejoin="round"/>
        <circle r="10" fill="${metal}" stroke="${rim}"/>`;
    }
    case 'disc':
      return `<circle r="30" fill="${metal}" stroke="${rim}" stroke-width="2"/>
        <circle r="24" fill="none" stroke="${rim}" stroke-width="1" stroke-dasharray="2 3"/>
        <circle r="14" fill="${enamel}" stroke="${rim}"/>`;
  }
}

/** Full medal: ribbon drape + suspended medal. */
export function medalSvg(m: MedalDisplay, size = 96): string {
  const id = `g${Math.random().toString(36).slice(2, 8)}`;
  return `<svg viewBox="-50 -70 100 150" width="${size}" height="${size * 1.5}" class="medal" aria-hidden="true">
    <defs>
      <linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/>
      </linearGradient>
      <clipPath id="${id}c"><path d="M-22,-70 H22 V-26 L0,-16 L-22,-26 Z"/></clipPath>
    </defs>
    <g clip-path="url(#${id}c)">${ribbonStripes(m, -22, -70, 44, 60)}</g>
    <path d="M-22,-70 H22 V-26 L0,-16 L-22,-26 Z" fill="url(#${id})" stroke="rgba(0,0,0,.3)"/>
    <circle cx="0" cy="-14" r="4" fill="none" stroke="${m.metal}" stroke-width="2.5"/>
    <g transform="translate(0,28)">${medalBody(m)}<g transform="scale(1)" style="mix-blend-mode:soft-light">${medalBody({ ...m, metal: `url(#${id})`, enamel: `url(#${id})` })}</g></g>
  </svg>`;
}

// ---------------------------------------------------------------------------
// Squadron badge
// ---------------------------------------------------------------------------

export function squadronBadge(sq: Pick<SquadronInfo, 'shortName' | 'nation' | 'livery' | 'id'>, size = 72): string {
  const l = sq.livery;
  const num = (sq.shortName.match(/\d+/)?.[0] ?? sq.shortName.slice(0, 3)).slice(0, 3);
  const label = sq.shortName.replace(/\d+/, '').trim().toUpperCase();
  const clip = `sq${sq.id.replace(/[^a-z0-9]/gi, '')}${Math.random().toString(36).slice(2, 6)}`;
  return `<svg viewBox="-50 -56 100 112" width="${size}" height="${size * 1.12}" class="sq-badge" aria-hidden="true">
    <defs><clipPath id="${clip}"><path d="M-44,-50 H44 V6 C44,34 18,48 0,54 C-18,48 -44,34 -44,6 Z"/></clipPath></defs>
    <g clip-path="url(#${clip})">
      <rect x="-50" y="-56" width="100" height="112" fill="${l.fuselage}"/>
      <path d="M-50,-56 L50,-56 L50,-20 L-50,20 Z" fill="${l.accent}" opacity=".9"/>
      <rect x="-50" y="18" width="100" height="40" fill="${l.tail}" opacity=".55"/>
    </g>
    <path d="M-44,-50 H44 V6 C44,34 18,48 0,54 C-18,48 -44,34 -44,6 Z" fill="none" stroke="#2a2118" stroke-width="3"/>
    <path d="M-39,-45 H39 V6 C39,31 16,43 0,49 C-16,43 -39,31 -39,6 Z" fill="none" stroke="#e8dcc0" stroke-width="1.2" opacity=".8"/>
    <text x="0" y="12" text-anchor="middle" font-family="Georgia, 'Iowan Old Style', serif" font-weight="700" font-size="34" fill="#f5eedb" stroke="#1d1712" stroke-width="1.2" paint-order="stroke">${num}</text>
    <text x="0" y="34" text-anchor="middle" font-family="Georgia, serif" font-size="9" letter-spacing="1.5" fill="#f5eedb" stroke="#1d1712" stroke-width=".6" paint-order="stroke">${label.slice(0, 10)}</text>
  </svg>`;
}

// ---------------------------------------------------------------------------
// Pilot portrait (sepia silhouette in flying kit)
// ---------------------------------------------------------------------------

export function pilotPortrait(nation: Nation, size = 120, variant: 'alive' | 'memorial' = 'alive'): string {
  const coat = nation === 'germany' ? '#4a4638' : nation === 'france' ? '#4b5a6e' : nation === 'usa' ? '#5a5234' : '#5e5236';
  const collar = nation === 'germany' ? '#2f2c24' : '#3b3322';
  const cap = nation === 'france' ? '#3a2b1c' : '#3d2c1a';
  const id = `pp${Math.random().toString(36).slice(2, 7)}`;
  return `<svg viewBox="0 0 100 120" width="${size}" height="${size * 1.2}" class="portrait ${variant}" aria-hidden="true">
    <defs>
      <radialGradient id="${id}" cx=".5" cy=".4" r=".7"><stop offset="0" stop-color="#d8c7a0"/><stop offset="1" stop-color="#8e7a55"/></radialGradient>
    </defs>
    <rect width="100" height="120" fill="url(#${id})"/>
    <path d="M8,120 C10,92 26,84 50,82 C74,84 90,92 92,120 Z" fill="${coat}"/>
    <path d="M36,84 L50,104 L64,84 L58,82 L50,92 L42,82 Z" fill="${collar}"/>
    <path d="M40,74 L60,74 L58,86 L42,86 Z" fill="#b49872"/>
    <ellipse cx="50" cy="56" rx="17" ry="21" fill="#c6a882"/>
    <path d="M31,52 C31,30 42,26 50,26 C58,26 69,30 69,52 L69,62 C66,60 66,48 50,46 C34,48 34,60 31,62 Z" fill="${cap}"/>
    <path d="M30,56 C28,68 30,76 36,80 L36,60 Z M70,56 C72,68 70,76 64,80 L64,60 Z" fill="${cap}"/>
    <rect x="34" y="38" width="32" height="9" rx="4.5" fill="#6b5a3e" stroke="#2a2016" stroke-width="1.2"/>
    <circle cx="42" cy="42.5" r="5.5" fill="#9fb0b0" stroke="#2a2016" stroke-width="1.5"/>
    <circle cx="58" cy="42.5" r="5.5" fill="#9fb0b0" stroke="#2a2016" stroke-width="1.5"/>
    <path d="M44,68 Q50,71 56,68" stroke="#6e5238" stroke-width="1.4" fill="none"/>
    <path d="M42,60 L44,58 M58,60 L56,58" stroke="#5a4028" stroke-width="1.2"/>
    <path d="M28,98 C40,94 60,94 72,98" stroke="#e8e0cc" stroke-width="3" fill="none" opacity=".75"/>
    <rect width="100" height="120" fill="#704214" opacity=".18" style="mix-blend-mode:multiply"/>
  </svg>`;
}

// ---------------------------------------------------------------------------
// Aircraft side profile from geometry (technical-drawing style)
// ---------------------------------------------------------------------------

export interface ProfileOptions {
  width?: number;
  livery?: Livery;
  /** Ink drawing (default), painted with livery colours, or a solid silhouette. */
  mode?: 'ink' | 'livery' | 'silhouette';
  /** Silhouette colour. */
  color?: string;
}

/** Width of a pen stroke, in metres of the aircraft. */
const STROKE = 0.035;

/**
 * An aircraft being drawn from the side. Positions are metres back from the nose and up from the
 * underside of the fuselage; the nose points right.
 */
class SideView {
  readonly shapes: string[] = [];
  readonly length: number;
  /** Of the fuselage. */
  readonly depth: number;
  readonly noseLength: number;
  readonly cockpit: number;
  readonly groundY: number;

  constructor(
    readonly spec: AircraftSpec,
    readonly ink: string,
  ) {
    const g = spec.geometry;
    this.length = g.length;
    this.depth = g.fuselageWidth * 1.15;
    this.noseLength = spec.performance.engineType === 'rotary' ? 0.75 : 1.1;
    this.cockpit = g.pusher ? 1.1 : this.noseLength + 1.25 + (g.crew >= 2 ? 0 : 0.2);
    this.groundY = -1.25 - (g.crew >= 2 ? 0.15 : 0);
  }

  /** SVG coordinates: x from the tail, y down. */
  x = (x: number): number => this.length - x;
  y = (y: number): number => -y;
  at = (x: number, y: number): string => `${this.x(x).toFixed(3)},${this.y(y).toFixed(3)}`;

  /** A filled outline. */
  shape(d: string, fill: string, more = ''): void {
    this.shapes.push(`<path d="${d}" fill="${fill}" ${this.pen(1)}${more}/>`);
  }

  /** A stroke `width` times as wide as an outline's. */
  line(d: string, width: number, more = ''): void {
    this.shapes.push(`<path d="${d}" ${this.pen(width)}${more}/>`);
  }

  rect(x: number, y: number, w: number, h: number, fill: string, width = 1): void {
    this.shapes.push(`<rect x="${this.x(x)}" y="${this.y(y)}" width="${w}" height="${h}" fill="${fill}" ${this.pen(width)}/>`);
  }

  circle(x: number, y: number, r: number, fill: string, width = 1): void {
    this.shapes.push(`<circle cx="${this.x(x)}" cy="${this.y(y)}" r="${r}" fill="${fill}" ${this.pen(width)}/>`);
  }

  ellipse(x: number, y: number, rx: number, ry: number, fill: string): void {
    this.shapes.push(`<ellipse cx="${this.x(x)}" cy="${this.y(y)}" rx="${rx}" ry="${ry}" fill="${fill}" ${this.pen(0.6)}/>`);
  }

  private pen(width: number): string {
    return `stroke="${this.ink}" stroke-width="${STROKE * width}"`;
  }
}

/** A pusher's nacelle, with the engine and propeller behind it, and the booms to the tail. */
function drawNacelle(v: SideView, paper: string, cowl: string): void {
  const { at, depth, length: L } = v;
  const end = 2.6;
  v.shape(`M${at(0.05, 0.45)} Q${at(0, 0.6)} ${at(0.3, depth)} L${at(end, depth * 0.95)} L${at(end, 0.05)} L${at(0.4, 0.05)} Z`, paper);
  v.rect(end + 0.45, depth * 0.85, 0.45, depth * 0.75, cowl);
  v.ellipse(end + 0.55, depth * 0.5, 0.06, 1.2, 'rgba(60,40,20,.25)');
  v.line(`M${at(2.2, 1.9)} L${at(L - 0.6, 0.7)} M${at(2.2, -0.15)} L${at(L - 0.6, 0.45)}`, 1.2, ' fill="none"');
}

function drawFuselage(v: SideView, paper: string, cowl: string): void {
  const { at, cockpit, depth, length: L, noseLength: nose, spec } = v;
  const outline = [
    at(nose * 0.15, depth * 0.62),
    at(nose, depth * 0.98),
    at(cockpit - 0.35, depth),
    at(cockpit + 0.45, depth * 0.96),
    at(L - 0.35, depth * 0.55),
    at(L, depth * 0.45),
    at(L, depth * 0.3),
    at(L - 0.5, depth * 0.28),
    at(nose + 0.9, 0),
    at(nose, 0.02),
    at(nose * 0.15, depth * 0.2),
  ];
  v.shape(`M${outline.join(' L')} Z`, paper, ' stroke-linejoin="round"');
  // Cockpit cut-out and the heads of the crew
  v.line(`M${at(cockpit - 0.3, depth)} Q${at(cockpit, depth - 0.12)} ${at(cockpit + 0.35, depth * 0.97)}`, 1, ' fill="#3a2d1e"');
  v.circle(cockpit + 0.05, depth + 0.16, 0.16, '#4a3826', 0.7);
  if (spec.geometry.crew >= 2) {
    v.circle(cockpit + 1.05, depth * 0.93 + 0.14, 0.15, '#4a3826', 0.7);
    v.line(`M${at(cockpit + 1.05, depth + 0.2)} L${at(cockpit + 0.55, depth + 0.42)}`, 1.4);
  }
  if (spec.performance.engineType === 'rotary') {
    v.shape(
      `M${at(nose, depth * 0.98)} L${at(0.12, depth * 0.95)} Q${at(-0.02, depth * 0.5)} ${at(0.12, 0.04)} L${at(nose, 0.02)} Z`,
      cowl,
    );
    v.line(`M${at(nose * 0.55, depth * 0.95)} L${at(nose * 0.55, 0.04)}`, 0.5, ' opacity=".6"');
  } else {
    v.shape(`M${at(nose, depth * 0.98)} L${at(0.25, depth * 0.72)} L${at(0.25, depth * 0.25)} L${at(nose, 0.02)} Z`, cowl);
    for (let i = 0; i < 3; i++) v.rect(nose - 0.05 - i * 0.22, depth + 0.1, 0.14, 0.14, cowl, 0.6);
    v.shape(`M${at(0.25, depth * 0.62)} Q${at(0.02, depth * 0.5)} ${at(0.25, depth * 0.35)} Z`, cowl);
  }
  // Propeller, edge on, and the synchronised guns behind it
  v.ellipse(0.1, depth * 0.48, 0.07, 1.3, 'rgba(90,60,30,.35)');
  if (spec.guns.some((m) => m.mount === 'fixed-synchronized'))
    v.line(`M${at(nose - 0.2, depth + 0.06)} L${at(cockpit - 0.45, depth + 0.06)}`, 2.4, ' stroke-linecap="round"');
}

/** A wing in section: its leading edge, height and chord. */
interface WingSection {
  lead: number;
  y: number;
  chord: number;
}

/** From the lowest up. */
function wingSections(v: SideView): WingSection[] {
  const g = v.spec.geometry;
  const front = g.pusher ? 1.2 : v.noseLength + 0.35;
  if (g.layout === 'monoplane') return [{ lead: front, y: v.depth * 0.55, chord: g.chord }];
  if (g.layout === 'parasol') return [{ lead: front - 0.1, y: v.depth + g.gap, chord: g.chord }];
  const n = g.layout === 'triplane' ? 3 : 2;
  return Array.from({ length: n }, (_, i) => ({
    lead: front - (g.stagger * i) / (n - 1) + (i === 0 && g.layout === 'sesquiplane' ? 0.12 : 0),
    y: (g.pusher ? -0.05 : 0.02) + g.gap * i,
    chord: i === 0 ? g.lowerChord : g.chord,
  }));
}

function drawWings(v: SideView, fill: string): void {
  const { at, depth, noseLength: nose, spec } = v;
  const wings = wingSections(v);
  const lowest = wings[0];
  const top = wings[wings.length - 1];
  // Struts and bracing
  if (wings.length > 1) {
    const a = lowest.lead + lowest.chord * 0.25;
    const b = top.lead + top.chord * 0.25;
    const c = lowest.lead + lowest.chord * 0.75;
    const d = top.lead + top.chord * 0.75;
    v.line(`M${at(a, lowest.y)} L${at(b, top.y)} M${at(c, lowest.y)} L${at(d, top.y)}`, 1.3);
    v.line(`M${at(a, lowest.y + 0.05)} L${at(d, top.y)}`, 0.4, ' opacity=".7"');
  } else if (spec.geometry.layout === 'parasol') {
    v.line(
      `M${at(top.lead + 0.2, top.y)} L${at(nose + 0.3, depth)} M${at(top.lead + top.chord * 0.8, top.y)} L${at(nose + 1.0, depth)}`,
      1.3,
    );
  }
  const thick = spec.id === 'fokker_dvii' || spec.id === 'fokker_dviii' || spec.id === 'fokker_dri' ? 0.16 : 0.09;
  for (const { lead, y, chord } of wings) {
    v.shape(
      `M${at(lead, y)} Q${at(lead + chord * 0.12, y + thick)} ${at(lead + chord * 0.4, y + thick)} L${at(lead + chord, y + thick * 0.15)} L${at(lead + chord, y)} Z`,
      fill,
    );
  }
  if (spec.geometry.layout === 'monoplane') {
    // Wing-warping pylon and wires
    const pylon = top.lead + 0.3;
    const back = top.lead + top.chord;
    v.line(
      `M${at(pylon, depth + 0.7)} L${at(pylon, depth)} M${at(pylon, depth + 0.7)} L${at(back, depth * 0.6)} M${at(pylon, -0.6)} L${at(back, depth * 0.55)}`,
      0.6,
    );
  }
  // Over-wing Lewis
  if (spec.guns.some((m) => m.mount === 'fixed-overwing')) {
    v.line(`M${at(top.lead - 0.25, top.y + 0.18)} L${at(top.lead + 0.9, top.y + 0.18)}`, 2.2, ' stroke-linecap="round"');
    v.shapes.push(`<ellipse cx="${v.x(top.lead + 0.55)}" cy="${v.y(top.y + 0.3)}" rx="0.18" ry="0.06" fill="${v.ink}"/>`);
  }
}

function drawUndercarriage(v: SideView, paper: string): void {
  const { at, depth, groundY, length: L, noseLength: nose } = v;
  const axle = v.spec.geometry.pusher ? 1.3 : nose + 0.5;
  const r = 0.33;
  v.line(`M${at(axle - 0.25, 0.02)} L${at(axle, groundY + r)} L${at(axle + 0.55, 0.02)}`, 1.2, ' fill="none"');
  v.circle(axle, groundY + r, r, '#3a2d1e');
  v.shapes.push(`<circle cx="${v.x(axle)}" cy="${v.y(groundY + r)}" r="${r * 0.3}" fill="${paper}"/>`);
  v.line(`M${at(L - 0.7, depth * 0.3)} L${at(L - 0.4, groundY + 0.95)}`, 1.2);
}

function drawTail(v: SideView, fill: string): void {
  const { at, length: x } = v;
  const { pusher, tailShape } = v.spec.geometry;
  const y = pusher ? 0.55 : v.depth * 0.4;
  const h = 1.05;
  v.shape(finOutline(at, tailShape, x, y, h), fill, ' stroke-linejoin="round"');
  v.line(`M${at(x - 0.2, y + h * 0.9)} L${at(x - 0.1, y - 0.2)}`, 0.5, ' opacity=".6"');
  v.line(`M${at(x - 1.3, y + 0.02)} L${at(x + 0.1, y + 0.02)}`, 2, ' stroke-linecap="round"');
}

function finOutline(at: SideView['at'], shape: AircraftSpec['geometry']['tailShape'], x: number, y: number, h: number): string {
  switch (shape) {
    case 'comma':
      return `M${at(x - 0.1, y)} C${at(x - 0.35, y + h * 0.9)} ${at(x + 0.35, y + h * 1.1)} ${at(x + 0.25, y + h * 0.4)} C${at(x + 0.25, y - 0.2)} ${at(x, y - 0.35)} ${at(x - 0.1, y - 0.1)} Z`;
    case 'triangular':
      return `M${at(x - 0.9, y + 0.05)} L${at(x - 0.05, y + h)} L${at(x + 0.2, y + h * 0.85)} L${at(x + 0.15, y - 0.3)} L${at(x - 0.1, y - 0.3)} Z`;
    case 'squared':
      return `M${at(x - 0.8, y + 0.05)} L${at(x - 0.35, y + h * 0.8)} L${at(x + 0.2, y + h * 0.85)} L${at(x + 0.2, y - 0.25)} L${at(x - 0.05, y - 0.25)} Z`;
    default:
      return `M${at(x - 0.8, y + 0.05)} Q${at(x - 0.4, y + h)} ${at(x + 0.05, y + h * 0.95)} Q${at(x + 0.35, y + h * 0.6)} ${at(x + 0.25, y - 0.2)} L${at(x - 0.05, y - 0.25)} Z`;
  }
}

/** Roundel colours, from the outside in. */
const ROUNDELS: Partial<Record<Insignia, readonly [string, string, string]>> = {
  'roundel-rfc': ['#2b3f8f', '#f2ede0', '#b3202a'],
  'roundel-france': ['#b3202a', '#f2ede0', '#2b3f8f'],
  'roundel-usa': ['#b3202a', '#2b3f8f', '#f2ede0'],
};

function drawFuselageInsignia(v: SideView, insignia: Insignia): void {
  const cx = v.x(v.length - 1.4);
  const cy = v.y(v.depth * 0.5);
  const roundel = ROUNDELS[insignia];
  if (roundel) {
    const ring = (r: number, fill: string) => `<circle cx="${cx}" cy="${cy}" r="${v.depth * r}" fill="${fill}"/>`;
    v.shapes.push(ring(0.4, roundel[0]) + ring(0.27, roundel[1]) + ring(0.13, roundel[2]));
    return;
  }
  const r = v.depth * 0.38;
  v.shapes.push(
    `<rect x="${cx - r}" y="${cy - r}" width="${2 * r}" height="${2 * r}" fill="#f2ede0" opacity=".9"/><path d="M${cx - r * 0.3},${cy - r} h${r * 0.6} v${r * 0.7} h${r * 0.7} v${r * 0.6} h-${r * 0.7} v${r * 0.7} h-${r * 0.6} v-${r * 0.7} h-${r * 0.7} v-${r * 0.6} h${r * 0.7} Z" fill="#141210"/>`,
  );
}

interface ProfileColors {
  ink: string;
  paper: string;
  wing: string;
  tail: string;
  cowl: string;
}

function profileColors(mode: ProfileOptions['mode'], opts: ProfileOptions): ProfileColors {
  if (mode === 'silhouette') {
    const c = opts.color ?? '#140c06';
    return { ink: c, paper: c, wing: c, tail: c, cowl: c };
  }
  const ink = '#2a2118';
  if (mode === 'livery') {
    const liv = opts.livery!;
    return { ink, paper: liv.fuselage, wing: liv.wingTop, tail: liv.tail, cowl: liv.cowling };
  }
  const paper = 'rgba(250,240,215,.55)';
  return { ink, paper, wing: 'rgba(235,222,190,.8)', tail: paper, cowl: 'rgba(200,190,160,.8)' };
}

export function aircraftProfile(spec: AircraftSpec, opts: ProfileOptions = {}): string {
  const g = spec.geometry;
  const mode = opts.mode ?? (opts.livery ? 'livery' : 'ink');
  const { ink, paper, wing, tail, cowl } = profileColors(mode, opts);
  const v = new SideView(spec, ink);
  if (g.pusher) drawNacelle(v, paper, cowl);
  else drawFuselage(v, paper, cowl);
  drawWings(v, wing);
  drawUndercarriage(v, paper);
  drawTail(v, tail);
  if (mode === 'livery' && opts.livery) drawFuselageInsignia(v, opts.livery.insignia);

  // The ground, and a frame round it all
  const minX = -0.2;
  const maxX = v.length + 0.6;
  const above = g.layout === 'triplane' ? g.gap * 2 : g.layout === 'monoplane' ? 0.9 : g.gap;
  const topY = v.y(Math.max(v.depth + above + 0.5, 2.1));
  const botY = v.y(v.groundY - 0.05);
  const vw = maxX - minX;
  const vh = botY - topY;
  const width = opts.width ?? 240;
  return `<svg viewBox="${minX} ${topY.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}" width="${width}" height="${((width * vh) / vw).toFixed(0)}" class="ac-profile" aria-hidden="true">
    ${mode === 'silhouette' ? '' : `<line x1="${minX}" y1="${v.y(v.groundY)}" x2="${maxX}" y2="${v.y(v.groundY)}" stroke="${ink}" stroke-width="${STROKE * 0.5}" stroke-dasharray="0.15 0.1" opacity=".5"/>`}
    ${v.shapes.join('\n')}
  </svg>`;
}
