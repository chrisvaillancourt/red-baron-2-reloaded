export interface GraphicsDevices {
  live: number;
  ever: number;
  webgl: { live: number; ever: number };
  webgpu: { live: number; ever: number };
}
export interface GraphicsSnapshot {
  devices: GraphicsDevices;
  shadersBuilt: number;
  gpuBytes: number;
}
/** Installed on the page as `window.__graphics` by `graphicsProbe`. */
export interface GraphicsProbe {
  devices(): GraphicsDevices;
  shadersBuilt(): number;
  take(): string[];
  takeEach(): { name: string; blocking: boolean }[];
  gpuBytes(): number;
  snapshot(): GraphicsSnapshot;
}
export function graphicsProbe(options?: { scope?: object }): void;
