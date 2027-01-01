// Minimal Node typings for the replay tests (the project has no @types/node).
declare module 'node:v8' {
  /** Collects the garbage collections between start() and stop(). */
  export class GCProfiler {
    start(): void;
    stop(): { statistics: { gcType: string }[] } | undefined;
  }
}
