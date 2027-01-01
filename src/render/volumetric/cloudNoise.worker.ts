/** Builds the cloud noise volumes off the main thread (cloudNoise.ts). One request, one reply. */
import { buildCloudNoise } from './cloudNoise';

self.onmessage = () => {
  const n = buildCloudNoise();
  (self as unknown as Worker).postMessage(n, [n.shape.buffer, n.detail.buffer]);
};
