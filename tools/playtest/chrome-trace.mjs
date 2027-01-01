// Records what every Chrome process was doing during a flight, and finds which threads were busy
// in a gap between frames. perf-check.mjs --trace uses it.
import { gunzipSync } from 'node:zlib';

const CATEGORIES = [
  'toplevel', // every task, on every thread of every Chrome process
  'devtools.timeline', // names the game function a task ran; garbage collections
  'v8',
  'disabled-by-default-v8.gc',
  'gpu',
  'gpu.angle',
  'disabled-by-default-gpu.service',
  'viz', // Chrome's own frame clock
  'blink.user_timing', // START_MARK
];
/** The page sets this mark at its first measured frame, so trace times can be counted from there. */
export const START_MARK = 'perf-check-start';

/** Start recording every Chrome process. `stop` returns gzipped JSON, which ui.perfetto.dev opens. */
export async function startTrace(browser) {
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    streamCompression: 'gzip',
    traceConfig: {
      recordMode: 'recordUntilFull',
      traceBufferSizeInKb: 1024 * 1024,
      includedCategories: CATEGORIES,
      excludedCategories: ['*'],
    },
  });
  return {
    async stop() {
      const complete = new Promise((r) => {
        cdp.once('Tracing.tracingComplete', r);
      });
      await cdp.send('Tracing.end');
      const { stream, dataLossOccurred } = await complete;
      const parts = [];
      for (let eof = false; !eof;) {
        const chunk = await cdp.send('IO.read', { handle: stream, size: 1 << 20 });
        parts.push(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
        eof = chunk.eof;
      }
      await cdp.detach();
      // A trace with holes would show an idle browser where there was none.
      if (dataLossOccurred) throw new Error('Chrome dropped part of the trace.');
      return Buffer.concat(parts);
    },
  };
}

/**
 * The events of a recording that busyThreads uses. Read a line at a time (Chrome writes one event a
 * line), because a minute at 120 Hz is longer than the longest string JavaScript allows.
 */
export function readTrace(gz) {
  const json = gunzipSync(gz);
  const events = [];
  for (let at = 0, end; at < json.length; at = end + 1) {
    end = json.indexOf(10, at);
    if (end < 0) end = json.length;
    const line = json.toString('utf8', at, end);
    if (!line.includes('"ph":"X"') && !line.includes('"ph":"M"') && !line.includes(START_MARK)) continue;
    events.push(JSON.parse(line.replace(/(,|\],"metadata":.*)$/, ''))); // the last event shares its line
  }
  if (!events.length) throw new Error('The recording has no events.');
  return events;
}

/**
 * What each thread did in the gap that ended `t` ms into the measurement and lasted `ms`, busiest
 * first. A thread that did nothing is left out. The gap starts with the frame before it, so that
 * frame's own few ms are always here: Chrome sat idle if every \`busyMs\` is far below \`usualMs\`.
 *   busyMs   ms of the gap spent inside tasks
 *   usualMs  the same thread's average over that long a stretch of the flight
 *   longest  the task that filled most of the gap. `cpuMs` far below `ms` means it was waiting (for
 *            the GPU, a lock, or a turn on the processor), not working.
 */
export function busyThreads(events, { t, ms }) {
  const start = events.find((e) => e.name === START_MARK)?.ts;
  if (start === undefined) throw new Error(`The trace has no ${START_MARK} mark.`);
  const to = start + t * 1000;
  const from = to - ms * 1000;
  const names = new Map();
  const threads = new Map();
  let end = start;
  for (const e of events) {
    if (e.ph === 'M' && e.name === 'process_name') names.set(e.pid, e.args.name);
    else if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}/${e.tid}`, e.args.name);
    else if (e.ph === 'X' && e.ts + e.dur >= start) {
      const key = `${e.pid}/${e.tid}`;
      if (!threads.has(key)) threads.set(key, { pid: e.pid, tasks: [] });
      threads.get(key).tasks.push(e);
      end = Math.max(end, e.ts + e.dur);
    }
  }
  if (end < to) throw new Error('The trace ends before the gap.');
  const inGap = (e) => Math.min(e.ts + e.dur, to) - Math.max(e.ts, from);
  const out = [];
  for (const [key, { pid, tasks }] of threads) {
    tasks.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
    const busy = busyTime(tasks, from, to);
    if (!busy) continue;
    const longest = tasks.reduce((a, b) => (inGap(b) > inGap(a) ? b : a)); // the outermost, being first
    // Whatever takes over half of that task can only be nested, so this reads from outside in.
    const inside = tasks.filter((e) => e.ts >= longest.ts && e.ts + e.dur <= longest.ts + longest.dur && e.dur > longest.dur / 2);
    out.push({
      thread: `${names.get(pid) ?? pid} ${names.get(key) ?? key}`,
      busyMs: round(busy / 1000),
      usualMs: round((busyTime(tasks, start, end) / (end - start)) * ms),
      longest: {
        at: round((longest.ts - start) / 1000),
        ms: round(longest.dur / 1000),
        cpuMs: longest.tdur === undefined ? null : round(longest.tdur / 1000),
        what: [...new Set(inside.map(describe))].join(' > '),
      },
    });
  }
  return out.sort((a, b) => b.busyMs - a.busyMs);
}

const round = (v) => Math.round(v * 10) / 10;

/** Time covered by `tasks` (sorted by start) between two moments, counting nested tasks once. */
function busyTime(tasks, from, to) {
  let sum = 0;
  let covered = from;
  for (const e of tasks) {
    if (e.ts >= to) break;
    const until = Math.min(e.ts + e.dur, to);
    if (until <= covered) continue;
    sum += until - Math.max(e.ts, covered);
    covered = until;
  }
  return sum;
}

/** An event's name, with the game function or the message it handled when the trace gives one. */
function describe(e) {
  const d = e.args?.data;
  if (d?.functionName || d?.url)
    return `${e.name} ${d.functionName || '(anonymous)'} ${(d.url ?? '').split('/').at(-1).split('?')[0]}:${d.lineNumber}`;
  const from = e.args?.src_func ?? e.args?.chrome_mojo_event_info?.mojo_interface_tag;
  return from ? `${e.name} (${from})` : e.name;
}
