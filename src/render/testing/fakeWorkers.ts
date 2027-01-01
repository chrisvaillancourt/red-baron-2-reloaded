/**
 * Stands in for `Worker` in Node tests. A fake runs the real script it is given, loaded apart from
 * the page's modules as in a browser, but answers only when the test says so: the test decides what
 * is still in flight, and which worker fails.
 */
import { vi } from 'vitest';

type OnMessage = ((e: MessageEvent) => void) | null;
type PostMessage = (message: unknown, transfer: Transferable[]) => void;

const SCRIPTS: Record<string, () => Promise<unknown>> = {
  'chunkWorker.ts': () => import('../terrain/chunkWorker'),
  'craterWorker.ts': () => import('../terrain/craterWorker'),
  'treeWorker.ts': () => import('../treeWorker'),
  'townWorker.ts': () => import('../townWorker'),
};

export interface FakeWorker<Request> {
  readonly script: string;
  /** Requests not answered yet, oldest first. */
  readonly inbox: Request[];
  readonly terminated: boolean;
  /** Answer the oldest `n` requests (default all), or report the error if the script throws. Not after it failed or was terminated. */
  answer(n?: number): void;
  /**
   * Report an error to the page, once, as for a script that won't load, and never answer again. False if the
   * page left it to the window's error handler, which shows the fatal-error card.
   */
  fail(): boolean;
}

/** Replace the global `Worker` until `vi.unstubAllGlobals()`. Returns the workers made since, which grows. */
export async function installFakeWorkers<Request>(): Promise<FakeWorker<Request>[]> {
  const scopes = new Map<string, { onmessage: OnMessage; postMessage: PostMessage }>();
  for (const [script, load] of Object.entries(SCRIPTS)) {
    const scope = { onmessage: null, postMessage: () => {} };
    vi.stubGlobal('self', scope);
    vi.resetModules();
    await load();
    scopes.set(script, scope);
  }
  vi.unstubAllGlobals();

  const workers: FakeWorker<Request>[] = [];
  vi.stubGlobal(
    'Worker',
    class implements FakeWorker<Request> {
      onmessage: OnMessage = null;
      onerror: ((e: Event) => void) | null = null;
      readonly script: string;
      readonly inbox: Request[] = [];
      terminated = false;
      private failed = false;

      constructor(url: URL) {
        this.script = url.pathname.split('/').pop()!;
        if (!scopes.has(this.script)) throw new Error(`No worker script ${this.script}`);
        workers.push(this);
      }

      postMessage(message: Request): void {
        this.inbox.push(structuredClone(message));
      }

      terminate(): void {
        this.terminated = true;
      }

      answer(n = this.inbox.length): void {
        const scope = scopes.get(this.script)!;
        for (; n > 0 && this.inbox.length && !this.failed && !this.terminated; n--) {
          const replies: unknown[] = [];
          let notSent: unknown;
          scope.postMessage = (data, transfer) => {
            try {
              // As between threads: a buffer handed over is gone, and handing it over twice throws.
              replies.push(structuredClone(data, { transfer }));
            } catch (error) {
              throw (notSent = error);
            }
          };
          try {
            scope.onmessage!({ data: this.inbox.shift() } as MessageEvent);
          } catch {
            this.report();
          }
          if (notSent) throw notSent; // A bug in the script, which the page would hide by building it again.
          for (const data of replies) this.onmessage?.({ data } as MessageEvent);
        }
      }

      fail(): boolean {
        if (this.failed) return true;
        this.failed = true;
        return this.report();
      }

      private report(): boolean {
        const error = new Event('error', { cancelable: true });
        this.onerror?.(error);
        return error.defaultPrevented;
      }
    },
  );
  return workers;
}
