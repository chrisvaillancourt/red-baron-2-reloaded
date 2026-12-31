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

| # | Pull request | Area | Change | Proof |
|---|---|---|---|---|
| 1 | [#27](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/27) | tools | This plan; whole-flight and scenery probes, a wider mission grid, a CPU benchmark | the probes catch deliberate one-digit changes |
| 2 | [#29](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/29) | sim | Split `combat.ts`; explicit firing solution instead of shared scratch; one aircraft table per step for bullet tests | combat, AI and flight probes, benchmark |
| 3 | [#35](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/35) | ai | Take collision avoidance, gunners' targets, formation keeping, bomb runs, take-off and landing, and going home out of the AI pilot; choosing and fighting a target stays there | AI and flight probes |
| 4 | [#30](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/30) | sim | Flight-model costs: skip ground contact far above the ground, one height lookup where there are two, cheaper calibration of a type at first use | flight probe, benchmark |
| 5 | [#31](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/31) | game | Mission objectives and outcomes as one rule per kind instead of one long `switch` | flight probe |
| 6 | [#32](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/32) | world | Cheaper terrain, front-line and forest queries; faster chunk, town and tree builders | scenery and world probes, benchmark |
| 7 | [#33](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/33) | render | One worker client instead of four. Fixes Airfield Defense hanging on its loading screen when a terrain worker fails | new failing test, browser run |
| 8 | [#34](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/34) | render | Terrain streaming on a real quadtree instead of string keys | recorded streaming path |
| 9 | [#22](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/22) | render | Merge the parts of aerodromes and ground targets that never move | `perf:counts`, pixel comparison |
| 10 | [#36](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/36) | ui | HUD and touch controls write to the page only when a value changes; `hud.ts` split by instrument | new HUD tests |
| 11 | [#25](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/25) | game | `input.ts` split into actions, shaping, mouse-aim and gamepad ownership, with key bindings looked up rather than searched | input tests |
| 12 | [#37](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/37) | game | `flightSession.ts` split: orders, time compression, sound, messages and scene handling leave the main loop | session tests, browser run |
| 13 | [#21](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/21) | campaign | One planner per mission type from a typed table; shared builders | mission probe |
| 14 | [#26](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/26) | ui | Map renderer: work out the parts that never change once; split by layer | recorded canvas calls |
| 15 | [#28](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/28) | render | Merge the fixed parts of each aircraft, on top of 9 | `perf:counts`, pixel comparison of every type |
| 16 | [#23](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/23) | all | Remove dead code and duplicated setup | typecheck, tests, probes |

## Merging

They can go in any order, one by one, except for two pairs: #22 before #28, and #33 before #34.
The second of each pair is based on the first one's branch, so once the first is merged, delete
its branch (GitHub then points the second at `main`) or change the base by hand. Otherwise the
second is merged into the old branch and never reaches `main`. Merge the first of a pair with a
merge commit, as this repository usually does: after a squash, the second can conflict with it.

## Checked on the Mac

On 2026-12-30, on the M3 Max with all sixteen merged onto `264b127`, against `264b127` alone:

| What | `main` | All merged |
|---|---|---|
| Whole frame, script and GPU, High at 1512×860 and pixel ratio 1.5 | 8.3–9.9 ms | 7.0–8.1 ms |
| Script per frame in flight, median and slowest 1% | 3.4 and 5.2 ms | 2.8 and 4.4 ms |
| Memory allocated in flight | 25 MB/s | 18 MB/s |
| Loading a twelve-aircraft flight | 1.9 s | 1.4 s |

- `pnpm e2e` passes, the seven tests that a cloud session can't run fast enough included. So does
  `pnpm e2e:soak`, with the same memory use as `main`.
- Fifteen still views on Low differ from `main` in at most one faint pixel, or not at all, apart
  from the map, which differs as much between two runs of `main`. They cover an aerodrome, targets
  intact and destroyed, the bombsight, the gunners' seats, the orders card and the map.
- `pnpm perf:flight` at this window size drops to 30 fps for some seconds, on `main` too. That is
  headless Chrome ([Q-17](BACKLOG-ARCHIVE.md#q-17--frame-rate-in-real-play)), not the frame's cost.

Still to check, because only a person can:

| Check | For |
|---|---|
| Xbox controller, Extreme 3D stick (centring, lever, handing over to the mouse), mouse-aim | #25, #36 |
| iPhone or iPad: slider, pads, held buttons, rotation | #36 |
| Sound, by ear | #37 |
| One dogfight by hand: damage flash, messages, bullet holes, a wing coming off, gun rings following their gunners | #28, #29, #36 |

## Probable bugs found, not fixed

A refactor shouldn't change how the game plays, so these were left alone. Move the ones worth
keeping to [DEFERRED-TODOS](DEFERRED-TODOS.md) before this file is deleted. All were read in the
code of `f394e60`; those marked * were also seen happening.

In flight:

- **Gusts are frozen.** Turbulence should change with time, but `SimCore` never calls
  `env.advance()`, so gusts vary only with position. Fixing it changes every flight slightly.
- **Near misses are silent.** Nothing calls `audio.updateBullets()`, which plays the whizz of
  bullets going past.
- **Losing the controller shows a message but doesn't pause the flight.** Input reports the loss
  through `consumeGamepadLoss()` and leaves pausing to the session, which never asks.
- A gun dimmed in the pilot's seat stays dimmed at the gunner's station (B.E.2c, Farman F.40,
  Voisin III). *
- The flight recorder logs the AI pilot's phase as `?` when he took over partway along the
  route: the wrapper in `SimCore` doesn't pass `phase` on.
- While one of the finest chunks is missing, the terrain can draw a 65 km chunk in place of all
  the detail there: 12 of 3,600 frames in a simulated minute. *

Missions and menus:

- With `startOnGround`, "destroy aircraft" objectives usually fail within the first half second,
  because targets over 15 km away over their own lines count as escaped. * Only tools and tests
  use it today.
- `mission-end` is sent after its listeners have been removed, so nothing can react to it.
- The quick mission screen restores a saved mission type without checking that it still exists.
- A quick dogfight moved up to 8 km by cloud keeps the home aerodrome of its first position.
- Map: the box for "Corrected to…" is too small for its text, the "5 km" label crosses its box,
  and aerodromes off the sheet get a name at the edge without a symbol. *

Resources:

- Leaving while aircraft are still loading never releases the ones already loaded.

## What stays as it is

These were considered and left alone, because they were already decided or measured:
the height cache, the order of a simulation step and of spawning, a spatial index for aircraft
(too few of them), the two values of g and the two Gaussian draws (results depend on them),
tactics behind flags, the sound engine (well divided already, and only an ear can check it), the teardown order of a flight ([D-055](../DECISIONS.md)), lazy chunk
boundaries, streaming budgets, shader prewarming, the terrain shader and splitting
`core/types.ts`.
