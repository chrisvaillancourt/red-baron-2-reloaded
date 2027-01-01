import { describe, expect, it } from 'vitest';
import { live } from './live';

describe('live', () => {
  function recorder() {
    const written: unknown[][] = [];
    const set = live((name: string | undefined, count?: number) => {
      written.push([name, count]);
    });
    return { written, set };
  }

  it('writes the first value whatever it is, then only changes', () => {
    const { written, set } = recorder();
    set(undefined);
    set(undefined);
    set('Lewis');
    set('Lewis');
    set(undefined);
    expect(written.map(([name]) => name)).toEqual([undefined, 'Lewis', undefined]);
  });

  it('writes when any one of several values changes', () => {
    const { written, set } = recorder();
    set('Lewis', 97);
    set('Lewis', 97);
    set('Lewis', 96);
    set('Vickers', 96);
    expect(written).toEqual([
      ['Lewis', 97],
      ['Lewis', 96],
      ['Vickers', 96],
    ]);
  });

  it('does not take NaN for a change', () => {
    const { written, set } = recorder();
    set('Lewis', NaN);
    set('Lewis', NaN);
    expect(written).toHaveLength(1);
  });

  it('keeps each value’s memory to itself', () => {
    const [a, b] = [recorder(), recorder()];
    a.set('Lewis', 97);
    b.set('Lewis', 97);
    expect([a.written.length, b.written.length]).toEqual([1, 1]);
  });
});
