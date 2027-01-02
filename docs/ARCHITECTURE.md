# Architecture

```
src/
  core/        Shared contracts (types, interfaces, events, geo, settings). Lead-owned.
  data/        Static historical data: aircraft, aerodromes (lead), squadrons/aces/medals/ranks (campaign),
               geography/front lines (world).
  sim/         Flight model (6-DOF rigid body), weapons, ballistics, damage, collisions, flak. Pure TS.
  ai/          AI pilots: dogfighting, formation, escort, wingman orders. Pure TS. (The AI
               gunners' aiming and fire live in sim/combat/gunners.ts; ai/ picks their targets.)
  world/       Terrain height field, land-use, rivers/towns/forests, front lines by date. Pure TS
               (no scene code) so sim/AI/campaign can query it in Node tests.
  render/      Three.js: WorldRenderer (terrain streaming, sky, clouds, water, trenches, towns,
               effects), aircraft visuals (GLB loading, liveries, cockpit, fallback meshes).
  audio/       WebAudio procedural sound: engines (rotary/inline), guns, wind, hits, explosions, music.
  campaign/    Career logic: pilots, squadrons, historical timeline, mission generator, debrief,
               promotions/medals, ace standings, save/load; quick mission builder. Pure TS.
  ui/          DOM screens (main menu, roster, pilot creation, HQ, briefing, debrief, logbook,
               quick mission, options) and the in-flight HUD/overlays. Period styling.
  game/        App bootstrap + screen router wiring, FlightSession (the in-flight loop composing
               sim/ai/render/audio/ui), input (keyboard/mouse/gamepad), cameras (cockpit, chase,
               padlock, fly-by, target), mission director (objectives, end conditions).
tools/blender/ Headless Blender pipeline generating public/models/*.glb and public/art/*.jpg.
tests/e2e/     Playwright smoke tests.
```

## Flight session loop (src/game)

```
fixed step 1/120 s:
  input -> player.controls
  ai.update(...) for AI aircraft (at 30 Hz)         -> ai.controls
  sim.stepFlight(ac, env, realism, dt) for all aircraft
  combat.update(world, dt)                          -> bullets, hits, damage, events
  missionDirector.update(world, dt)                 -> objectives, spawns, end conditions
per frame:
  cameras.update(); renderer.update(); aircraftVisuals.update(); renderer.render()
  audio.updateFlight(); hud.update()
events (EventBus) fan out to renderer.handleEvent, audio.handleEvent, hud, missionDirector.
```

## Airfield Defense session (src/game/defenseSession.ts)

`createLazyDefenseLauncher` loads a separate battery session on demand. Its fixed
60 Hz ticks feed `src/sim/airfieldDefense.ts`, which slices motion at 120 Hz for
chronological swept contacts. `src/data/airfieldDefense.ts` owns authored raids and
battery balance; it does not change flight performance or campaign data.

`src/render/airfieldDefense.ts` adapts local battery metres onto the historical
Bertangles terrain, production aircraft GLBs/liveries, effects and audio query.
The query has no player aircraft. Aircraft entities mirror authored enemy poses;
they are not a second flight simulation. The airship and camera-space guns are
procedural meshes. Muzzle geometry, physical projectile origin/direction, centered
sight, normal/focused FOV and resize share one presentation contract.

Battery events stay local. Only battery-owned aerial kills and bomb interceptions
earn credit; enemy blasts affect defended assets only. Every scheduled group,
threat, bomb and player shell must settle before resupply or victory. Loss and
abandonment terminate immediately. `DefenseResult` is a copied terminal snapshot,
never a `MissionResult`, pilot claim or flight report.

