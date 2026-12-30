#!/usr/bin/env node
/**
 * Flies the same cases in the TypeScript flight model and in the Blood port, and compares every
 * sampled value bit for bit. Run from anywhere in the repo:
 *
 *   pnpm exec node native/trial/compare.mjs                  the comparison
 *   pnpm exec node native/trial/compare.mjs --builds         also: other CPU, unoptimised, WebAssembly
 *   pnpm exec node native/trial/compare.mjs --plant-errors   also: breaks the port in a dozen ways, one
 *                                                            at a time; the flights must notice each
 *
 * Exit 0 = passed, 1 = the versions differ or an error went unnoticed, 2 = could not run.
 * Needs the Blood version pinned in native/workspace.blood on PATH, or its path in BLOOD_BIN;
 * see native/README.md. Writes only to tools/dev/scratch/blood-trial/.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { requireCoverage } from '../../tools/dev/scenarios/coverage.mjs';

const TRIAL = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(TRIAL, '../..');
const OUT = join(ROOT, 'tools/dev/scratch/blood-trial');
const BLOOD = process.env.BLOOD_BIN ?? 'blood';
const HZ = 120;
/** One sample every this many steps. */
const EVERY = 12;

/**
 * The trace hash measured on Linux x86-64. It holds only for this Blood version and these inputs.
 * After changing either, get a PASS on Linux and copy the new values from its output.
 */
const RECORDED = { version: '0.0.27', inputs: 'ee6c325af794694a', trace: '716f11e4cf6b8c53' };

const COEFFICIENTS = ['cd0', 'propDesignV', 'lapseN', 'alphaTrim', 'vBestClimbSL', 'timeTo3000Min', 'ceilingM', 'alphaStall', 'inertiaPitch', 'inertiaYaw', 'inertiaRoll', 'vStallSL', 'yawAuthority', 'gear.cgHeight', 'gear.tailY'];
const FIELDS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'qx', 'qy', 'qz', 'qw', 'wx', 'wy', 'wz', 'airspeed', 'heightAboveGround', 'aoa', 'sideslip', 'gLoad', 'engineRpm', 'fuelL', 'powerFrac', 'overstress', 'flags'];
/** Bits of the `flags` field, in both traces. */
const FLAGS = { onGround: 1, stalled: 2, spinning: 4, crashed: 8, brokenUp: 16, outcomeCrashed: 32, outcomeDitched: 64, lostTail: 128, lostLeftWing: 256, lostRightWing: 512 };

/** Mistakes `--plant-errors` makes in the port. Each names a rule the flights must exercise. */
const PLANTED = [
  ['yaw term off by a millionth', 'co.adverse_yaw * qd * roll_in\n', 'co.adverse_yaw * qd * roll_in * 1.000001\n'],
  ['landing sink limit, relaxed', 'if relaxed { 7.0 } else if authentic', 'if relaxed { 9.0 } else if authentic'],
  ['landing sink limit, authentic', '{ 3.8 } else { 4.8 }', '{ 4.3 } else { 4.8 }'],
  ['landing sink limit, standard', '{ 3.8 } else { 4.8 }', '{ 3.8 } else { 5.5 }'],
  ['wheel speed limit', 'fmax(48.0, co.v_stall * 2.3)', 'fmax(480.0, co.v_stall * 2.3)'],
  ['water landing', 'if gh <= 0.3 {', 'if gh <= -9.0 {'],
  ['empty tank', 'ac.s.fuel > 0.0 || !real.limited_fuel', 'ac.s.fuel > -1.0 || !real.limited_fuel'],
  ['air above 11,000 m', '((-G * (h - 11000.0))', '((-G * (h - 11001.0))'],
  ['airspeed under 0.5 m/s', 'if v > 0.5 { (-vb.y)', 'if v > 0.0 { (-vb.y)'],
  ['negative g limit', '-g_load / (limit * 0.5)', '-g_load / (limit * 0.6)'],
  ['g limit, relaxed', '(if relaxed { 1.3 } else { 1.0 })\n        let vne', '(if relaxed { 1.4 } else { 1.0 })\n        let vne'],
  ['spin recovery time, authentic', '{ 1.5 } else { 0.6 }', '{ 1.6 } else { 0.6 }'],
  ['wingtip scrape damage', 'ac.dmg.z.right_wing + dt * 0.5', 'ac.dmg.z.right_wing + dt * 0.6'],
  ['crash outcome', 'ac.outcome = crash }', 'ac.outcome = .None }'],
];

