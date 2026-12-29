import { spawnSync } from 'node:child_process';

/**
 * True while the process is still running. A killed child stays in the process table as a
 * zombie until its parent reaps it, and in a container PID 1 can take over a second, so
 * `process.kill(pid, 0)` alone reports a dead process as alive.
 */
export function processAlive(pid) {
  const stat = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  if (stat.error) throw stat.error;
  const state = stat.stdout.trim();
  return state !== '' && !state.startsWith('Z');
}
