import { craterGridsForDate } from '../../world/frontline';
import { serve } from '../workerPool';
import type { CraterRequest } from './craterGridLoader';

// Builds the crater/freshness history grids for a date off the main thread.
serve(
  (r: CraterRequest) => {
    const g = craterGridsForDate(r.date);
    // Copies: the worker keeps nothing it needs, but transferring the cached
    // arrays would detach them if another request for the date arrives.
    return g && { grid: g[0].slice(), fresh: g[1].slice() };
  },
  (g) => (g ? [g.grid.buffer, g.fresh.buffer] : []),
);
