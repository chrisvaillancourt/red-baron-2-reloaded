/**
 * Keeps the main thread's crater-history grids (src/world/frontline) built
 * off-thread. Main-thread consumers (effects' landUseAt on bullet impacts)
 * would otherwise build a date's grid synchronously (~0.5 s) the first time
 * they query it, mid-combat. The renderer requests the grid for every date it
 * is given and `whenReady()` waits for it behind the loading screen.
 */
import { hasCraterGrids, installCraterGrids } from '../../world/frontline';
import { WorkerPool } from '../workerPool';

export interface CraterRequest {
  id: number;
  date: string;
}

export interface CraterGrids {
  grid: Float32Array;
  fresh: Float32Array;
}

type GridPool = WorkerPool<string, CraterRequest, CraterGrids | null>;

export class CraterGridLoader {
  /** Started for the first date that needs it. */
  private pool: GridPool | null = null;
  private readonly waiting = new Map<string, (() => void)[]>();
  private current: Promise<void> = Promise.resolve();

  /** Request `date`'s grids; resolves when queries on the main thread are cheap. */
  ensure(date: string): Promise<void> {
    if (hasCraterGrids(date)) return (this.current = Promise.resolve());
    const p = new Promise<void>((resolve) => {
      const list = this.waiting.get(date);
      if (list) {
        list.push(resolve);
        return;
      }
      this.waiting.set(date, [resolve]);
      this.pool ??= this.createPool();
      this.pool.start([date]);
    });
    this.current = p;
    return p;
  }

  /** The most recent request (for whenReady). */
  whenReady(): Promise<void> {
    return this.current;
  }

  dispose(): void {
    this.pool?.dispose();
    this.pool = null;
  }

  private createPool(): GridPool {
    return new WorkerPool<string, CraterRequest, CraterGrids | null>({
      name: 'crater grid',
      workers: 1,
      perWorker: Infinity, // A date is offered only once, so it must be taken.
      budgetMs: 0,
      spawn: () => new Worker(new URL('./craterWorker.ts', import.meta.url), { type: 'module' }),
      begin: (date, id) => ({ id, date }),
      // Without a worker (Node, or it failed), leave the grids to the first query: never block loading.
      build: () => null,
      settle: (date, grids) => {
        if (grids) installCraterGrids(date, grids.grid, grids.fresh);
        this.stopWaiting(date);
      },
      skip: (date) => this.stopWaiting(date),
    });
  }

  private stopWaiting(date: string): void {
    this.waiting.get(date)?.forEach((r) => r());
    this.waiting.delete(date);
  }
}