class CannotRun extends Error {}

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { maxBuffer: 1 << 30, ...options });
  if (r.error) throw new CannotRun(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new CannotRun(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stderr}${r.stdout.subarray(0, 4000)}`);
  return r.stdout;
}

/** Like `run`, without blocking, reading stdin from a file. */
function runAsync(cmd, args, { stdin, ...options }) {
  return new Promise((done, reject) => {
    const input = stdin ? openSync(stdin, 'r') : 'ignore';
    const child = spawn(cmd, args, { ...options, stdio: [input, 'pipe', 'pipe'] });
    if (stdin) closeSync(input);
    const out = [], err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => reject(new CannotRun(`${cmd}: ${e.message}`)));
    child.on('close', (code) => (code === 0 ? done(Buffer.concat(out)) : reject(new CannotRun(`${cmd} ${args.join(' ')} exited ${code}\n${Buffer.concat(err)}`))));
  });
}

/** Builds one package entry of the workspace and returns the output path. */
function build(entry, file, { flags = [], env = {} } = {}) {
  const out = join(OUT, file);
  run(BLOOD, ['build', entry, ...flags, '-o', out], { cwd: join(ROOT, 'native'), env: { ...process.env, ...env } });
  return out;
}

/** The aircraft data the port reads, in its field names. */
function specFor(s) {
  const p = s.performance, g = s.geometry;
  return {
    id: s.id, layout: g.layout, engine_name: p.engineName, rotary: p.engineType === 'rotary',
    mass_loaded: p.massLoaded, max_speed_kmh: p.maxSpeedKmh, max_speed_alt_m: p.maxSpeedAltM,
    climb_min: p.climbTo3000mMin, ceiling_m: p.ceilingM, engine_hp: p.enginePowerHp,
    engine_count: p.engineCount ?? 1, wing_area: p.wingArea, strength: p.structuralStrength,
    pitch_rate: p.pitchRate, roll_rate: p.rollRate, fuel_l: p.fuelCapacityL, endurance_h: p.enduranceHours,
    span: g.span, length: g.length, lower_span: g.lowerSpan, gap: g.gap, dihedral: g.dihedralDeg,
    crew: g.crew, wheel_track: g.wheelTrack, nacelle_x: g.nacelleOffsetX ?? 0,
    gear: g.gearContacts ? [{ main: [...g.gearContacts.main], tail: [...g.gearContacts.tail] }] : [],
    bombs: (s.bombs ?? []).map((b) => ({ mass_kg: b.massKg, count: b.count })),
  };
}

/**
 * Twenty-five flights per aircraft from a fixed seed. Six of 60 s are general: random stick at every
 * realism level, damage, wind. Nineteen of 30 s each aim at one rule that random flying misses.
 */
function makeCases(aircraft) {
  let state = 12345;
  const random = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 2 ** 32; };
  const between = (a, b) => a + (b - a) * random();
  const level = { pitch: 0, roll: 0, yaw: 0, throttle: 0, blip: false };
  /** Cuts `seconds` into random spans and asks `stick` for the controls of each. */
  const segments = (seconds, stick, first = []) => {
    const out = [...first];
    let left = seconds * HZ - first.reduce((n, s) => n + s.steps, 0);
    while (left > 0) {
      const steps = Math.min(left, Math.round(between(30, 400)));
      out.push({ steps, ...level, ...stick() });
      left -= steps;
    }
    return out;
  };
  const randomStick = () => ({
    pitch: random() < 0.15 ? 1 : between(-0.5, 1),
    roll: random() < 0.3 ? 0 : between(-1, 1),
    yaw: random() < 0.3 ? 0 : between(-1, 1),
    throttle: between(0, 1),
    blip: random() < 0.1,
  });
  const glide = () => ({ pitch: between(0.1, 0.7), roll: between(-0.05, 0.05) });
  const cases = [];
  aircraft.forEach((s, spec) => {
    const tank = s.performance.fuelCapacityL;
    const add = (kind, c) => cases.push({
      kind, spec, id: 1 + cases.length, heading: 0, airspeed: 30, on_ground: false, torque: true, auto_rudder: true,
      limited_fuel: true, fuel: tank, wind: [0, 0, 0], turbulence: 0, ground: 50, bombs: [],
      zones: [0, 0, 0, 0, 0, 0, 0], flags: [false, false, false, false], ...c,
    });

    ['relaxed', 'standard', 'authentic', 'authentic', 'standard', 'standard'].forEach((realism, k) => {
      const takeOff = k === 4, damaged = k === 3 || k === 5, stillAir = k === 1;
      add('general', {
        alt: between(400, 4500), heading: between(0, 6.28), airspeed: between(30, 50), on_ground: takeOff,
        level: realism, torque: k !== 1, auto_rudder: k % 2 === 0, limited_fuel: k % 2 === 1,
        wind: stillAir ? [0, 0, 0] : [between(-8, 8), 0, between(-8, 8)],
        turbulence: stillAir ? 0 : between(0, 1),
        bombs: k === 2 ? (s.bombs ?? []).map((b) => b.count) : [],
        // engine, pilot, left wing, right wing, tail, fuselage, controls
        zones: Array.from({ length: 7 }, () => (damaged && random() >= 0.5 ? between(0, 0.8) : 0)),
        // fuel leak, engine dead, pilot wounded, pilot killed
        flags: damaged ? [random() < 0.5, random() < 0.2, random() < 0.5, k === 5 && random() < 0.3] : [false, false, false, false],
        segs: segments(60, randomStick, takeOff ? [{ steps: 15 * HZ, ...level, pitch: 0.1, throttle: 1 }] : []),
      });
    });

    const levels = ['relaxed', 'standard', 'authentic'];
    for (const realism of levels) {
      for (let i = 0; i < 3; i++) add('glide to land', { level: realism, alt: 100, segs: segments(30, glide) });
      // Forward is -z at heading 0, so this blows from behind. Held down, the wheels run too fast.
      add('overlong downwind run', { level: realism, alt: 0, on_ground: true, wind: [0, 0, -40], segs: segments(30, () => ({ pitch: between(-0.2, 0), throttle: 1 })) });
      // Fast enough that a hard push passes the g limit before the airframe's speed limit.
      add('push and pull', {
        level: realism, alt: 3000, airspeed: (s.performance.maxSpeedKmh / 3.6) * 1.3,
        segs: segments(30, () => ({ pitch: random() < 0.6 ? -1 : 1, roll: between(-0.3, 0.3), throttle: 1 }), [{ steps: 2 * HZ, ...level, pitch: -1, throttle: 1 }]),
      });
    }
    const realism = levels[spec % 3];
    add('water', { level: realism, alt: 50, ground: 0.2, segs: segments(30, glide) });
    add('high altitude', { level: realism, alt: 14000, segs: segments(30, () => ({ pitch: between(-0.2, 0.4), throttle: between(0, 1) })) });
    add('empty tank', { level: realism, alt: 2000, fuel: 0.1, segs: segments(30, () => ({ pitch: between(0, 0.3), throttle: 1 })) });
    add('still-air take-off', { level: realism, alt: 0, on_ground: true, segs: segments(30, () => ({ pitch: between(0.1, 0.3), throttle: 1 }), [{ steps: HZ, ...level }]) });
  });
  return cases;
}

/** Loads the TypeScript flight model and returns a function that flies `cases` in it. */
async function loadTypeScript(vite) {
  const load = (path) => vite.ssrLoadModule(`/${path}`);
  const { AIRCRAFT_LIST } = await load('src/data/aircraft.ts');
  const { createFlightEnvironment } = await load('src/sim/atmosphere.ts');
  const { createAircraftEntity } = await load('src/sim/entity.ts');
  const { getSimInternal, stepFlight, SIM_DT } = await load('src/sim/flightModel.ts');
  const { getCoefficients } = await load('src/sim/coefficients.ts');

  function fly(cases) {
    const out = [];
    // getCoefficients caches by object, so fresh copies are derived again under the current Math.
    const specs = AIRCRAFT_LIST.map((s) => ({ ...s }));
    for (const s of specs) {
      const c = getCoefficients(s);
      out.push(c.cd0, c.propDesignV, c.lapseN, c.alphaTrim, c.vBestClimbSL, c.predicted.timeTo3000Min, c.predicted.ceilingM, c.alphaStall, c.inertiaPitch, c.inertiaYaw, c.inertiaRoll, c.vStallSL, c.yawAuthority, c.gear.cgHeight, c.gear.tailY);
    }
    const start = performance.now();
    for (const c of cases) {
      const env = createFlightEnvironment(() => c.ground, { wind: c.wind, turbulence: c.turbulence });
      const ac = createAircraftEntity({
        id: c.id, spec: specs[c.spec], env, onGround: c.on_ground, bombs: c.bombs,
        start: { x: 0, z: 0, altitude: c.alt, heading: c.heading, airspeed: c.airspeed },
      });
      const [engine, pilot, leftWing, rightWing, tail, fuselage, controls] = c.zones;
      ac.state.fuelL = c.fuel;
      Object.assign(ac.damage.zones, { engine, pilot, leftWing, rightWing, tail, fuselage, controls });
      [ac.damage.fuelLeak, ac.damage.engineDead, ac.damage.pilotWounded, ac.damage.pilotKilled] = c.flags;
      // Its first call reads the throttle, so make it before the first segment sets one. The port does.
      const internal = getSimInternal(ac);
      const realism = { flightModel: c.level, engineTorque: c.torque, autoRudder: c.auto_rudder, limitedFuel: c.limited_fuel };
      const s = ac.state;
      let step = 0;
      for (const { steps, ...controlsNow } of c.segs) {
        Object.assign(ac.controls, controlsNow);
        for (let i = 0; i < steps; i++) {
          stepFlight(ac, env, realism, SIM_DT);
          env.advance(SIM_DT);
          if (++step % EVERY) continue;
          out.push(
            s.position.x, s.position.y, s.position.z, s.velocity.x, s.velocity.y, s.velocity.z,
            s.orientation.x, s.orientation.y, s.orientation.z, s.orientation.w,
            s.angularVelocity.x, s.angularVelocity.y, s.angularVelocity.z,
            s.airspeed, s.heightAboveGround, s.aoa, s.sideslip, s.gLoad, s.engineRpm, s.fuelL,
            internal.powerFrac, internal.overstress,
            (s.onGround ? FLAGS.onGround : 0) + (s.stalled ? FLAGS.stalled : 0) + (internal.spinning ? FLAGS.spinning : 0)
              + (internal.impacted ? FLAGS.crashed : 0) + (ac.damage.structuralFailure ? FLAGS.brokenUp : 0)
              + ({ crashed: FLAGS.outcomeCrashed, ditched: FLAGS.outcomeDitched }[ac.outcome] ?? 0)
              + ({ tail: FLAGS.lostTail, leftWing: FLAGS.lostLeftWing, rightWing: FLAGS.lostRightWing }[internal.failedPart] ?? 0),
          );
        }
      }
    }
    return { trace: Float64Array.from(out), ms: performance.now() - start };
  }
  return { aircraft: AIRCRAFT_LIST, fly };
}

/** Runs `body` with `Math` replaced by Blood's functions, then puts V8's back. */
function withBloodMath(wasm, body) {
  const unary = ['sin', 'cos', 'tan', 'asin', 'acos', 'exp', 'expm1', 'log', 'tanh', 'cbrt'];
  const patched = Object.fromEntries([...unary, 'atan2', 'pow'].map((k) => [k, wasm[`b_${k}`]]));
  patched.hypot = (...args) => {
    // three.js and some of src/ call it with three; decide on one definition for both sides first.
    if (args.length !== 2) throw new CannotRun(`Math.hypot with ${args.length} arguments has no Blood counterpart yet`);
    return wasm.b_hypot(args[0], args[1]);
  };
  const original = Object.fromEntries(Object.keys(patched).map((k) => [k, Math[k]]));
  Object.assign(Math, patched);
  try { return body(); } finally { Object.assign(Math, original); }
}

/** The port writes f64 values, then two timings in ns (coefficients, flying). */
function parseTrace(bytes) {
  const all = new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  return { trace: all.subarray(0, -2), ms: all.at(-1) / 1e6 };
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const hashTrace = (t) => sha(new Uint8Array(t.buffer, t.byteOffset, t.byteLength));

/** Counts differing values and names the first one. */
function compare(a, b, shape) {
  if (a.length !== b.length) throw new CannotRun(`the traces have ${a.length} and ${b.length} values`);
  let differ = 0, first = -1, worstMetres = 0;
  for (let i = 0; i < a.length; i++) {
    if (Object.is(a[i], b[i])) continue;
    differ++;
    if (first < 0) first = i;
    if (i >= shape.header && (i - shape.header) % FIELDS.length < 3) worstMetres = Math.max(worstMetres, Math.abs(a[i] - b[i]));
  }
  return { differ, worstMetres, first: first < 0 ? null : `${describe(first, shape)}: ${a[first]} against ${b[first]}` };
}

function describe(i, { header, specs, cases, starts }) {
  if (i < header) return `${specs[Math.floor(i / COEFFICIENTS.length)].id} ${COEFFICIENTS[i % COEFFICIENTS.length]}`;
  const flight = starts.findLastIndex((start) => start <= i), at = i - starts[flight], c = cases[flight];
  return `flight ${flight} (${c.kind}, ${specs[c.spec].id}, ${c.level}), step ${(Math.floor(at / FIELDS.length) + 1) * EVERY}, ${FIELDS[at % FIELDS.length]}`;
}

/** Where each flight's samples start in a trace, after the coefficients. */
function layout(specs, cases) {
  const header = specs.length * COEFFICIENTS.length, starts = [];
  let at = header;
  for (const c of cases) {
    starts.push(at);
    at += Math.floor(c.segs.reduce((n, s) => n + s.steps, 0) / EVERY) * FIELDS.length;
  }
  return { header, specs, cases, starts, length: at };
}

/** Counts the flights that reached each state, and fails unless enough did. */
function coverage(trace, { cases, starts, length }) {
  const counts = { takeOffs: 0, touchdowns: 0, ditchings: 0, crashes: 0, breakUps: 0, stalls: 0, spins: 0, emptyTanks: 0, above11km: 0 };
  const field = (name) => FIELDS.indexOf(name);
  cases.forEach((c, k) => {
    const seen = {};
    let airborne = false;
    for (let i = starts[k]; i < (starts[k + 1] ?? length); i += FIELDS.length) {
      const flags = trace[i + field('flags')], rolling = flags & FLAGS.onGround && !(flags & FLAGS.crashed);
      if (!(flags & FLAGS.onGround) && trace[i + field('heightAboveGround')] > 5) airborne = true;
      seen.takeOffs ||= c.on_ground && airborne;
      seen.touchdowns ||= !c.on_ground && airborne && rolling;
      seen.ditchings ||= flags & FLAGS.outcomeDitched;
      seen.crashes ||= flags & FLAGS.outcomeCrashed;
      seen.breakUps ||= flags & FLAGS.brokenUp;
      seen.stalls ||= flags & FLAGS.stalled;
      seen.spins ||= flags & FLAGS.spinning;
      seen.emptyTanks ||= trace[i + field('fuelL')] === 0;
      seen.above11km ||= trace[i + field('y')] > 11000;
    }
    for (const name of Object.keys(counts)) if (seen[name]) counts[name]++;
  });
  const minimums = Object.fromEntries(Object.keys(counts).map((name) => [name, 10]));
  try { requireCoverage('blood-trial', { flights: { counts, minimums } }); } catch (e) { throw new CannotRun(e.message); }
  return counts;
}

const pinnedVersion = () => readFileSync(join(ROOT, 'native/workspace.blood'), 'utf8').match(/toolchain: "([^"]+)"/)[1];

/** Builds and flies one broken copy of the port; returns how many values its trace changed. */
async function flyPlanted([name, from, to], index, inputFile, good, shape) {
  const copy = join(OUT, `planted-${index}`);
  rmSync(copy, { recursive: true, force: true });
  cpSync(join(TRIAL, 'flight'), copy, { recursive: true });
  const file = ['flight.blood', 'atmosphere.blood'].map((f) => join(copy, f)).find((f) => readFileSync(f, 'utf8').split(from).length === 2);
  if (!file) throw new CannotRun(`"${name}": its line isn't in the port exactly once; update PLANTED`);
  writeFileSync(file, readFileSync(file, 'utf8').replace(from, () => to));
  writeFileSync(join(copy, 'package.blood'), `Package {\n    name: "rb"\n    entry: "rb.main"\n    toolchain: "${pinnedVersion()}"\n}\n`);
  await runAsync(BLOOD, ['build', 'rb.main', '-o', join(copy, 'flight')], { cwd: copy });
  const { trace } = parseTrace(await runAsync(join(copy, 'flight'), [], { stdin: inputFile }));
  rmSync(copy, { recursive: true, force: true });
  return compare(good, trace, shape);
}

