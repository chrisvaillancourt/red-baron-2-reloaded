#!/usr/bin/env node
/**
 * Flies the same cases in the TypeScript flight model and in the Blood port, and compares every
 * sampled value bit for bit. Run from anywhere in the repo:
 *
 *   pnpm exec node native/trial/compare.mjs                 the check (about 20 s)
 *   pnpm exec node native/trial/compare.mjs --builds        also: other CPU, unoptimised, WebAssembly
 *   pnpm exec node native/trial/compare.mjs --plant-error   breaks a copy of the port; must be caught
 *   pnpm exec node native/trial/compare.mjs --seconds 10    shorter flights
 *
 * Exit 0 = passed, 1 = the versions differ (or a planted error wasn't caught), 2 = could not run.
 * Needs the Blood version pinned in native/workspace.blood on PATH, or its path in BLOOD_BIN;
 * see native/README.md. Writes only to tools/dev/scratch/blood-trial/.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
 * Trace hashes measured on Linux x86-64 for the default 60 s flights, by Blood version. They
 * hold only for the same inputs, so a change to the aircraft data makes them stale.
 */
const RECORDED = { inputs: '01cf6cc6ad9f747b', '0.0.26': 'e6c801f802d2245c', '0.0.27': '4e3dc445cf9a2a8f' };

const COEFFICIENTS = ['cd0', 'propDesignV', 'lapseN', 'alphaTrim', 'vBestClimbSL', 'timeTo3000Min', 'ceilingM', 'alphaStall', 'inertiaPitch', 'inertiaYaw', 'inertiaRoll', 'vStallSL', 'yawAuthority', 'gear.cgHeight', 'gear.tailY'];
const FIELDS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'qx', 'qy', 'qz', 'qw', 'wx', 'wy', 'wz', 'airspeed', 'heightAboveGround', 'aoa', 'sideslip', 'gLoad', 'engineRpm', 'fuelL', 'powerFrac', 'overstress', 'flags'];
/** Bits of the `flags` field, in both traces. */
const FLAGS = { onGround: 1, stalled: 2, spinning: 4, crashed: 8, brokenUp: 16 };

