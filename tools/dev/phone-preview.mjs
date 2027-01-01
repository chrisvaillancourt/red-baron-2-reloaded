// Serve the production build to a phone on the same network, over HTTPS.
//
//   pnpm preview:phone [--port 5190] [--no-build]
//
// Browsers offer WebGPU only to pages from a secure address, so a phone that opens http://<this Mac>:4173 gets the
// WebGL 2 fallback and says nothing about it. This makes a certificate for the Mac's own addresses (kept in the
// git-ignored .vite/phone/, good for 30 days) and serves dist/ with it. The phone warns that it doesn't know the
// certificate: in Safari choose "Show Details", then "visit this website".
//
// Each flight report is saved to this checkout's playtests/inbox/ when the combat report opens, as under `pnpm dev`.
//
// It listens on the whole local network until you press Control-C.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build, preview } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CERT_DAYS = 30;

const { values: o } = parseArgs({ options: { port: { type: 'string', default: '5190' }, 'no-build': { type: 'boolean' } } });

const addresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
if (!addresses.length) {
  console.error('This computer has no address on a local network, so no phone can reach it.');
  process.exit(2);
}

/** A certificate for today's addresses: made again when they change or it is about to run out. */
function certificate() {
  const dir = resolve(ROOT, '.vite/phone', addresses.join('_'));
  const key = resolve(dir, 'key.pem');
  const cert = resolve(dir, 'cert.pem');
  const ageDays = existsSync(cert) ? (Date.now() - statSync(cert).mtimeMs) / 86_400_000 : Infinity;
  if (ageDays > CERT_DAYS - 1 || !existsSync(key)) {
    mkdirSync(dir, { recursive: true });
    const names = ['DNS:localhost', 'IP:127.0.0.1', ...addresses.map((a) => `IP:${a}`)].join(',');
    const args = `req -x509 -newkey rsa:2048 -nodes -days ${CERT_DAYS} -subj /CN=rb2r-phone-preview -addext extendedKeyUsage=serverAuth`;
    execFileSync('openssl', [...args.split(' '), '-addext', `subjectAltName=${names}`, '-keyout', key, '-out', cert], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  }
  return { key, cert };
}

process.env.VITE_REPORT_SINK = '1'; // the debrief of this build sends its reports here (src/ui/screens/debrief.ts)
if (!o['no-build']) await build({ root: ROOT, logLevel: 'warn' });
const https = certificate();
const server = await preview({
  root: ROOT,
  logLevel: 'warn',
  preview: { host: '0.0.0.0', port: Number(o.port), strictPort: true, https },
});
console.log('Open one of these in Safari on the phone, on the same Wi-Fi. At the warning: Show Details, then "visit this website".\n');
for (const a of addresses) console.log(`  https://${a}:${o.port}/                  the game: WebGPU where the phone has it`);
for (const a of addresses) console.log(`  https://${a}:${o.port}/?renderer=webgl   the same build on the WebGL 2 fallback`);
console.log('\nEach flight report (renderer, frame rate) is saved to playtests/inbox/. Control-C stops the server.');
process.on('SIGINT', () => void server.close().then(() => process.exit(0)));
process.on('SIGTERM', () => void server.close().then(() => process.exit(0)));
