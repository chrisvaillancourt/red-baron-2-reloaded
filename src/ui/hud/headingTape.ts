/** The heading tape: the compass strip, the heading box under it, and the waypoint caret riding on it. */
import { h } from '../dom';
import { formatDistance, headingDegrees } from '../format';
import { live, liveClass, liveStyle } from '../live';
import type { Instrument } from './instrument';

const K_TAPE = 0.3; // em per degree on the heading tape

export function createHeadingTape(): Instrument {
  const tape = h('div', { class: 'hud-tape' });
  const strip = h('div', { class: 'strip' });
  for (let d = -360; d <= 720; d += 5) {
    const x = (d + 360) * K_TAPE;
    const major = d % 15 === 0;
    strip.append(h('div', { class: `tick ${major ? 'major' : ''}`, style: `left:${x}em` }));
    if (d % 30 === 0) {
      const n = ((d % 360) + 360) % 360;
      const card = n === 0 ? 'N' : n === 90 ? 'E' : n === 180 ? 'S' : n === 270 ? 'W' : null;
      strip.append(
        h('div', { class: `lbl ${card ? 'card' : ''}`, style: `left:${x}em` }, h('span', null, card ?? String(n / 10).padStart(2, '0'))),
      );
    }
  }
  tape.append(strip);
  const headingBox = h('div', { class: 'hud-heading' }, '000°');
  const setHeading = live((degrees: number) => {
    strip.style.transform = `translateX(${(13 - (degrees + 360) * K_TAPE).toFixed(2)}em)`;
    headingBox.textContent = `${String(degrees).padStart(3, '0')}°`;
  });
  // Waypoint caret (an unmasked overlay with the tape's geometry).
  const wpTapeDist = h('div', { class: 'd' });
  const wpTape = h('div', { class: 'hud-wp-tape hidden' }, wpTapeDist);
  const tapeOverlay = h('div', { class: 'hud-tape-overlay' }, wpTape);
  const setCaretText = live((index: number, label: string, distance: string) => {
    wpTapeDist.textContent = `${index + 1} ${label} · ${distance}`;
  });
  const hideCaret = liveClass(wpTape, 'hidden');
  const moveCaret = liveStyle(wpTape, 'transform');
  const pinCaretLeft = liveClass(wpTape, 'pin-left');
  const pinCaretRight = liveClass(wpTape, 'pin-right');

  /** Pinned to the tape's end when outside its ±40° span. */
  function placeTapeCaret(bearing: number | undefined, hdg: number): void {
    hideCaret(bearing === undefined);
    if (bearing === undefined) return;
    let rel = ((bearing * 180) / Math.PI - hdg) % 360;
    if (rel > 180) rel -= 360;
    if (rel < -180) rel += 360;
    const pinned = Math.abs(rel) > 40;
    const shown = Math.max(-40, Math.min(40, rel));
    moveCaret(`translateX(${(13 + shown * K_TAPE).toFixed(2)}em)`);
    pinCaretLeft(pinned && rel < 0);
    pinCaretRight(pinned && rel > 0);
  }

  return {
    elements: [tape, tapeOverlay, headingBox],
    update(v, { units }) {
      const hdg = headingDegrees(v.heading);
      setHeading(hdg);
      const wp = v.waypoint;
      if (wp) setCaretText(wp.index, wp.label, formatDistance(wp.distance, units.system));
      placeTapeCaret(wp?.bearing, hdg);
    },
  };
}
