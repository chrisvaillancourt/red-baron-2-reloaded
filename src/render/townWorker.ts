import { buildTownTile, type InstanceSet, type TownTileRequest } from './townTiles';
import { serve } from './workerPool';

serve(
  (r: TownTileRequest) => buildTownTile(r.cx, r.cz, r.date, r.buildingDistance),
  (tile) => Object.values(tile).flatMap((s: InstanceSet) => (s.c ? [s.m.buffer, s.c.buffer] : [s.m.buffer])),
);