/** Plants every error in turn, a few at a time; returns the names of those nothing noticed. */
async function plantErrors(inputFile, good, shape) {
  const missed = [], queue = PLANTED.entries();
  const worker = async () => {
    for (const [index, planted] of queue) {
      const { differ, first } = await flyPlanted(planted, index, inputFile, good, shape);
      console.log(`planted "${planted[0]}": ${differ ? `noticed, first at ${first}` : 'NOT NOTICED'}`);
      if (!differ) missed.push(planted[0]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));
  return missed;
}

/** Runs the port's WebAssembly build inside Node. */
async function flyWasm(file, inputFile) {
  const { WASI } = await import('node:wasi'); // here, because loading it prints a warning
  const outFile = join(OUT, 'wasm.trace');
  const stdin = openSync(inputFile, 'r'), stdout = openSync(outFile, 'w');
  try {
    const wasi = new WASI({ version: 'preview1', stdin, stdout, returnOnExit: true });
    const { instance } = await WebAssembly.instantiate(readFileSync(file), wasi.getImportObject());
    const code = wasi.start(instance);
    if (code) throw new CannotRun(`the WebAssembly build exited ${code}`);
  } finally { closeSync(stdin); closeSync(stdout); }
  return parseTrace(readFileSync(outFile));
}

async function main() {
  const { values: options } = parseArgs({ options: { builds: { type: 'boolean' }, 'plant-errors': { type: 'boolean' } } });
  mkdirSync(OUT, { recursive: true });

  const version = String(run(BLOOD, ['--version'], { cwd: join(ROOT, 'native') })).trim();
  if (!version.startsWith(`blood ${pinnedVersion()} `)) throw new CannotRun(`${version} is not the pinned ${pinnedVersion()}; see native/README.md`);
  console.log(version);

  const vite = await createServer({
    root: ROOT, configFile: false, envFile: false, cacheDir: join(OUT, 'vite'), appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  try {
    const ts = await loadTypeScript(vite);
    const specs = ts.aircraft.map(specFor), cases = makeCases(ts.aircraft), shape = layout(specs, cases);
    const input = JSON.stringify({ every: EVERY, specs, cases }), inputFile = join(OUT, 'cases.json');
    writeFileSync(inputFile, input);

    const native = parseTrace(run(build('rb.main', 'flight'), [], { input }));
    if (native.trace.length !== shape.length) throw new CannotRun(`the port wrote ${native.trace.length} values, not ${shape.length}`);
    writeFileSync(join(OUT, 'native.trace'), new Uint8Array(native.trace.buffer, 0, native.trace.byteLength));
    const counts = coverage(native.trace, shape);
    console.log(`${specs.length} aircraft, ${cases.length} flights, ${native.trace.length} values`);
    console.log(`flights with: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}`);

    const wasm = (await WebAssembly.instantiate(readFileSync(build('bmath.root', 'bmath.wasm', { flags: ['--target', 'wasm32-unknown-unknown', '--emit', 'cdylib'] })), {})).instance.exports;
    const v8 = ts.fly(cases), v8Result = compare(v8.trace, native.trace, shape);
    console.log(`V8's Math:    ${v8Result.differ} values differ, positions by at most ${v8Result.worstMetres.toExponential(1)} m (expected: rounding only)`);
    const exact = compare(withBloodMath(wasm, () => ts.fly(cases)).trace, native.trace, shape);
    console.log(`Blood's math: ${exact.differ} values differ${exact.first ? `; first at ${exact.first}` : ''}`);
    console.log(`time to fly: TypeScript ${v8.ms.toFixed(0)} ms, Blood ${native.ms.toFixed(0)} ms`);
    let failed = exact.differ > 0;

    const inputs = sha(input), trace = hashTrace(native.trace);
    const comparable = pinnedVersion() === RECORDED.version && inputs === RECORDED.inputs;
    console.log(`Blood ${pinnedVersion()}, inputs ${inputs}, trace ${trace} on ${process.platform} ${process.arch}`);
    if (comparable && trace !== RECORDED.trace) {
      console.log(`the trace is NOT the one recorded on Linux x86-64 (${RECORDED.trace}); --builds shows where this build leaves the WebAssembly one`);
      failed = true;
    }

    if (options.builds) {
      const other = [
        ['generic CPU', () => parseTrace(run(build('rb.main', 'flight-generic', { env: { BLOOD_CPU: 'generic' } }), [], { input }))],
        ['unoptimised', () => parseTrace(run(build('rb.main', 'flight-dev', { flags: ['--dev'] }), [], { input }))],
        ['WebAssembly', () => flyWasm(build('rb.main', 'flight.wasm', { flags: ['--target', 'wasm32-wasip1'] }), inputFile)],
      ];
      for (const [name, fly] of other) {
        const { differ, first } = compare(native.trace, (await fly()).trace, shape);
        console.log(`${name}: ${differ} values differ from the native build${first ? `; first at ${first}` : ''}`);
        failed ||= differ > 0;
      }
    }
    if (options['plant-errors']) failed = (await plantErrors(inputFile, native.trace, shape)).length > 0 || failed;

    if (failed) console.log('FAIL');
    else console.log(comparable ? 'PASS, with the trace hash recorded on Linux' : 'PASS, but the trace hash was NOT CHECKED: the Blood version or the inputs changed since it was recorded (see RECORDED)');
    return failed ? 1 : 0;
  } finally {
    await vite.close();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error('cannot run:', error instanceof CannotRun ? error.message : error);
  process.exitCode = 2;
}
