import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../core/settings';
import { browserName } from './flightDisplay';
import { FlightSession } from './flightSession';
import { bristolFight } from './testing/crewMissions';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('browser name', () => {
  // Most browsers also name Chrome or Safari in their user agent.
  it.each([
    [`${MAC} Chrome/143.0.0.0 Safari/537.36`, 'Chrome 143'],
    [`${MAC} HeadlessChrome/143.0.0.0 Safari/537.36`, 'Headless Chrome 143'],
    [`${MAC} Chrome/143.0.0.0 Safari/537.36 Edg/142.0.0.0`, 'Edge 142'],
    [`${MAC} Chrome/142.0.0.0 Safari/537.36 OPR/125.0.0.0`, 'Opera 125'],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
      'Safari 26.1',
    ],
    [`${IPHONE} Version/26.1 Mobile/15E148 Safari/604.1`, 'Safari 26.1'],
    [`${IPHONE} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`, 'Chrome 143'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0', 'Firefox 146'],
    ['something else entirely', 'unknown'],
  ])('%s', (ua, name) => expect(browserName(ua)).toBe(name));

  // Brave's and Chrome's own lists, read from the installed browsers on 2026-12-30.
  it.each([
    [
      [
        { brand: 'Not:A-Brand', version: '8' },
        { brand: 'Chromium', version: '156' },
        { brand: 'Brave', version: '156' },
      ],
      'Brave 156',
    ],
    [
      [
        { brand: 'Google Chrome', version: '159' },
        { brand: 'Not/A)Brand', version: '8' },
        { brand: 'Chromium', version: '159' },
      ],
      'Chrome 143',
    ],
    [
      [
        { brand: 'Chromium', version: '143' },
        { brand: 'Not_A Brand', version: '24' },
      ],
      'Chrome 143',
    ],
  ])('tells a browser built on Chrome from Chrome by its brands: %j', (brands, name) => {
    expect(browserName(`${MAC} Chrome/143.0.0.0 Safari/537.36`, brands)).toBe(name);
  });
});

describe('frame times around a hidden tab', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('leaves out the time nothing was drawn because the tab was hidden', () => {
    const doc = { hidden: false };
    vi.stubGlobal('document', doc);
    const session = new FlightSession({} as never, {} as never, bristolFight(), DEFAULT_SETTINGS, {} as never) as unknown as {
      tick(now: number): void;
      onVisibility(): void;
    };
    const gaps: number[] = [];
    const stop = new Error('frame timed');
    Object.assign(session, {
      recorder: {
        frame: (dt: number) => {
          gaps.push(dt * 1000);
          throw stop;
        },
      },
      lastT: 1000,
    });
    doc.hidden = true;
    session.onVisibility();
    doc.hidden = false;
    vi.spyOn(performance, 'now').mockReturnValue(61_000);
    session.onVisibility();
    expect(() => session.tick(61_016)).toThrow(stop);
    expect(gaps[0]).toBeCloseTo(16, 6);
  });
});
