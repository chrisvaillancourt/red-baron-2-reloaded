/** What a flight was drawn on, for its flight report: the view, the browser and the battery. */
import type { FlightDisplay } from '../core/types';

/** Most specific first: most browsers also name Chrome or Safari. */
const BROWSERS: readonly [RegExp, string][] = [
  [/\bEdg(?:A|iOS)?\/(\d+)/, 'Edge'],
  [/\bOPR\/(\d+)/, 'Opera'],
  [/\b(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
  [/\bHeadlessChrome\/(\d+)/, 'Headless Chrome'],
  [/\b(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
  [/\bVersion\/(\d+\.\d+)\b.* Safari\//, 'Safari'],
];

interface Brand {
  readonly brand: string;
  readonly version: string;
}

/** Brands that don't name the browser: Chrome, its engine, and the decoy it adds ("Not/A)Brand"). */
const UNTELLING = /^(Google Chrome|HeadlessChrome|Chromium)$|\bNot.A.Brand$/;

/**
 * Name and version only: the whole user agent would say more about the player than a report needs.
 * Browsers built on Chrome often have its user agent, so `brands` (`navigator.userAgentData`, on
 * Chromium) goes first. One that hides there too is reported as Chrome.
 */
export function browserName(userAgent: string, brands: readonly Brand[] = []): string {
  const own = brands.find((b) => !UNTELLING.test(b.brand));
  if (own) return `${own.brand} ${own.version}`;
  for (const [pattern, name] of BROWSERS) {
    const version = pattern.exec(userAgent)?.[1];
    if (version) return `${name} ${version}`;
  }
  return 'unknown';
}

/** The browser's live battery object, as far as it is used here. Chromium has it; Safari and Firefox don't. */
export interface Battery {
  readonly charging: boolean;
  /** 0 to 1. */
  readonly level: number;
}

export async function findBattery(): Promise<Battery | null> {
  try {
    return (await (navigator as { getBattery?(): Promise<Battery> }).getBattery?.()) ?? null;
  } catch {
    return null; // refused by the browser's policy: the report goes without
  }
}

export function flightDisplay(view: { width: number; height: number; pixelRatio: number }, battery: Battery | null): FlightDisplay {
  const { brands } = (navigator as { userAgentData?: { brands?: readonly Brand[] } }).userAgentData ?? {};
  return {
    ...view,
    pixelRatio: Math.round(view.pixelRatio * 100) / 100, // browser zoom makes 1.100000023841858
    browser: browserName(navigator.userAgent, brands),
    ...(battery ? { battery: { charging: battery.charging, percent: Math.round(battery.level * 100) } } : {}),
  };
}
