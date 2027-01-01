/**
 * How the ground looks on a day: snow lying, thawing, hoar frost, wetness. Decided from the mission's date, time of
 * day and weather alone, so the same day always looks the same, and used only by the renderer (the AI, spotting and
 * the sim never read it).
 *
 * Snow lies on the days of the war's known cold spells (the curated table below): 12 February to 6 March 1916,
 * the Ancre's first snow in November 1916, the great frost of January and February 1917, the Arras snowstorms of
 * April 1917 and the hard winter of December 1917 into January 1918. A winter outside the war gets two spells chosen
 * by an integer hash of its year, of the same kind. After a spell the snow thaws over a week, wet and grey, thinning
 * everywhere at once.
 */
import type { TimeOfDay, Weather } from '../core/types';

export interface GroundState {
  /** Snow lying, 0 none .. 1 a full cover over fields. */
  snow: number;
  /** How far a lying cover has thawed, 0 fresh .. 1 nearly gone: thinner, wet and grey. */
  thaw: number;
  /** Hoar frost on grass and plow, 0..1, on clear winter mornings without snow. */
  frost: number;
  /** Surface wetness, 0 dry .. 1 streaming: darker soil and puddles on the roads. */
  wet: number;
  /** Soil saturation, 0 .. 1: how full of water the bottoms of shell holes and the trench cuts are. */
  sodden: number;
}

interface Spell {
  from: string;
  to: string;
  depth: number;
}

/** The war's snowy spells in northern France and Flanders. */
const SPELLS: Spell[] = [
  { from: '1916-02-12', to: '1916-03-06', depth: 0.85 },
  { from: '1916-11-17', to: '1916-11-21', depth: 0.5 },
  { from: '1917-01-19', to: '1917-02-15', depth: 1 },
  { from: '1917-04-08', to: '1917-04-11', depth: 0.45 },
  { from: '1917-12-12', to: '1918-01-14', depth: 0.8 },
];
/** Winters (by the year they start in November) the table covers. */
const CURATED_WINTERS = new Set([1915, 1916, 1917]);
const THAW_DAYS = 7;
const DAY = 86_400_000;

const dayNumber = (iso: string): number => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY);

function hash(a: number, b: number): number {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x165667b1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Two spells in a winter the table doesn't cover, between 1 December and mid-February. */
function genericSpells(winter: number): { from: number; to: number; depth: number }[] {
  const dec1 = dayNumber(`${winter}-12-01`);
  return [0, 1].map((k) => {
    const from = dec1 + Math.floor(hash(winter, k * 3) * 70) + k * 8;
    return { from, to: from + 4 + Math.floor(hash(winter, k * 3 + 1) * 7), depth: 0.5 + hash(winter, k * 3 + 2) * 0.4 };
  });
}

function spellsFor(day: number, month: number, year: number): { from: number; to: number; depth: number }[] {
  const winter = month >= 7 ? year : year - 1;
  if (!CURATED_WINTERS.has(winter)) return genericSpells(winter);
  return SPELLS.map((s) => ({ from: dayNumber(s.from), to: dayNumber(s.to), depth: s.depth })).filter(
    (s) => s.to >= day - THAW_DAYS - 1 && s.from <= day + 1,
  );
}

/** 0..1, and 0 for NaN, so weather the generator got wrong still gives a finite ground. */
const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Soil moisture by month (Flanders and Picardy): dry summers, sodden autumns and winters. */
const MONTH_WET = [0.55, 0.55, 0.45, 0.3, 0.2, 0.12, 0.08, 0.08, 0.18, 0.38, 0.6, 0.6];
/** Hoar frost by month, before the sky and the hour. */
const MONTH_FROST = [1, 1, 0.55, 0.15, 0, 0, 0, 0, 0, 0.15, 0.5, 1];
const HOUR_FROST: Record<TimeOfDay, number> = { dawn: 1, morning: 0.85, midday: 0.45, afternoon: 0.35, dusk: 0.6 };

export function groundStateFor(date: string, timeOfDay: TimeOfDay, weather: Weather): GroundState {
  const year = Number(date.slice(0, 4));
  const day = dayNumber(date);
  // A date it can't read gives a dry July day without snow rather than NaN.
  const read = Number(date.slice(5, 7));
  const month = Number.isFinite(day) && read >= 1 && read <= 12 ? read : 7;
  let snow = 0;
  let thaw = 0;
  for (const s of spellsFor(day, month, year)) {
    if (day >= s.from && day <= s.to) {
      // The last two days of a spell already soften.
      const t = clamp01((day - (s.to - 2)) / (THAW_DAYS + 2));
      if (s.depth > snow) [snow, thaw] = [s.depth, t];
    } else if (day > s.to && day <= s.to + THAW_DAYS) {
      const t = clamp01((day - (s.to - 2)) / (THAW_DAYS + 2));
      const left = s.depth * (1 - (day - s.to) / (THAW_DAYS + 1));
      if (left > snow) [snow, thaw] = [left, t];
    }
  }
  const overcast = clamp01((weather.cloudCover - 0.6) / 0.35);
  const lowBase = clamp01((1400 - weather.cloudBaseM) / 900);
  const murk = clamp01((20_000 - weather.visibilityM) / 14_000);
  const rain = overcast * (0.5 + 0.5 * Math.max(lowBase, murk));
  const base = MONTH_WET[month - 1];
  let wet = base + (1 - base) * rain * 0.9;
  if (snow > 0 && thaw > 0) wet = Math.max(wet, 0.7 + 0.3 * thaw);
  const sodden = snow > 0 && thaw > 0 ? 0.6 + 0.4 * thaw : base * 1.3 + rain * base;
  const clear = 1 - smooth(0.4, 0.9, weather.cloudCover);
  const frost = snow > 0.05 ? 0 : MONTH_FROST[month - 1] * clear * (HOUR_FROST[timeOfDay] ?? HOUR_FROST.midday);
  return { snow: clamp01(snow), thaw: clamp01(thaw), frost: clamp01(frost), wet: clamp01(wet), sodden: clamp01(sodden) };
}
