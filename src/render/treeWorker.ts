import { buildTreeCell, type TreeCellRequest } from './treeCells';
import { serve } from './workerPool';

serve(
  (r: TreeCellRequest) => buildTreeCell(r.ix, r.iz, r.date, r.season, r.density),
  (cell) => cell.kinds.flatMap((k) => [k.m.buffer, k.c.buffer]),
);
