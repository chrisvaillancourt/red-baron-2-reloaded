# Refactor plan

Written 2026-12-30 against `f394e60`. The goal is a codebase that is easier to change, with
better data structures and algorithms where they pay, and no loss of speed or change in how
the game plays. Each numbered item is one pull request against `main`, or against the item it builds on. Delete this file when
the last one is merged or dropped.

## What the survey found

**The code is in good shape, but a handful of files do too much.** Tests, layering rules and
exact comparison tools were already here. The trouble sits in the biggest files:
`ai/controller.ts` (2,188 lines, one class), `sim/combat.ts` (1,325), `game/flightSession.ts`
(1,066), `game/input.ts` (1,009), `ui/map/mapRenderer.ts` (851) and `campaign/missionGen.ts`
(849). The costly part isn't length but hidden links: results passed through shared scratch
vectors, long `switch` statements that set shared variables, and state that several unrelated
behaviours write.

**The simulation isn't what limits frame rate.** Measured on the cloud VM (4 cores, no GPU):

| What | Cost |
|---|---|
| Simulation, 12-aircraft dogfight | 5.7 ms per simulated second, about 0.1 ms per frame at 60 Hz |
| Main-thread JavaScript per frame, High | about 9 ms here, nearly all of it three.js submitting draw calls |
| Draw calls, cockpit view on High | 1,001, of which 272 are the buildings, tents and parked aircraft of nine aerodromes and over half are aircraft |
| Terrain chunk / town tile / tree cell, in a worker | 9.6 ms / 49 ms / 1.4 ms each; a flight loads about 265 chunks before it starts |
| Sound synthesis while a flight loads | about 460 ms on the main thread |

So a faster simulation helps tests, soaks, time compression and phones. Frame time depends on
fewer draw calls and less work for three.js on objects that never move. Loading time depends
on the scenery builders.

## Rules for every pull request

- No change in behaviour unless the title says `fix`. Simulation, AI, mission and scenery
  changes must report `equal` against `main` from the
  [exact probes](ARCHITECTURE.md#exact-cpu-differential-probes).
- One idea each, based on `main` rather than on each other wherever possible, and each owns
  its own files, so they can be merged in any order or dropped one by one.
- Moves and changes are separate commits.
- What the cloud can't check (frame times, stutter, touch, gamepad, sound) is listed in the
  pull request for the Mac.

## Pull requests

| # | Area | Change | Proof |
|---|---|---|---|
| 1 | tools | This plan; whole-flight and scenery probes, a wider mission grid, a CPU benchmark | the probes catch deliberate one-digit changes |
| 2 | sim | Split `combat.ts`; explicit firing solution instead of shared scratch; one aircraft table per step for bullet tests | combat, AI and flight probes, benchmark |
| 3 | ai | Take collision avoidance, gunners' targets, formation keeping, bomb runs, take-off and landing, and going home out of the AI pilot; choosing and fighting a target stays there | AI and flight probes |
| 4 | sim | Flight-model costs: skip ground contact far above the ground, one height lookup where there are two, cheaper calibration of a type at first use | flight probe, benchmark |
| 5 | game | Mission objectives and outcomes as one rule per kind instead of one long `switch` | flight probe |
| 6 | world | Cheaper terrain, front-line and forest queries; faster chunk, town and tree builders | scenery and world probes, benchmark |
| 7 | render | One worker client instead of four. Fixes Airfield Defense hanging on its loading screen when a terrain worker fails | new failing test, browser run |
| 8 | render | Terrain streaming on a real quadtree instead of string keys | recorded streaming path |
| 9 | render | Merge the parts of aerodromes and ground targets that never move | `perf:counts`, pixel comparison |
| 10 | ui | HUD and touch controls write to the page only when a value changes; `hud.ts` split by instrument | new HUD tests |
| 11 | game | `input.ts` split into actions, shaping, mouse-aim and gamepad ownership, with key bindings looked up rather than searched | input tests |
| 12 | game | `flightSession.ts` split: orders, time compression, sound, messages and scene handling leave the main loop | session tests, browser run |
| 13 | campaign | One planner per mission type from a typed table; shared builders | mission probe |
| 14 | ui | Map renderer: work out the parts that never change once; split by layer | recorded canvas calls |
| 15 | render | Merge the fixed parts of each aircraft, on top of 9 | `perf:counts`, pixel comparison of every type |
| 16 | all | Remove dead code and duplicated setup | typecheck, tests, probes |

## What stays as it is

These were considered and left alone, because they were already decided or measured:
the height cache, the order of a simulation step and of spawning, a spatial index for aircraft
(too few of them), the two values of g and the two Gaussian draws (results depend on them),
tactics behind flags, the sound engine (well divided already, and only an ear can check it), the teardown order of a flight ([D-055](../DECISIONS.md)), lazy chunk
boundaries, streaming budgets, shader prewarming, the terrain shader and splitting
`core/types.ts`.
