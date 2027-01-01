/**
 * Runs one pure builder (terrain chunks, crater grids, tree cells, town tiles) in a few module
 * workers, or on the main thread when no worker is left. The caller keeps its own list of what it
 * wants and offers it every frame, most urgent first. The pool takes what it has room for, and every
 * job it takes ends exactly once, in `settle` or `skip`, so nobody waits for an answer that will never come.
 *
 * When a worker fails (its script won't load, or it crashes) it is terminated and not replaced, and its
 * jobs are settled with null for the caller to offer again. They go to the other workers or, once none
 * is left, are built inside `start` within a time budget. That is also how it works without `Worker`,
 * as in Node. When the builder throws, in a worker or here, it would throw again, so that one job is skipped.
 * Either way the pool reports it in the console and the game carries on.
 */

export interface PoolOptions<Job, Request extends { id: number }, Reply> {
  /** Names the pool in the console when a worker fails. */
  name: string;
  /** All started with the pool, not on the first job, so their scripts load in the meantime. */
  workers: number;
  /**
   * Requests one worker holds, counting the one it is on: enough to stay busy between frames, but few,
   * because what is most urgent can change while a request waits.
   */
  perWorker: number;
  /** How long each `start` may go on taking jobs on the main thread, ms. It always builds at least one. */
  budgetMs: number;
  /**
   * `() => new Worker(new URL('./x.ts', import.meta.url), { type: 'module' })`. Each caller writes it
   * out, because Vite finds the worker scripts to bundle by that exact form.
   */
  spawn: () => Worker;
  /** The job is taken: returns the message to build it from. */
  begin: (job: Job, id: number) => Request;
  /** The same build as in the worker script (see `serve`), for the main thread. */
  build: (request: Request) => Reply;
  /** The job is over. Null: it wasn't built, because its worker failed or it was abandoned. */
  settle: (job: Job, reply: Reply | null) => void;
  /** The job is over because its build threw. Do without it, and don't offer it again. */
  skip: (job: Job) => void;
}

type Answer<Reply> = { id: number; reply: Reply } | { id: number; error: unknown };

interface Lane<Job> {
  worker: Worker;
  /** Requests not answered yet, by id. An abandoned one is null and keeps its place: the worker will build it anyway. */
  jobs: Map<number, Job | null>;
}

export class WorkerPool<Job, Request extends { id: number }, Reply> {
  private readonly lanes = new Set<Lane<Job>>();
  private nextId = 1;
  private disposed = false;

  constructor(private readonly opts: PoolOptions<Job, Request, Reply>) {
    if (typeof Worker === 'undefined') return;
    try {
      for (let i = 0; i < opts.workers; i++) this.addLane(opts.spawn());
    } catch (error) {
      this.report('worker', error);
    }
  }

  private addLane(worker: Worker): void {
    const lane: Lane<Job> = { worker, jobs: new Map() };
    worker.onmessage = (e: MessageEvent<Answer<Reply>>) => {
      const job = lane.jobs.get(e.data.id) ?? null;
      lane.jobs.delete(e.data.id);
      if (job !== null) this.finish(job, e.data);
    };
    worker.onerror = worker.onmessageerror = (error: Event) => {
      error.preventDefault(); // Dealt with here: keep it from the window, which would show the fatal-error card.
      if (!this.lanes.delete(lane)) return;
      this.report('worker', error);
      worker.terminate();
      this.giveUp(lane);
    };
    this.lanes.add(lane);
  }

  private report(what: 'worker' | 'build', error: unknown): void {
    console.error(`${this.opts.name} ${what} error`, error);
  }

  private finish(job: Job, answer: Answer<Reply>): void {
    if ('error' in answer) {
      this.report('build', answer.error);
      this.opts.skip(job);
    } else this.opts.settle(job, answer.reply);
  }

  private giveUp(lane: Lane<Job>): void {
    for (const [id, job] of lane.jobs) {
      if (job === null) continue;
      lane.jobs.set(id, null);
      this.opts.settle(job, null);
    }
  }

  /** Jobs taken that haven't ended yet. */
  get inFlight(): number {
    let n = 0;
    for (const lane of this.lanes) for (const job of lane.jobs.values()) if (job !== null) n++;
    return n;
  }

  /**
   * Take jobs from the front of the list while there is room, and return how many. Call it once a frame.
   * Jobs built on the main thread have ended before it returns.
   */
  start(jobs: readonly Job[]): number {
    if (this.disposed) return 0;
    const { begin, build, perWorker, budgetMs } = this.opts;
    let taken = 0;
    if (this.lanes.size === 0) {
      const t0 = performance.now();
      while (taken < jobs.length && (taken === 0 || performance.now() - t0 < budgetMs)) {
        const job = jobs[taken++];
        this.finish(job, attempt(build, begin(job, this.nextId++)));
      }
      return taken;
    }
    for (const lane of this.lanes) {
      while (taken < jobs.length && lane.jobs.size < perWorker) {
        const job = jobs[taken++];
        const id = this.nextId++;
        lane.jobs.set(id, job);
        lane.worker.postMessage(begin(job, id));
      }
    }
    return taken;
  }

  /**
   * What is in flight is no longer wanted, as after a change of date: settle it with null and drop the
   * answers. It takes up room until they come.
   */
  abandon(): void {
    for (const lane of this.lanes) this.giveUp(lane);
  }

  /** Stop the workers and settle what they were on with null. Nothing starts after this. */
  dispose(): void {
    this.disposed = true;
    for (const lane of this.lanes) lane.worker.terminate();
    this.abandon();
    this.lanes.clear();
  }
}

function attempt<Request extends { id: number }, Reply>(build: (request: Request) => Reply, request: Request): Answer<Reply> {
  try {
    return { id: request.id, reply: build(request) };
  } catch (error) {
    return { id: request.id, error };
  }
}

/**
 * The worker's end of a pool, called once by its script. `buffers` lists the memory of a reply that is
 * handed over rather than copied; the worker can't use it afterwards.
 */
export function serve<Request extends { id: number }, Reply>(
  build: (request: Request) => Reply,
  buffers: (reply: Reply) => Transferable[],
): void {
  // Typed minimally to avoid pulling the WebWorker lib (conflicts with DOM lib).
  const scope = self as unknown as {
    onmessage: ((e: MessageEvent<Request>) => void) | null;
    postMessage(message: Answer<Reply>, transfer: Transferable[]): void;
  };
  scope.onmessage = (e) => {
    const answer = attempt(build, e.data);
    scope.postMessage(answer, 'reply' in answer ? buffers(answer.reply) : []);
  };
}
