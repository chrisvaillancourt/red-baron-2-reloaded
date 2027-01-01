import { buildHedgeCell, type HedgeCellRequest } from './hedgeCells';
import { serve } from './workerPool';

serve(
  (r: HedgeCellRequest) => buildHedgeCell(r.ix, r.iz, r.date, r.season),
  (cell) => cell.kinds.flatMap((k) => [k.m.buffer, k.c.buffer]),
);
