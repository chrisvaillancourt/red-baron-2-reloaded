# Blood rewrite plan

Proposed 2026-12-30. Only a trial exists so far, in [`native/`](../native/README.md); start there to
run it or continue it. No decision is recorded until the owner approves Phase 0. The goal is a desktop version of the game written in
[Blood](https://github.com/anomalyco/blood) that behaves like the TypeScript one, with the
match checked by machine.

## Recommendation

Go ahead in stages, and decide after Phase 0, a short proof on the owner's Mac.

- **The game logic suits Blood, and the port can be checked exactly.** A trial port of the
  flight model gives the same numbers as the TypeScript, to the last bit, in 825 test flights.
- **The desktop half is the risk.** Blood has no gamepad input, no mouse capture, no sound output
  and no 3D renderer. We would write those ourselves over two C libraries.
- **Blood is pre-alpha.** It had nine releases in nine days (0.0.19 on 22 December to 0.0.27 on
  30 December), and promises no compatibility before 1.0. We pin a version and upgrade on
  purpose.
- **The web game stays live and unchanged** until the Blood version passes every check here.

A complete formal proof that the two versions match isn't practical. Recording what the
TypeScript does and requiring the same output from Blood is, and it works today.

## What the trial showed

Run in a Linux cloud container with Blood 0.0.27.

| Question | Result |
|---|---|
| Can a Blood port match the TypeScript exactly? | Yes. All 33 aircraft, 825 flights: all 7,059,195 sampled values identical. The flights include stalls, spins, crashes, break-ups, take-offs, landings, water, empty tanks, damage, wind and turbulence. |
| What makes it exact? | Both sides use Blood's `sin`, `pow` and so on. The TypeScript calls them through a 27 KB WebAssembly module. With V8's own versions the paths still agree to within a millionth of a millimetre, but not exactly. |
| Would the check notice a mistake? | Yes. We broke the port in 14 ways, one at a time, such as a yaw term off by one part in a million or a wrong landing limit. The flights noticed all 14. |
| Same result on every machine? | Identical for two x86 CPU targets, an unoptimised build and WebAssembly. The arm64 code has none of the fused operations that would change results, but it hasn't been run. |
| Speed | Flying them took about 1.1 s in Blood and 2.7 s in Node. |
| Size | 881 lines of Blood for 1,279 of TypeScript. The trial covers flat ground only and [leaves out](../native/README.md#what-the-trial-leaves-out) per-engine damage and some helper functions. |
| Can Blood draw our models? | Yes. It read four of the game's GLB files and drew them through `wgpu-native`, off screen, on a software GPU. |
| Does an upgrade break things? | The trial began on 0.0.26 and compiled unchanged on 0.0.27. That release changed `tanh` in the last bit for some inputs, so results moved; rebuilding the WebAssembly module on 0.0.27 made every flight exact again. |

To repeat the comparison, run `pnpm exec node native/trial/compare.mjs --builds`. It also prints a
hash of the whole trace, which Phase 0 compares with the one recorded on Linux.

Not shown yet: anything on a real GPU, a window, a joystick, sound, a Mac build, or any logic
beyond the flight model.

## What Blood gives us

| Need | In Blood today | Plan |
|---|---|---|
| Flight, combat, AI, campaign | Everything needed: `f64` math, JSON, seeded test inputs | Port |
| Same results on every platform | Math written in Blood, never fused | Use as is; pin the version |
| Window, mouse capture, gamepad, joystick, sound output | A window, but only through its own `ui` package; the rest missing | SDL3 through a C shim |
| 3D drawing | Missing. `gpu` is an interface without a driver | `wgpu-native` through a C shim, shaders in WGSL |
| Model loading | Missing | Own GLB reader (the trial's is about 60 lines) |
| Vectors and matrices | `math` package | Use it for drawing. The simulation needs its own small module that follows three.js's order of operations, or the last bits differ |
| Menus | `ui`: layout, controls, text, focus | Test in Phase 0 inside our window; its web version already hands finished frames to another renderer. Fallback: Blood's window holding our 3D view |
| Sound synthesis | `audio`: generates samples, no mixer for a moving listener | Port our synth code and write the mixer |
| Saves | Files and JSON | Port, with an import from the web game |
| State machine checks | `verify`: model checking and property tests | Mission director, crew station changes, airfield defence, save migration |

Platforms: Apple Silicon with macOS 15 or later is supported and is the target. Linux is
supported and runs our CI. Windows is experimental in Blood. Intel Macs are cross-compile only.

Why `wgpu-native` rather than SDL3's own GPU interface: one set of WGSL shaders covers Metal,
Vulkan and Direct3D, and Blood's Linux `ui` already uses it.

## Shape of the code

The port lives in this repository under `native/`, so one commit can change both versions and
one CI run can compare them. The website build ignores it.

```
native/
  workspace.blood   pinned Blood version
  trial/            what exists today; removed once the packages below replace it
  core/ world/ sim/ ai/ campaign/ game/   logic: no files, clock, window or GPU
  trace/            command that reads cases and writes traces
  platform/         C shim over SDL3 and wgpu-native; the only unsafe code
  render/ ui/ audio/ app/
```

The logic packages keep the dependency order the TypeScript already has: `core` and `data`,
then `world` and `sim`, then `ai` and `campaign`, then the headless part of `game`. A Blood
package declared without capabilities can't touch files, the clock or the network, so "logic
stays pure" becomes a compile error rather than a rule.

Game data isn't retyped. A script exports `src/data` to JSON, and Blood reads that. At cutover
the JSON becomes the source.

## How we check it

**The TypeScript is the reference.** An exporter flies a set of cases and records every sampled
value. The Blood `trace` command does the same, and a comparer reports the first case, step and
field that differ. To find a bug quickly it can also load the TypeScript's state before any
step and run just that one.

| Level | Used for | Pass means |
|---|---|---|
| Exact | All logic: `world`, `sim`, `ai`, `campaign`, whole missions | Every value has the same bits |
| Rules | Behaviour the tests state in words | The ported test passes in Blood |
| By eye and ear | Drawing, menus, sound, feel | Paired screenshots from the same recorded moment, then the owner's flight |

- **Every comparison must prove it can fail.** Plant one small error per rule in the new module and
  see each caught before trusting a pass. In the trial, random flying alone missed nine of 14.
- **Coverage is checked too.** Today's scenarios already fail when an event they claim to cover
  doesn't happen (`tools/dev/scenarios/coverage.mjs`). Add a report of the TypeScript branches that
  no case reached, to show which errors to plant.
- **Tests:** about 8,500 lines cover the logic. Port those that state a rule; drop those the
  traces already cover. Leave the TypeScript tests in place until cutover.
- **Existing scenarios carry over:** `ai`, `combat`, `mission`, `world` and `geo` in
  `tools/dev/scenarios/`. They compare two TypeScript checkouts today, so Phase 1 adds an export
  that Blood can read.

## Phases

Sizes are lines of TypeScript to replace, without tests. Each phase ends with its exit check;
don't start the next one before it passes.

### Phase 0: proof on the Mac

One throwaway program, on the M3 Max:

1. The flight trial gives the same trace hash as on Linux.
2. An SDL3 window shows one aircraft over a patch of real terrain, drawn by `wgpu-native`.
3. The Logitech stick, the Xbox pad and captured mouse movement all reach Blood.
4. An engine note plays and follows the throttle.
5. The Options screen, built with Blood's `ui`, draws inside that same window.
6. The result opens as a normal Mac app.

**Exit:** items 1 to 4 and 6 work, and two minutes of flight have no frame over 16.7 ms and no
gap in the sound.
**Stop or rethink** if item 1 fails, or if 2, 3 or 4 needs changes inside Blood itself, since the
project doesn't take outside pull requests. If only item 5 fails, we write our own small menu
toolkit and Phase 5 grows.

### Phase 1: the reference

Trace format, TypeScript exporter, comparer, data export, the math module, and a CI job that
builds Blood and compares.
**Exit:** the flight trial runs in CI through these tools and catches a planted error.

### Phase 2: port the logic

One module at a time, each merged only when exact.

| Order | Module | Lines | Compared on |
|---|---|---|---|
| 1 | `core`, `data`, random numbers, vectors | 4,500 | Exported data, 1 million random draws |
| 2 | `world` | 1,600 | Heights, land use, front lines and clouds across the whole sector |
| 3 | `sim` | 3,800 | The trial's flights on real terrain, then gunnery, bombs, balloons and flak |
| 4 | `ai` | 4,800 | Full fights, including formation, bombers and defence |
| 5 | `campaign` | 2,500 | 1,670 career missions, 108 quick missions, saves in both directions |

**Exit:** every module exact, each with its planted errors caught.

### Phase 3: whole missions, then a real flight

Port the headless part of `game` (about 3,000 lines: the core loop, mission director, crew seats,
bombsight, autopilot player and recorder). Then fly complete missions with no display in both.

Also build this core as WebAssembly and run it inside today's web game, behind a developer flag.
The owner can then fly the Blood simulation with the real stick and today's graphics, long before
the new renderer exists.

**Exit:** 200 complete missions identical from take-off to debrief, and the owner can't tell the
two versions apart in flight.

### Phase 4: drawing

`render` is 10,600 lines, with custom shaders in 12 files, and gets no exact check. three.js also
does a lot for us that we must write: lighting, shadows, fog, culling and batching. Order:
aircraft, terrain and sky, clouds, trees and towns, effects, shadows and post-processing, cockpit.

**Exit:** paired screenshots of about 40 recorded moments accepted by the owner, and frame times
no worse than the web game on the same Mac.

### Phase 5: menus, HUD, sound, input

`ui` (8,300 lines) and `audio` (3,200), plus about 5,000 in `game` for sessions, input and
cameras. Career import needs one small addition to the web game: a button that saves the career
to a file, because the desktop app can't read the browser's storage.

**Exit:** a career goes from enlistment to debrief on the desktop, and an exported web career
loads.

### Phase 6: release and cutover

App bundle, icon, signing, crash reports, and a play period on both versions. Then the owner
decides what happens to the web game.

**Exit:** [PLAYTEST](PLAYTEST.md) passes on the desktop version.

## Rules for the port

- **Read the skill that ships with the pinned version** (`share/skill/` in the installed
  toolchain), not the one on Blood's `dev` branch.
- **Keep the order of operations.** `a * b * c` and `a * (b * c)` can differ in the last bit. Do
  not tidy formulas while porting.
- **Match JavaScript where it is unusual:**
  - `Math.hypot` with three arguments (four calls) needs the same definition on both sides.
  - `>>> 0` and `Math.imul` need wrapping integers; Blood stops the program on overflow.
  - `Math.round` rounds halves up, including negative ones.
  - Sorts must be stable.
  - `Map` and `Set` keep insertion order, also after a removal: use `shift_remove`.
  - Values kept in a `Float32Array` are rounded to `f32` (front lines, height cache).
  - The name hash in `src/campaign/rng.ts` reads UTF-16 units, not bytes.
  - Standings sort names with `localeCompare`. Give both versions one plain rule instead.
- **Hidden state becomes visible.** Blood has no module-level variables, so the dozen
  `WeakMap` caches become fields.
- **Unsafe code stays in `platform/`.** Blood says its ownership checker still accepts some unsafe
  programs, so run the native parts with the address sanitizer in CI.
- **Freeze what is ported.** After a module passes, a change to its TypeScript lands with the same
  change in Blood and a passing comparison.
- **Upgrade Blood on purpose:** between phases, or for a fix we need. Run the migration, rebuild
  the math module, and rerun every comparison in one commit.

## Risks

| Risk | What we do |
|---|---|
| Blood changes under us, or stops | Pinned version; logic kept free of Blood-only packages; the TypeScript stays complete until cutover, so stopping loses only the port |
| A compiler bug gives wrong results | Exact comparison catches it in logic; report it upstream with the smallest case |
| The renderer takes far longer than the logic | Phase 0 tests the riskiest parts first; Phase 3 gives a playable result without it |
| The web game keeps moving during the port | The freeze rule, and no new gameplay in Phases 2 and 3 |
| Two C libraries to build and ship | Exact versions pinned by hash, as the trial does for `wgpu-native`; both need a `DECISIONS.md` entry in Phase 0 |

## Decisions for the owner

1. **Approve Phase 0?** It needs the M3 Max, the stick and the pad, and installs Blood there.
2. **Which platforms?** Recommended: Apple Silicon Macs only until release.
3. **Freeze new gameplay during Phases 2 and 3?** Recommended: yes, bug fixes only. Otherwise each
   feature is built twice.
4. **Will other people install it?** If so, Phase 6 needs Apple signing, which takes a paid
   developer account. Nothing before that depends on the answer.
