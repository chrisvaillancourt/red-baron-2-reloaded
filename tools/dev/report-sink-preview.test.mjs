import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { preview } from 'vite';

const ROOT = resolve(import.meta.dirname, '../..');

test('a built game served by vite preview saves the flight reports it is sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb2r-sink-'));
  const before = process.env.RB2R_REPORTS_DIR;
  process.env.RB2R_REPORTS_DIR = join(dir, 'inbox'); // read when the config loads
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist/index.html'), '<p>built</p>');
  let server;
  try {
    server = await preview({
      root: ROOT,
      logLevel: 'silent',
      build: { outDir: join(dir, 'dist') },
      preview: { port: 0, host: '127.0.0.1' },
    });
    const url = `http://127.0.0.1:${server.httpServer.address().port}/__rb2r/flight-report`;
    const report = readFileSync(join(ROOT, 'playtests/example-report.json'), 'utf8');
    const ok = await fetch(url, { method: 'POST', body: report });
    assert.equal(ok.status, 200);
    const { file } = await ok.json();
    assert.deepEqual(readdirSync(join(dir, 'inbox')), [file]);
    assert.equal(JSON.parse(readFileSync(join(dir, 'inbox', file), 'utf8')).createdAt, JSON.parse(report).createdAt);
    assert.equal((await fetch(url, { method: 'POST', body: '{"not":"a report"}' })).status, 400);
    assert.equal(readdirSync(join(dir, 'inbox')).length, 1);
  } finally {
    await server?.close();
    if (before === undefined) delete process.env.RB2R_REPORTS_DIR;
    else process.env.RB2R_REPORTS_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
