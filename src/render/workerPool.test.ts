/** The pool's own promises. What the terrain, trees, towns and crater grids ask of it is in workerStreaming.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PoolOptions, WorkerPool } from './workerPool';

interface Doubling {
  id: number;
  n: number;
}

class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage!: (e: { data: { id: number; reply: number } | { id: number; error: unknown } }) => void;
  onerror!: (e: unknown) => void;
  onmessageerror!: (e: unknown) => void;
  readonly inbox: Doubling[] = [];
  terminated = false;
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage(r: Doubling): void {
    this.inbox.push(r);
  }
  terminate(): void {
    this.terminated = true;
  }
  answer(r = this.inbox.shift()!): void {
    this.onmessage({ data: { id: r.id, reply: r.n * 2 } });
  }
  refuse(): void {
    this.onmessage({ data: { id: this.inbox.shift()!.id, error: new Error('odd') } });
  }
}

/** A pool that doubles numbers, and a record of how each job ended. */
function doubler(opts: Partial<PoolOptions<number, Doubling, number>> = {}) {
  const settled: [number, number | null][] = [];
  const skipped: number[] = [];
  const pool = new WorkerPool<number, Doubling, number>({
    name: 'doubling',
    workers: 2,
    perWorker: 2,
    budgetMs: 5,
    spawn: () => new FakeWorker() as unknown as Worker,
    begin: (n, id) => ({ id, n }),
    build: (r) => r.n * 2,
    settle: (job, reply) => settled.push([job, reply]),
    skip: (job) => skipped.push(job),
    ...opts,
  });
  return { pool, settled, skipped };
}

beforeEach(() => {
  FakeWorker.made = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('WorkerPool with workers', () => {
  it('takes jobs from the front, filling one worker after the other, and settles them with the replies', () => {
    const { pool, settled } = doubler();
    expect(pool.start([10, 11, 12, 13, 14])).toBe(4);
    const [a, b] = FakeWorker.made;
    expect([a, b].map((w) => w.inbox.map((r) => r.n))).toEqual([
      [10, 11],
      [12, 13],
    ]);
    expect(pool.start([14])).toBe(0);
    b.answer();
    a.answer();
    expect(settled).toEqual([
      [12, 24],
      [10, 20],
    ]);
    expect(pool.inFlight).toBe(2);
    expect(pool.start([14, 15, 16])).toBe(2);
  });

  it.each(['onerror', 'onmessageerror'] as const)('gives up the jobs of a worker that reports %s, once', (event) => {
    const { pool, settled } = doubler();
    pool.start([1, 2, 3, 4]);
    const [a, b] = FakeWorker.made;
    const late = a.inbox[0];
    a[event](new Event('error'));
    expect(a.terminated).toBe(true);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([
      [1, null],
      [2, null],
    ]);
    // Whatever was already on its way from it changes nothing.
    a.onerror(new Event('error'));
    a.answer(late);
    expect(settled).toHaveLength(2);
    expect(b.terminated).toBe(false);
    b.answer();
    expect(pool.start([1, 2])).toBe(1);
    expect(b.inbox.map((r) => r.n)).toEqual([4, 1]);
  });

  it('keeps a worker error from the window, where it would be fatal', () => {
    doubler();
    // The browser goes on to the window's error handler unless this is prevented.
    const error = new Event('error', { cancelable: true });
    FakeWorker.made[0].onerror(error);
    expect(error.defaultPrevented).toBe(true);
  });

  it('skips a job whose build threw in the worker, and keeps the worker', () => {
    const { pool, settled, skipped } = doubler({ workers: 1 });
    pool.start([1, 2]);
    const [worker] = FakeWorker.made;
    worker.refuse();
    worker.answer();
    expect([skipped, settled]).toEqual([[1], [[2, 4]]]);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(worker.terminated).toBe(false);
    expect(pool.start([3])).toBe(1);
  });

  it('settles abandoned jobs at once and drops their replies, which take up room until they come', () => {
    const { pool, settled } = doubler({ workers: 1 });
    pool.start([1, 2]);
    pool.abandon();
    expect(settled).toEqual([
      [1, null],
      [2, null],
    ]);
    expect(pool.inFlight).toBe(0);
    expect(pool.start([3])).toBe(0);
    FakeWorker.made[0].answer();
    expect(settled).toHaveLength(2);
    expect(pool.start([3])).toBe(1);
  });

  it('settles everything when disposed and starts nothing more', () => {
    const { pool, settled } = doubler();
    pool.start([1, 2, 3]);
    pool.dispose();
    expect(settled).toEqual([
      [1, null],
      [2, null],
      [3, null],
    ]);
    expect(FakeWorker.made.every((w) => w.terminated)).toBe(true);
    expect(pool.start([4])).toBe(0);
    expect(settled).toHaveLength(3);
  });
});

describe('WorkerPool without workers', () => {
  it('builds at least one job a call, and more until the budget is spent', () => {
    vi.stubGlobal('Worker', undefined);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const build = (ms: number) => (r: Doubling) => ((clock += ms), r.n * 2);
    const quick = doubler({ build: build(2) });
    expect(quick.pool.start([1, 2, 3, 4, 5])).toBe(3); // 5 ms are up during the third.
    expect(quick.settled).toEqual([
      [1, 2],
      [2, 4],
      [3, 6],
    ]);
    const slow = doubler({ build: build(80), budgetMs: 0 });
    expect(slow.pool.start([1, 2])).toBe(1);
    expect(slow.pool.start([])).toBe(0);
    expect(slow.pool.inFlight).toBe(0);
  });

  it('takes over when workers cannot be made, or when the last one has failed', () => {
    const none = doubler({
      spawn: () => {
        throw new Error('Blocked by policy');
      },
    });
    expect(none.pool.start([1])).toBe(1);
    expect(none.settled).toEqual([[1, 2]]);
    const lost = doubler({ workers: 1 });
    lost.pool.start([1]);
    FakeWorker.made[0].onerror(new Event('error'));
    expect(lost.pool.start([1])).toBe(1);
    expect(lost.settled).toEqual([
      [1, null],
      [1, 2],
    ]);
  });

  it('skips a job whose build throws and goes on with the next', () => {
    const { pool, settled, skipped } = doubler({
      workers: 0,
      budgetMs: Infinity,
      build: ({ n }) => {
        if (n === 2) throw new Error('odd');
        return n * 2;
      },
    });
    expect(pool.start([1, 2, 3])).toBe(3);
    expect([skipped, settled]).toEqual([
      [2],
      [
        [1, 2],
        [3, 6],
      ],
    ]);
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});
