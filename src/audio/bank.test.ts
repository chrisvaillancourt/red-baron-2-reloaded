import { describe, expect, it } from 'vitest';
import { SoundBank, type SoundId } from './bank';

/** Just enough of a BaseAudioContext to count the buffers rendered. */
function countingContext() {
  const made: number[] = [];
  const ctx = {
    sampleRate: 8000, // low: this checks what is rendered, not how it sounds
    createBuffer: (channels: number, length: number) => {
      made.push(length);
      return { numberOfChannels: channels, length, copyToChannel: () => {} };
    },
  } as unknown as BaseAudioContext;
  return { ctx, made };
}

describe('SoundBank', () => {
  it('renders every flight sound ahead of time, so none is made during a flight', async () => {
    const { ctx, made } = countingContext();
    const bank = new SoundBank(ctx);
    await bank.warmFlight();
    const warmed = made.length;
    expect(warmed).toBeGreaterThan(30); // several sounds have variants
    const flight: SoundId[] = [
      'gun:vickers',
      'gun:spandau',
      'gun:lewis',
      'gun:parabellum',
      'gun:hotchkiss',
      'hit:fabric',
      'hit:wood',
      'hit:metal',
      'whizz',
      'flak',
      'explosion',
      'explosion-small',
      'whoomph',
      'crash',
      'jam',
      'hammer',
      'latch',
      'dryclick',
      'scrape',
      'bomb-release',
      'bomb-whistle',
      'bomb-burst',
    ];
    for (const id of flight) bank.get(id);
    for (const kind of ['rotary9', 'inline6', 'v8', 'v12'] as const) bank.engine(kind);
    for (const kind of ['white', 'pink', 'brown'] as const) bank.noise(kind);
    bank.fire();
    expect(made.length).toBe(warmed);
    // Control: a sound outside the flight set is still made on demand.
    bank.get('ui:stamp');
    expect(made.length).toBe(warmed + 1);
  });
});
