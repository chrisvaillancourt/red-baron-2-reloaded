// Fly beside an enemy in your own browser and set off damage with the number keys, rather than
// waiting for it to happen in a fight. For looking at things by eye; nothing here is measured.
//
//   pnpm demo:damage [--plane bristol_f2b] [--enemy albatros_dv] [--graphics high] [--port 5174] [--no-open]
//   pnpm demo:damage --root ../another-checkout    the same scene with that checkout's code, to compare
//
// The browser keeps separate settings for this port, so nothing here touches your career.
// Reports of staged flights go to tools/dev/scratch/damage-demo/, not to playtests/inbox/.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const HERE = fileURLToPath(new URL('../../', import.meta.url));
const { values: o } = parseArgs({
  options: {
    plane: { type: 'string', default: 'bristol_f2b' },
    enemy: { type: 'string', default: 'albatros_dv' },
    graphics: { type: 'string', default: 'high' },
    port: { type: 'string', default: '5174' },
    root: { type: 'string', default: HERE },
    open: { type: 'boolean', default: true },
  },
  allowNegative: true,
});
const root = resolve(o.root);
process.env.RB2R_REPORTS_DIR = resolve(HERE, 'tools/dev/scratch/damage-demo/flight-reports');
process.chdir(root); // vite.config.ts asks git which build this is

const path = `/?${new URLSearchParams({ plane: o.plane, enemy: o.enemy, graphics: o.graphics })}`;
const server = await createServer({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  server: { port: Number(o.port), strictPort: true, hmr: false, open: o.open && path, fs: { allow: [root, HERE] } },
  plugins: [
    {
      name: 'damage-demo',
      transformIndexHtml: () => [
        { tag: 'script', attrs: { type: 'module', src: `/@fs${resolve(HERE, 'tools/playtest/damage-demo-page.js')}` }, injectTo: 'body' },
      ],
    },
  ],
});
await server.listen();
console.log(`Code from ${root}\n  http://localhost:${o.port}${path}\nCtrl-C stops it.`);
