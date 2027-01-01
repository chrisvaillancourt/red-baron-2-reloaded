// What is outdated or vulnerable (DECISIONS D-131, D-132). Installs nothing and changes nothing.
//
//   pnpm exec node tools/dev/dependency-report.mjs [report.md]
//
// Prints the report, or writes it to the file. In GitHub Actions it also sets the output `urgent`: known
// vulnerabilities in tools that GitHub sends no alert for, or empty. Any failed lookup exits 1, so a report
// is never silently incomplete. Uses the `gh` CLI, and so GH_TOKEN in CI.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HOW =
  'https://github.com/chrisvaillancourt/red-baron-2-reloaded/blob/main/DECISIONS.md#d-131--dependencies-are-updated-monthly-by-hand-on-a-reminder';

/** True when version `a` is newer than `b`. */
export function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/** The actions a workflow uses, by name and version. They are pinned by commit, so the version is in a comment. */
export function actionsIn(yaml) {
  const found = new Map();
  for (const [, name, comment] of yaml.matchAll(/^\s*(?:-\s*)?uses:\s*["']?([\w.-]+\/[\w.-]+)[^\s@]*@\S+(.*)$/gm)) {
    const version = /#\s*v?(\d+(?:\.\d+)*)/.exec(comment)?.[1];
    if (!version) throw new Error(`${name} has no version comment, so its advisories can't be looked up.`);
    found.set(`${name}@${version}`, { name, version });
  }
  return [...found.values()];
}

/** The newest Node LTS, and the security releases of our own major version that are newer than `now`. */
export function nodeStatus(index, now) {
  const releases = index.map((r) => ({ ...r, version: r.version.replace(/^v/, '') }));
  const latest = releases
    .filter((r) => r.lts)
    .map((r) => r.version)
    .reduce((a, b) => (isNewer(b, a) ? b : a));
  const security = releases
    .filter((r) => r.security && r.version.split('.')[0] === now.split('.')[0] && isNewer(r.version, now))
    .map((r) => r.version);
  return { latest, security };
}

/** The newest long-term support entry of an endoflife.date product that is already out. */
export function newestLts(cycles, today) {
  return cycles.filter((c) => c.lts === true && c.releaseDate <= today).reduce((a, b) => (isNewer(b.cycle, a.cycle) ? b : a));
}

/** GitHub's advisories for one tool as report findings. It also returns withdrawn ones, which don't count. */
export function findingsIn(advisories, name) {
  return advisories.filter((a) => !a.withdrawn_at).map((a) => ({ name, id: a.ghsa_id, url: a.html_url }));
}

/** `rows` are { name, now, latest }; `findings` are { name, id, url } for tools without GitHub alerts. */
export function buildReport({ rows, packageAdvisories, findings }) {
  const behind = rows.filter((r) => r.now !== r.latest);
  const lines = behind.length
    ? ['| | Now | Latest |', '|---|---|---|', ...behind.map((r) => `| ${r.name} | ${r.now} | ${r.latest} |`)]
    : ['Nothing is outdated.'];
  lines.push('', `Known vulnerabilities in packages: ${packageAdvisories}.`);
  if (findings.length) {
    lines.push('', '**Known vulnerabilities in tools that GitHub sends no alert for:**', '');
    lines.push(...findings.map((f) => `- ${f.name}: [${f.id}](${f.url})`));
  }
  lines.push('', `How to do the update: [D-131](${HOW}).`);
  return { markdown: `${lines.join('\n')}\n`, urgent: findings.map((f) => `${f.name} (${f.id})`).join(', ') };
}

const read = (path) => readFileSync(join(ROOT, path), 'utf8');

/** pnpm exits 1 for a finding and for a failure; a failure prints {"error": …}. */
function pnpmJson(...args) {
  const r = spawnSync('pnpm', [...args, '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let out;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    /* reported below */
  }
  if (!out || out.error) throw new Error(`pnpm ${args[0]} failed: ${out?.error?.message ?? r.stderr ?? r.error}`);
  return out;
}

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

function advisories(ecosystem, name, version) {
  const query = new URLSearchParams({ ecosystem, affects: `${name}@${version}` });
  const found = JSON.parse(execFileSync('gh', ['api', `/advisories?${query}`], { encoding: 'utf8' }));
  return findingsIn(found, `${name} ${version}`);
}

async function main() {
  const pkg = JSON.parse(read('package.json'));
  const workflows = readdirSync(join(ROOT, '.github/workflows'))
    .map((f) => read(`.github/workflows/${f}`))
    .join('\n');
  const today = new Date().toISOString().slice(0, 10);

  const nodeNow = pkg.devEngines.runtime.version;
  const pnpmNow = pkg.packageManager.replace('pnpm@', '');
  const node = nodeStatus(await getJson('https://nodejs.org/dist/index.json'), nodeNow);
  const blender = newestLts(await getJson('https://endoflife.date/api/blender.json'), today);
  const ubuntu = newestLts(await getJson('https://endoflife.date/api/ubuntu.json'), today);
  const runners = new Set([...workflows.matchAll(/runs-on:\s*ubuntu-(\S+)/g)].map((m) => m[1]));
  if (!runners.size) throw new Error('No ubuntu runner found in .github/workflows.');

  const rows = [
    ...Object.entries(pnpmJson('outdated')).map(([name, v]) => ({ name, now: v.current, latest: v.latest })),
    { name: 'Node', now: nodeNow, latest: node.latest },
    { name: 'pnpm', now: pnpmNow, latest: (await getJson('https://registry.npmjs.org/pnpm/latest')).version },
    { name: 'Blender', now: read('tools/blender/VERSION').trim(), latest: blender.latest },
    ...[...runners].map((now) => ({ name: 'Ubuntu in CI', now, latest: ubuntu.cycle })),
  ];
  const findings = [
    ...actionsIn(workflows).flatMap((a) => advisories('actions', a.name, a.version)),
    ...advisories('npm', 'pnpm', pnpmNow),
    ...node.security.map((v) => ({ name: 'Node', id: `security release ${v}`, url: `https://nodejs.org/en/blog/release/v${v}` })),
  ];
  const packageAdvisories = Object.values(pnpmJson('audit').metadata.vulnerabilities).reduce((a, b) => a + b, 0);

  const { markdown, urgent } = buildReport({ rows, packageAdvisories, findings });
  if (process.argv[2]) writeFileSync(process.argv[2], markdown);
  else process.stdout.write(markdown);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `urgent=${urgent}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`dependency-report: ${e.message}`);
    process.exit(1);
  });
}
