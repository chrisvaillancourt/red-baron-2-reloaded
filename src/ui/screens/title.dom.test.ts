import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '../styles/ui.css';
import type { UiContext } from '../context';
import { titleScreen } from './title';

// The real title screen with the real stylesheet: every plaque must hold its own label and
// subtitle, side by side, at each layout the stylesheet's media queries choose between.
const SIZES: [number, number][] = [
  [1280, 720], // desktop 16:9
  [1920, 1080],
  [1024, 768], // max-aspect-ratio: 4/3
  [1440, 800], // max-height: 820px
  [1366, 768],
  [1440, 1000], // just wider than 4:3, where the vw cap sets the menu width
  [1400, 1040],
  [390, 844], // phone: max-width: 600px
  [844, 390], // short landscape: max-height: 500px
];

function mount(): HTMLElement {
  const ctx = {
    services: { campaign: { listPilots: () => [] }, defense: {} },
    router: { push: () => {} },
  } as unknown as UiContext;
  const layer = document.createElement('div');
  layer.className = 'rb-ui';
  layer.style.cssText = 'position:fixed;inset:0';
  layer.append(titleScreen(ctx, {}).el);
  document.body.replaceChildren(layer);
  return layer;
}

afterEach(() => document.body.replaceChildren());

type Box = { left: number; right: number; top: number; bottom: number };
const inside = (a: Box, b: Box) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;

it.each(SIZES)('every title plaque contains its label and subtitle at %ix%i', async (w, hgt) => {
  await page.viewport(w, hgt);
  const layer = mount();
  // System font stacks only (docs/ui.md), so nothing downloads; wait anyway so widths are final.
  await document.fonts.ready;
  const plaques = [...layer.querySelectorAll<HTMLButtonElement>('.title-menu .plaque')];
  expect(plaques.some((p) => p.textContent.includes('Airfield Defense'))).toBe(true);
  expect(getComputedStyle(plaques[0].querySelector('.sub')!).fontFamily).toContain('American Typewriter');

  const problems: string[] = [];
  for (const plaque of plaques) {
    const labelNode = [...plaque.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
    const name = labelNode.textContent!;
    const range = document.createRange();
    range.selectNodeContents(labelNode);
    const label = range.getBoundingClientRect();
    const button = plaque.getBoundingClientRect();
    if (!inside(label, button)) problems.push(`${name}: label leaves its button`);
    // A crowded row used to absorb overflow by squeezing the numeral column out of line.
    const ord = plaque.querySelector<HTMLElement>('.ord')!;
    if (Math.abs(ord.getBoundingClientRect().width - 2.4 * parseFloat(getComputedStyle(ord).fontSize)) > 0.5)
      problems.push(`${name}: numeral column squeezed`);
    const subEl = plaque.querySelector<HTMLElement>('.sub')!;
    if (!subEl.textContent) continue;
    const subRange = document.createRange();
    subRange.selectNodeContents(subEl);
    const sub = subRange.getBoundingClientRect();
    if (!inside(sub, button))
      problems.push(`${name}: subtitle "${subEl.textContent}" leaves its button (${Math.round(sub.right - button.right)}px past)`);
    if (sub.left < label.right) problems.push(`${name}: subtitle overlaps the label`);
    // Label left, subtitle right, one line each, on the desktop layouts.
    if (w >= 1024) {
      const lineHeight = parseFloat(getComputedStyle(subEl).lineHeight) || subEl.getBoundingClientRect().height;
      if (subRange.getClientRects().length > 1 && sub.height > lineHeight * 1.5) problems.push(`${name}: subtitle wraps`);
    }
  }
  expect(problems).toEqual([]);
});
