import { afterEach, expect, it, vi } from 'vitest';
import { desktopSession } from './testing/desktopSession';

/** Photo mode over a paused flight: one at most, and anything that pauses again closes it. */
const opened: { disposed: number }[] = [];
vi.mock('./replay/livePhoto', () => ({
  livePhotoFocus: (world: { player?: unknown }) => world.player ?? null,
  openLivePhoto: () => {
    const photo = { disposed: 0, cameras: { camera: null }, dispose: () => photo.disposed++ };
    opened.push(photo);
    return photo;
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  opened.length = 0;
});

interface PhotoSession {
  photo: unknown;
  started: boolean;
  touchCapable: boolean;
  openPhoto(): void;
  interruptTouch(): void;
  setPaused(p: boolean): void;
  teardown(): void;
  onContextLost(): void;
}

function pausedFlight() {
  const d = desktopSession([]);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const s = d.session as unknown as PhotoSession;
  let silenced = 0;
  Object.assign(s, {
    started: true,
    touchCapable: true,
    scene: { visuals: new Map(), dispose: () => {} },
    root: {},
    audio: { resume: () => {}, pause: () => silenced++, stop: () => {} },
  });
  s.setPaused(true);
  return { ...d, s, silenced: () => silenced };
}

it('losing focus in photo mode closes it, and photo mode again opens only one', () => {
  const { s, hud } = pausedFlight();
  s.openPhoto();
  expect(opened.length).toBe(1);
  s.interruptTouch();
  expect(opened[0].disposed).toBe(1);
  expect(s.photo).toBeNull();
  expect(hud.menuOpen).toBe(true);
  s.openPhoto();
  s.openPhoto();
  expect(opened.filter((p) => p.disposed === 0).length).toBe(1);
  // Resuming from the pause card leaves no photo mode over the flight.
  s.setPaused(false);
  expect(s.photo).toBeNull();
  expect(opened.every((p) => p.disposed === 1)).toBe(true);
});

it('photo mode over a flight is silent, and ending the flight closes it', () => {
  const { s, silenced } = pausedFlight();
  const before = silenced();
  s.openPhoto();
  expect(silenced()).toBeGreaterThan(before);
  s.teardown();
  expect(opened[0].disposed).toBe(1);
});

it('losing the graphics device in photo mode goes back to the pause card, and photo mode waits for the new one', () => {
  const { s, hud } = pausedFlight();
  Object.assign(s, { recoverRenderer: () => new Promise(() => {}) });
  Object.assign(hud, { showMessage: () => {} });
  s.openPhoto();
  s.onContextLost();
  expect(opened[0].disposed).toBe(1);
  expect(s.photo).toBeNull();
  expect(hud.menuOpen).toBe(true);
  // Chosen again before the graphics are back: the card closes first, and must come back.
  hud.hidePauseMenu();
  s.openPhoto(); // it would draw with the renderer that is gone
  expect(opened.length).toBe(1);
  expect(hud.menuOpen).toBe(true);
});
