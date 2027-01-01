// A Playwright reporter that ends a run with how long it took and its slowest tests. In CI it is one GitHub notice per
// machine, so `gh run view <id>` shows whether the machines had equal work without reading six logs.

const SHOWN = 5;
const seconds = (ms) => `${Math.round(ms / 1000)} s`;
/** GitHub reads one line, in which these three are escaped. */
const escapeNotice = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

export default class SlowestTests {
  #tests = [];
  #run = 'This run';
  #github;
  #print;

  constructor({ github = !!process.env.GITHUB_ACTIONS, print = console.log } = {}) {
    this.#github = github;
    this.#print = print;
  }

  onBegin({ shard }) {
    if (shard) this.#run = `Machine ${shard.current} of ${shard.total}`;
  }

  onTestEnd(test, { duration, status }) {
    // The title's first two parts are the root and the browser.
    const name = test.titlePath().slice(2).join(' › ');
    if (status !== 'skipped') this.#tests.push({ name: status === 'passed' ? name : `${name} (${status})`, duration });
  }

  onEnd({ duration }) {
    if (this.#tests.length < 2) return;
    const slowest = this.#tests.toSorted((a, b) => b.duration - a.duration).slice(0, SHOWN);
    const text = [
      `${this.#run} took ${seconds(duration)} for ${this.#tests.length} tests. Slowest:`,
      ...slowest.map((t) => `${seconds(t.duration).padStart(7)}  ${t.name}`),
    ].join('\n');
    this.#print(this.#github ? `::notice title=Browser test times::${escapeNotice(text)}` : `\n${text}`);
  }
}
