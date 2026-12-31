import { serve } from '../workerPool';
import { buildChunk, type ChunkRequest } from './chunkBuilder';

serve(
  (r: ChunkRequest) => buildChunk(r),
  (d) => [d.positions.buffer, d.normals.buffer, d.land.buffer, d.front.buffer],
);