class CannotRun extends Error {}

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { maxBuffer: 1 << 30, ...options });
  if (r.error) throw new CannotRun(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new CannotRun(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stderr}${r.stdout.subarray(0, 4000)}`);
  return r.stdout;
}

/** Builds one package entry of the workspace at `cwd` and returns the output path. */
function build(entry, file, { flags = [], env = {}, cwd = join(ROOT, 'native') } = {}) {
  const out = join(OUT, file);
  run(BLOOD, ['build', entry, ...flags, '-o', out], { cwd, env: { ...process.env, ...env } });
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

/** Six flights per aircraft from a fixed seed: every realism level, a take-off, damage, still air. */
function makeCases(aircraft, seconds) {
  let state = 12345;
  const random = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 2 ** 32; };
  const between = (a, b) => a + (b - a) * random();
  const segments = (takeOff) => {
    const out = [];
    let left = seconds * HZ;
    if (takeOff) {
      const steps = Math.min(left, 15 * HZ);
      out.push({ steps, pitch: 0.1, roll: 0, yaw: 0, throttle: 1, blip: false });
      left -= steps;
    }
    while (left > 0) {
      const steps = Math.min(left, Math.round(between(30, 400)));
      out.push({
        steps,
        pitch: random() < 0.15 ? 1 : between(-0.5, 1),
        roll: random() < 0.3 ? 0 : between(-1, 1),
        yaw: random() < 0.3 ? 0 : between(-1, 1),
        throttle: between(0, 1),
        blip: random() < 0.1,
      });
      left -= steps;
    }
    return out;
  };
  const cases = [];
  aircraft.forEach((s, spec) => ['relaxed', 'standard', 'authentic', 'authentic', 'standard', 'standard'].forEach((level, k) => {
    const takeOff = k === 4, damaged = k === 3 || k === 5, stillAir = k === 1;
    cases.push({
      spec, id: 1 + cases.length,
      alt: between(400, 4500), heading: between(0, 6.28), airspeed: between(30, 50), on_ground: takeOff,
      level, torque: k !== 1, auto_rudder: k % 2 === 0, limited_fuel: k % 2 === 1,
      wind: stillAir ? [0, 0, 0] : [between(-8, 8), 0, between(-8, 8)],
      turbulence: stillAir ? 0 : between(0, 1), ground: 50,
      bombs: k === 2 ? (s.bombs ?? []).map((b) => b.count) : [],
      // engine, pilot, left wing, right wing, tail, fuselage, controls
      zones: Array.from({ length: 7 }, () => (damaged && random() >= 0.5 ? between(0, 0.8) : 0)),
      // fuel leak, engine dead, pilot wounded, pilot killed
      flags: damaged ? [random() < 0.5, random() < 0.2, random() < 0.5, k === 5 && random() < 0.3] : [false, false, false, false],
      segs: segments(takeOff),
    });
  }));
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
              + (internal.impacted ? FLAGS.crashed : 0) + (ac.damage.structuralFailure ? FLAGS.brokenUp : 0),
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

function describe(i, { header, specs, perCase }) {
  if (i < header) return `${specs[Math.floor(i / COEFFICIENTS.length)].id} ${COEFFICIENTS[i % COEFFICIENTS.length]}`;
  const at = i - header, sample = Math.floor((at % perCase) / FIELDS.length);
  return `flight ${Math.floor(at / perCase)}, step ${(sample + 1) * EVERY}, ${FIELDS[at % FIELDS.length]}`;
}

/** Fails unless the flights reached the states the check claims to cover. */
function coverage(trace, header) {
  const counts = Object.fromEntries(Object.keys(FLAGS).map((k) => [k, 0]));
  for (let i = header + FIELDS.length - 1; i < trace.length; i += FIELDS.length) {
    for (const [name, bit] of Object.entries(FLAGS)) if (trace[i] & bit) counts[name]++;
  }
  const minimums = Object.fromEntries(Object.keys(FLAGS).map((k) => [k, 100]));
  try { requireCoverage('blood-trial', { samples: { counts, minimums } }); } catch (e) { throw new CannotRun(e.message); }
  return counts;
}

/** Builds a copy of the port with one yaw term changed by a millionth. */
function buildWithPlantedError() {
  const copy = join(OUT, 'planted');
  rmSync(copy, { recursive: true, force: true });
  cpSync(join(TRIAL, 'flight'), copy, { recursive: true });
  const file = join(copy, 'flight.blood');
  const before = readFileSync(file, 'utf8');
  const after = before.replace('co.adverse_yaw * qd * roll_in\n', 'co.adverse_yaw * qd * roll_in * 1.000001\n');
  if (after === before) throw new CannotRun('the line to break has changed; update buildWithPlantedError');
  writeFileSync(file, after);
  writeFileSync(join(copy, 'package.blood'), `Package {\n    name: "rb"\n    entry: "rb.main"\n    toolchain: "${pinnedVersion()}"\n}\n`);
  return build('rb.main', 'flight-planted', { cwd: copy });
}

const pinnedVersion = () => readFileSync(join(ROOT, 'native/workspace.blood'), 'utf8').match(/toolchain: "([^"]+)"/)[1];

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
  const { values } = parseArgs({ options: { seconds: { type: 'string', default: '60' }, builds: { type: 'boolean' }, 'plant-error': { type: 'boolean' } } });
  const seconds = Number(values.seconds);
  if (!Number.isInteger(seconds) || seconds < 1) throw new CannotRun('--seconds must be a whole number');
  mkdirSync(OUT, { recursive: true });

  const version = String(run(BLOOD, ['--version'], { cwd: join(ROOT, 'native') })).trim();
  if (!version.startsWith(`blood ${pinnedVersion()} `)) throw new CannotRun(`${version} is not the pinned ${pinnedVersion()}; see native/README.md`);
  console.log(version);

  const vite = await createServer({
    root: ROOT, configFile: false, envFile: false, cacheDir: join(OUT, 'vite'), appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
  });
  let ts, native;
  const inputFile = join(OUT, 'cases.json');
  try {
    ts = await loadTypeScript(vite);
    const specs = ts.aircraft.map(specFor), cases = makeCases(ts.aircraft, seconds);
    const input = JSON.stringify({ every: EVERY, specs, cases });
    writeFileSync(inputFile, input);
    const shape = { specs, header: specs.length * COEFFICIENTS.length, perCase: Math.floor((seconds * HZ) / EVERY) * FIELDS.length };

    const port = values['plant-error'] ? buildWithPlantedError() : build('rb.main', 'flight');
    native = parseTrace(run(port, [], { input }));
    const counts = coverage(native.trace, shape.header);
    console.log(`${specs.length} aircraft, ${cases.length} flights of ${seconds} s, ${native.trace.length} values; samples: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}`);

    const wasm = (await WebAssembly.instantiate(readFileSync(build('bmath.root', 'bmath.wasm', { flags: ['--target', 'wasm32-unknown-unknown', '--emit', 'cdylib'] })), {})).instance.exports;
    ts.fly(cases); // warm V8 up, so the time below is a fair one
    const v8 = ts.fly(cases);
    const v8Result = compare(v8.trace, native.trace, shape);
    console.log(`V8's Math:    ${v8Result.differ} values differ, positions by at most ${v8Result.worstMetres.toExponential(1)} m (expected: last bits only)`);
    const exact = compare(withBloodMath(wasm, () => ts.fly(cases)).trace, native.trace, shape);
    console.log(`Blood's math: ${exact.differ} values differ${exact.first ? `; first at ${exact.first}` : ''}`);
    console.log(`time to fly: TypeScript ${v8.ms.toFixed(0)} ms, Blood ${native.ms.toFixed(0)} ms`);

    if (values['plant-error']) {
      console.log(exact.differ ? 'PASS: the planted error was caught' : 'FAIL: the planted error went unnoticed');
      return exact.differ ? 0 : 1;
    }

    const inputs = sha(input), trace = hashTrace(native.trace), recorded = RECORDED[pinnedVersion()];
    const verdict = inputs !== RECORDED.inputs || !recorded ? 'no recorded hash for these inputs'
      : trace === recorded ? 'same as recorded on Linux x86-64' : `NOT the ${recorded} recorded on Linux x86-64`;
    console.log(`inputs ${inputs}, trace ${trace} on ${process.platform} ${process.arch}: ${verdict}`);
    let failed = exact.differ > 0 || verdict.startsWith('NOT');

    if (values.builds) {
      const other = [
        ['generic CPU', () => parseTrace(run(build('rb.main', 'flight-generic', { env: { BLOOD_CPU: 'generic' } }), [], { input }))],
        ['unoptimised', () => parseTrace(run(build('rb.main', 'flight-dev', { flags: ['--dev'] }), [], { input }))],
        ['WebAssembly', () => flyWasm(build('rb.main', 'flight.wasm', { flags: ['--target', 'wasm32-wasip1'] }), inputFile)],
      ];
      for (const [name, fly] of other) {
        const { differ } = compare(native.trace, (await fly()).trace, shape);
        console.log(`${name}: ${differ} values differ from the native build`);
        failed ||= differ > 0;
      }
    }
    console.log(failed ? 'FAIL' : 'PASS');
    return failed ? 1 : 0;
  } finally {
    await vite.close();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof CannotRun)) throw error;
  console.error(`cannot run: ${error.message}`);
  process.exitCode = 2;
}