The menu shares settings and navigation conventions, not career state. Input,
pointer capture, rendering, audio and the dev-only diagnostic hook are released on
exit/restart. The world renderer starts asynchronously (`await createWorldRenderer`):
a session canceled while it starts disposes the renderer it gets. Session cancellation
disposes an in-progress renderer immediately, including while model requests are
blocked; late visuals remain disposal-guarded. A lost graphics device ends the battery;
a flight builds a new renderer and goes on, and ends only if that fails
([world.md](world.md#renderer-srcrender)). Both launcher directions reject overlapping
flight/defense sessions.


## Contracts

* `src/core/types.ts` — data types (AircraftSpec, entities, MissionDefinition, MissionResult, GameEvent, settings).
* `src/core/interfaces.ts` — module interfaces (SimModule, CombatSystem, AIController, WorldRenderer,
  AircraftVisual, AudioEngine, CampaignService, FlightLauncher, GameServices).
* `src/core/campaignTypes.ts` — career data (CareerPilot, SquadronInfo, DebriefReport, QuickMissionOptions).
* `src/core/defense.ts` — independent battery options, state, owned events, commands,
  terminal results and `DefenseLauncher`; `GameServices.defense` is optional.
* `src/render/defensePresentation.ts` — renderer-owned first-person aim/presentation
  seam, kept out of pure simulation contracts.

### Crew stations and bombs (D-086, docs/bombers.md)

* Every aircraft has crew stations, pilot first: where a crew member works from, the guns he
  fires (`spec.guns` indices) and their fields of fire (`FireArc` boxes in the body frame).
  Read them only through `crewStations(spec)` (`src/data/crew.ts`), which derives the pilot and
  one observer for types that don't list their own. `inFireArcs` tests a direction.
* Stations that share a `crewIndex` are one man, who fires one of them at a time.
* The player's aircraft keeps `controller: 'player'` wherever he sits. At a gunner station
  the game layer sets `AircraftEntity.stationInputs` (aim, fire, bomb release) and lets an AI
  controller fly; those inputs override the AI gunner at that station only.
* Bombs: `spec.bombs` is the load (included in `massLoaded`), `AircraftEntity.bombs` the
  count left per store. Release through `controls.releaseBomb` (pilot, AI) or
  `stationInputs.releaseBomb` (the player at the bombsight).
* The sim side (docs/sim.md "Gunners", "Twins", "Bombs"): combat runs one AI gunner per crew
  member, from `crewStations(spec)`. `setGunnerTarget(ac, id, station?)` and
  `getStationAim(ac, station)` are the gunners' API. The game layer calls `loadBombs(ac)`
  for a bombing sortie and fills `MissionResult` from `getBombStats(ac)`. The bombsight uses
  `predictBombImpact(ac, env)`, and the renderer draws `combat.bombs` (`BombView`).

## Commands

* `pnpm dev` — play at http://localhost:5173
* `pnpm test` — Vitest unit tests and CPU-only tool regressions at the same time; `pnpm typecheck`; `pnpm build`. CI runs the same tests on two machines
* `pnpm test:fast` — the unit tests without the minutes of simulated flight (`SIM_TESTS` in `vite.config.ts`), in a few seconds
* `pnpm check` — complete CPU gate: layout, typecheck, lint, all unit/tool tests, then production bundling; typechecks once
* `pnpm e2e` — Playwright browser tests (also run on each pull request, without a GPU: D-133); `pnpm e2e:soak` — 20-flight leak soak
* `gh workflow run browser-tests.yml --ref <branch>` — the same browser tests on GitHub's Macs, with a GPU and full graphics, for a pushed change to rendering, three.js or Vite (D-139)
* `gh run view <id>` — for a run of the browser tests, also each machine's total and slowest tests
* `pnpm build && pnpm preview --port 5325` then `pnpm prodcheck 5325` — production-build check
* `blender --background --factory-startup --python tools/blender/build_models.py` — regenerate models
* `pnpm test:tools` — only the Node-based `tools/dev/*.test.mjs` regressions

### Development feedback

Use the smallest check covering the changed behavior while editing; keep full
gates for integration/handoff. Pass selectors to a direct runner, not the chained
`test` or `check` command.

| Change / phase | Feedback command |
|---|---|
| Known pure-logic seam | `pnpm test:unit src/sim/airfieldDefense.test.ts` |
| Repeated edits at that seam | `pnpm test:watch src/sim/airfieldDefense.test.ts` |
| Everything but the simulated flights | `pnpm test:fast` |
| Explore import-graph dependants | `pnpm test:related src/sim/airfieldDefense.ts` |
| Node tooling | `node --test tools/dev/ab.test.mjs` |
| Input/UI behavior | `pnpm smoke:defense --port 5382`, then `E2E_PORT=5383 pnpm e2e tests/e2e/airfield-defense.spec.ts` |
| Integrated CPU gate | `pnpm check` |

`test:related` fails when it discovers zero test files. A mixed valid/absent
selector can still pass: report the discovered files/counts, not the requested
list. Import-graph selection does not track GLB/filesystem inputs or replace
explicit affected Node/browser tests. Prefer a known existing test file when
the seam is already identified; `-t` narrows behavior within that file.

Targeted results are not full-suite proof. Complete `pnpm test` and typechecking
(both included in `check`) before committing. Runtime changes still require the
full browser gate and inspected real-game evidence at integration, with the
existing single GPU worker/exclusive slot and a fresh strict-port server. Reuse
an owned browser/tab only for ad-hoc iteration, not Playwright server reuse.
Standalone `pnpm build`, CI and publication gates remain unchanged.
Keep the entire tracked checkout and Git state fixed during `pnpm test`/`pnpm check`,
including documentation edits and staging/commits: the Node differential regressions
snapshot repository-wide evidence and deliberately fail if it changes mid-scenario.


### Native gameplay smoke

From the owning task worktree, start a dedicated dev server and run the bounded
sequence against its explicit port:

```sh
RB2R_REPORTS_DIR=tools/dev/scratch/direct-playwright-qa/flight-reports pnpm dev --port 5382 --strictPort
pnpm smoke:defense --port 5382 --out tools/dev/scratch/direct-playwright-qa/smoke
```

The runner performs an initial launch and exact replay in one owned native
browser/context/page. It observes aim, mouse chords, keyboard fire/reload,
all three guns, wheel/F/slider ranging, pause/capture, desktop/narrow resize,
complete abort teardown and fresh replay state. It changes no simulation state.
Actual 1280×720 and 430×900 DPR-1 screenshots and checkpointed JSON accompany
browser-run failures; cleanup is awaited before exit. Invalid CLI arguments,
the human port 5173 and output paths/links escaping the workspace are refused
before launch. Keep the example's output directory task-specific in other jobs.
Readiness timings compare first launch and same-page replay under the current
load—not a controlled A/B or proof of a faster flight model.

`automationLaunchOptions()` is the sole native channel/headless/GPU policy,
including existing `PW_CHANNEL` and `E2E_SWIFTSHADER` choices. Fixed extra flags
(such as menu-audio autoplay) remain caller-specific. `withAutomationPage`
owns a fresh isolated context, installs controller isolation before page startup,
and closes its browser after its awaited callback; operation and cleanup failures
remain distinguishable. Use it for one bounded sequence, not as a daemon or a
replacement for regression server isolation.

### Performance checks

`tools/playtest/perf-check.mjs` measures the real game in headless Chrome. It starts and stops
its own dev server. Limits are in `tools/playtest/perf-limits.json`; exit 0 is within them,
1 over, 2 could not measure (which is never a pass). `--renderer webgpu` or `--renderer webgl` forces
a backend (the game's `?renderer=`); without it the game picks, as it does for a player, so run
both before calling a change of renderer done. `--ground computed` draws the ground pattern for every pixel, as before
the painted ground (visuals plan step 3; the game's `?ground=`).

- **`pnpm perf:flight`** (a minute; needs a GPU): the player flies a seeded twelve-aircraft
  dogfight, invulnerable, firing and changing views. It times the work inside every animation
  frame, because headless Chrome's 60 Hz interval hides any pause under 16 ms, and the gaps
  between frames, because a shader the GPU process compiles shows up only there. A run over a
  limit is repeated once and the check fails only if both do. It is GPU work: one job at a time.
  - **`--trace <dir>`** finds what a gap was. It records every thread of every Chrome process
    (`tools/playtest/chrome-trace.mjs`), and if the flight has a gap over 25 ms it prints the
    threads that were busy in it and keeps the recording, which ui.perfetto.dev opens. A longest
    task with far less processor time than length was waiting, not working. If every thread was busy
    far less than usual, Chrome sat idle: the game is not the cause, but Chrome's own scheduling,
    the GPU, macOS or another program could be. The printed clock time, in UTC, is for looking in
    `log show`, which uses the Mac's time zone.
  - **`--headed`** flies in a visible window, muted, so frames follow the real screen's refresh.
    Headless Chrome starts frames from a timer that now and then stalls for about 100 ms with all of
    Chrome idle ([Q-16](BACKLOG-ARCHIVE.md#q-16--rare-100-ms-gap-between-frames)), so confirm such a
    gap this way before looking for it in the game. Keep the window uncovered, and arrange it first:
    AGENTS.md "Headless by default".
  - **`--size 1512x860 --pixel-ratio 1.5`** draws as many pixels as a real window. The default,
    1280x720 at 1, is about a third of that, so it says little about the GPU. The graphics preset caps
    the pixel ratio (High 1.5, Ultra 2); the first line printed gives the pixels really drawn, and fps
    p50 and p95. A flight report's are the same but rounded to 0.5 ms of frame time (59.7 for a
    steady 60). Headless Chrome never goes above 60 fps, and at
    this size it drops frames that a visible window doesn't
    ([Q-17](BACKLOG-ARCHIVE.md#q-17--frame-rate-in-real-play)), so judge a large window with
    `--headed`.
- **`pnpm perf:counts`** (seconds with a GPU, minutes without): the same fight held still from
  its first frame, counted from six fixed cameras, then every effect set off at once to catch a
  shader that `prewarm` missed. It also lists the pipelines made while the flight loaded, and on WebGPU
  fails when more than `loadingBlocking` (`perf-limits.json`) were made the blocking way, which on a
  first load the graphics process compiles one after another ([world.md](world.md#warm-up)). It fails
  too on any pipeline made after loading, in parallel or not: what needs one is left out of the frames until it is built.
  The cameras are in `tools/playtest/perf-page.mjs`. Five follow
  the player; `woods` stands 60 m up beside Vert Galand aerodrome and its woods, the heaviest view
  known (8.1 million triangles on High, against about 1.2 in the fight). A view is counted once
  nothing is left to stream in and the counts have held for a second. Repeat runs and software
  rendering give identical counts, so the limits sit only 5% above them. After an intended
  increase, rerun with `--update` and give the reason in the commit.
- **`pnpm perf:layers`** (two or three minutes; needs a GPU and a quiet machine): what each part of
  the scene costs to draw, from the same cameras (`--views woods,low` picks some). For each view it
  draws bursts of 24 drawings, waits for the GPU once a burst, and draws "everything", then
  "everything but" the ground, trees, towns, clouds, effects, aerodromes, sea with rivers and roads,
  sky, aircraft, the shadow map or the glow and grade, and "everything" a second time. Each batch
  starts the list at a different part, so that none always has the same place in it. A part left
  out is hidden and its matrices are not updated, since three updates those of hidden objects too;
  the shadow map is kept from the last drawing, through the sun's own `shadow.autoUpdate`, which
  both renderers read. The table gives median ms a drawing with its spread over seven batches, what
  leaving each part out saves, draw calls and triangles; the same at a pixel ratio of 0.05, which
  leaves the cost of objects and triangles without that of pixels; and the main thread's ms for one
  drawing. The floor line is how far apart the two drawings of everything came out. A `?` marks a
  saving whose spread overlaps the whole's or that is under twice the floor, and warnings say when
  the spread of the whole is too wide to rank small savings or the two identical drawings came out
  further apart than their spreads. A negative saving is real
  when a part hides costlier ones behind it: the cockpit covers most of the ground. If a drawing in
  the middle of a burst of everything makes fewer draw calls or triangles than a game frame of the
  same view, the check stops with exit 2: the renderer drew some passes only once a frame
  (WebGPURenderer does, unless its frame is advanced for each drawing), and the times would be too
  low. Defaults to a
  real window, 1512x860 at 1.5; `--slow 6` slows the main thread to stand in for a weak processor,
  and `--json` keeps the figures. Two easier methods mislead: with the frame rate uncapped, frames
  overlap, so main-thread time includes waiting for the GPU; and the GPU timer query counts
  overlapping passes, so its parts add up to more than the whole. How it waits for the GPU and where
  it reads draw calls are the only parts that depend on the renderer, in `measureLayers`.

Both see shaders through `tools/playtest/graphics-probe.mjs`, which the leak soak also uses. It counts
WebGL programs linked and WebGPU pipelines created, named by `SHADER_NAME` or `SHADER_TYPE` or by the
pipeline's label, and the graphics devices made. Both modes print what it saw, and exit 2 if it saw no
device, or no shader built while the flight loaded: a blind probe would find no late shader whatever
the game did. WebGPU pipelines made with `createRenderPipelineAsync` or `createComputePipelineAsync`
compile without holding up a frame, so both modes list them apart and never fail on them. `tests/e2e/graphics-probe.spec.ts` shows it catching a leak and a late shader on WebGL 2
and on WebGPU; where WebGPU has no adapter, as when drawing in software, that half is skipped.

**First loads:** `pnpm exec node tools/playtest/first-load.mjs [--runs 3] [--renderer webgpu|webgl] [--dist <dir>]`
(a few minutes; needs a GPU and a quiet machine) builds the game and, in each of several new
headless Chromes, flies the same fight twice in one page and once more in a new page. Every shader is changed
a little for each run, so that no driver cache knows it: the first flight is a player's first after a release,
the second the next in that page, and the third a later visit. A plain reload measures
only warm loads, since Chrome and Metal keep compiled shaders between pages and browser starts. Run it after
changing what a flight loads or how it warms up.

Run `perf:counts` after changing anything drawn, and both after changing the frame loop, the
effects or what a flight loads. To compare two versions' frame times, alternate several runs of
each: single runs on a shared machine have pointed at the wrong cause (F-131).

### Comparing two builds' pictures

**`pnpm compare:builds --before <worktree> [--after <worktree>]`** draws the same fixed scenes in
two checkouts and writes, for each, one picture of before, after and their difference, plus
`index.html` (all of them) and `results.json` (mean and 99th-percentile difference in display
levels, and the share of pixels visibly different, measured after a 3×3 blur so a wire moved by a
pixel doesn't dominate; the number of pixels that differ at all; the largest mean difference of
any 16×16 block, and where it is, outlined in cyan on the difference picture; and the signed mean
difference of each colour channel, with a warning over 1 level, so an overall shift of brightness
or tint shows). `--max-diff <n>` exits 1 when more than 0.1% of a scene's pixels (`--max-share`) differ by more
than `n` levels, or when any 16×16 block's mean difference is over `--max-local` (on whenever
`--max-diff` is, default 12), since one missing aircraft is far under 0.1% of the picture. A scene may name
a subject (an aircraft, an effect) as a box; inside it, any 4×4 block's mean difference over
`--max-subject` (default 24) fails too, for an aircraft a few pixels across. How the limits were
chosen: with the aimed-at enemy hidden in a scratch build, the real game gave 16×16 blocks of 2.3
(at 3 km) to 18 (at 200 m) and subject blocks of 30 to 121; coverage-antialiased test pictures at
960×540 (`tools/dev/compare-builds.test.mjs`) give 16×16 blocks of 10 for crossing thin wires drawn a
third of a pixel apart, and 4×4 blocks of up to 23 for an aircraft's edges drawn half a pixel
apart. Each limit sits between the two. The Metal build compared with itself gives zero; no second
renderer could be measured (SwiftShader and ANGLE's OpenGL backend were too slow or hung), so
recheck both limits against the first WebGPU build's pictures.
It exits 2 when a scene couldn't be compared: either picture blank, a page error, an error in the
console (three.js reports shader failures there; `HARMLESS_CONSOLE` in `compare-lib.mjs` lists the
few allowed), or no WebGL or WebGPU context within 20 s. `--film <scene>` writes
one MP4 of both builds, one above the other, stepped at 30 frames a second on the held clock, and a
few stills for a pull request; it says how many frames came out identical. `--after-renderer webgpu|webgl`
forces the after build's backend, and its label says so; `--before-renderer` does so for the before build, and
`--before-ground` and `--after-ground computed|painted` set the game's `?ground=`, so one checkout can be compared with
itself. The full picture set takes
about 80 s with a GPU. `--list` shows the scenes, and
`--scenes` picks them by name or tag.

It starts a dev server in each checkout on a free port and holds each page's clock
(`performance.now`, animation frames, timers and `Math.random`), so a build compared with itself
matches exactly however fast the machine is. Once a scene's camera is in place and everything
has loaded, it lets 400 ms of held time pass with the flight frozen, so layers that redraw for
new data only after a wait (older builds' trees repack at most every 300 ms) have caught up. It reads pictures from page screenshots, never
from WebGL, so it works for a WebGPU build too. The scenes are in
`tools/playtest/compare-scenes.mjs`: the world harness (`dev/world.html`) for places, seasons,
weather and effects, the seeded fight of `perf:counts` for aircraft, the hangar page
(`dev/hangar.html`) for one aircraft close up, and Airfield Defense. Add a scene there for each new look.

### Exact CPU differential probes

Compare existing baseline/candidate checkouts with one scenario and one set of inputs:

```sh
pnpm exec node tools/dev/differential-probe.mjs --baseline /path/to/baseline --candidate . \
  --scenario tools/dev/scenarios/world-equivalence.mjs --input '{"seed":42}'
```

`geo-equivalence.mjs` is the leaf-TypeScript loader smoke; `world-equivalence.mjs`
loads the full terrain/land-use/front-line/road graph, warms rivers, aerodrome levels,
crater grids and roads identically, then snapshots deterministic observations. It
includes cold/warm cache evidence and copies observations before shared scratch can
be reused. Equal observations are evidence for these inputs, not a proof for every input.
`ai-equivalence.mjs` traces AI/sim combat (harness cases plus a SimCore quick mission)
for refactor-only changes, and `flight-equivalence.mjs` compares digests of whole flights
on missions of every type; see docs/ai.md "Tests" → "Refactor equivalence".
`flightmodel-equivalence.mjs` flies every aircraft at each flight model level, for changes to the
flight model. `scenery-equivalence.mjs` compares digests of the height field, front line, land use, rivers,
roads and crater grids across the sector and of finished terrain chunks, tree cells and town
tiles: run it with `world-equivalence.mjs` for changes in `src/world` or in the builders the
workers run. `sim-bench.mjs` times flights and those builders on both sides. Each
equivalence scenario fails, rather than reporting `equal`, when a case's event counts fall
below its declared minimums (docs/ai.md → "Coverage minimums").

`mission-equivalence.mjs` generates a fixed grid of missions: 1,820 career missions (the
eleven nation/date/squadron cases of `campaign.test.ts` and one whose aerodrome raids find no
field in reach × each difficulty × air and ground start × `missionsFlown` 0–24, plus altered-ace
and preferred-aircraft pilots, all from literal `CareerPilot`s with fixed `rngSeed`s) and 276
quick missions (every type × start position × three seeds; bombing also varies escorts and cloud;
seven further choices of side, ace, gunner's seat, date and numbers on every type). Run it before
merging any change to `src/campaign/` mission generation, with the baseline a detached worktree
at the merge base:

```sh
pnpm exec node tools/dev/differential-probe.mjs --baseline /path/to/merge-base --candidate . \
  --scenario tools/dev/scenarios/mission-equivalence.mjs \
  --input '{"suite":"all","seed":12345}' --timeout-ms 300000
```

`suite` is `career`, `quick` or `all`; the full report is about 43 MB because it inlines
both sides' missions, and `quick` alone is about 4 MB. A thrown case is recorded as
`{error}` so it shows as a difference, and `undefined` fields are encoded as
`{"$undefined":true}`. `equal` means the generated missions match for these inputs; a draw
added or reordered after the last one that shapes a mission changes nothing and stays
`equal`. A `different` verdict must match an intended content change named in the commit.
Untracked symlinks to directories (a linked `node_modules`) make the probe fail with
`EISDIR`, so don't link one into a scratch candidate.

A scenario is a native Node `.mjs` file default-exporting
`async function ({ load, input })`; use `await load('src/sim/flightModel.ts')` or another
root-relative module path for **all project imports**. Perform warmup/setup and
observations in that one function. There are no separate side-specific setup hooks.
Both workers use the same absolute scenario file and cloned JSON input, with fresh
process globals, scenario modules, dependency singletons and Vite SSR module graphs.
For programmatic use, import `compareRoots` from `tools/dev/differential-probe.mjs`
and pass `{ baseline, candidate, scenario, input, timeoutMs }` (timeout defaults to 60 s).

The JSON report records canonical roots, Git HEADs, dirty status, tracked diff and
untracked-file SHA-256 fingerprints, scenario SHA-256, inputs, complete observations,
worker exits/logs and the first differing path. Exit 0 means equal, 1 different,
2 failed; exceptions, nonzero worker exits, missing results and timeouts cannot pass.
Regression-test verdict failures include both workers' complete reports. CLI
exit-status failures include stdout, stderr, signal and spawn errors, so an
unexpected `failed` verdict does not hide the underlying worker diagnostics.
Return plain objects, dense arrays, strings, booleans, null and numbers. Advanced
IPC and `Object.is` comparisons preserve NaN, infinities and signed-zero identity;
CLI JSON represents special numbers as `{"$number":"NaN"}`, `"Infinity"`,
`"-Infinity"` or `"-0"` tags, while module results retain native numbers. The
`$number` object key is reserved to make this encoding unambiguous. Undefined,
accessors, class instances and cycles fail with an observation path instead of
silently losing data.

This tool intentionally does **not** create/check out refs, install dependencies,
invoke a browser or load project Vite config/plugins/`.env` files. Prepare detached
worktrees separately, and make their dependencies available before running. The
loader comes from the tool checkout's installed Vite, not TypeScript compiler
runtime APIs (TS7 no longer exposes `transpileModule`/`ScriptTarget`). Vite runs in
middleware mode without sockets/watchers; its cache is temporary and removed.
Do not edit either root or the scenario during a comparison; detected checkout
changes fail. Git evidence excludes ignored files and dependency contents, so keep
those fixed. Scenario helper imports must also stay fixed; load candidate project
modules through `load`, never through native scenario imports. Scenarios must seed
randomness and avoid clock/network/filesystem-dependent observations themselves.
