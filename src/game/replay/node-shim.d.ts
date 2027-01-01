// Minimal Node typings for the replay tests (the project has no @types/node).
declare module 'node:v8' {
  /** Collects the garbage collections between start() and stop(). */
  export class GCProfiler {
    start(): void;
    stop(): { statistics: { gcType: string }[] } | undefined;
  }
}

// For tests/e2e/replay.spec.ts, which keeps the pictures it saves.
declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: Uint8Array): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
}
