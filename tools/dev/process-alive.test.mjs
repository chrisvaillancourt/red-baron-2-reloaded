import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { processAlive } from './process-alive.mjs';

test('a running process is alive and a zombie or missing one is not', async (t) => {
  // The shell starts a short child, then becomes `sleep`, which never reaps it: a zombie.
  const parent = spawn('sh', ['-c', 'sleep 0.1 & echo $!; exec sleep 30'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => parent.kill('SIGKILL'));
  const [line] = await once(parent.stdout, 'data');
  const child = Number(String(line).trim());
  assert.equal(processAlive(parent.pid), true);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.doesNotThrow(() => process.kill(child, 0), 'the child is still in the process table');
  assert.equal(processAlive(child), false);

  parent.kill('SIGKILL');
  await once(parent, 'exit');
  assert.equal(processAlive(parent.pid), false);
});
