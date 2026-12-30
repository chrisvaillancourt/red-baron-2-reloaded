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

/** Name and version only: the whole user agent would say more about the player than a report needs. */
export function browserName(userAgent: string): string {
  for (const [pattern, name] of BROWSERS) {
    const version = pattern.exec(userAgent)?.[1];
    if (version) return `${name} ${version}`;
  }
  return 'unknown';
}

/** The browser's live battery object, as far as it is used here. Chrome has it; Safari and Firefox don't. */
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
  return {
    ...view,
    pixelRatio: Math.round(view.pixelRatio * 100) / 100, // browser zoom makes 1.100000023841858
    browser: browserName(navigator.userAgent),
    ...(battery ? { battery: { charging: battery.charging, percent: Math.round(battery.level * 100) } } : {}),
  };
}
