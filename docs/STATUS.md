# Status

Updated 2027-01-01 by the Claude Code integration session. STATUS is a plan, not proof:
confirm a claim in git or CI before relying on it. Update it in the same commit as the work
that changes Now or Next. History: [STATUS-ARCHIVE](STATUS-ARCHIVE.md).

## Live

- A merge to `main` deploys if it can change the game (D-140), so the newest successful
  [deploy run on `main`](https://github.com/chrisvaillancourt/red-baron-2-reloaded/actions/workflows/deploy.yml?query=branch%3Amain+event%3Apush+is%3Asuccess)
  is the same game as the live one, and this list can be one merge behind.
- #91: clouds are heaps you can fly around, hide behind and disappear into, and the AI sees the same shapes ([D-154, D-155](../DECISIONS.md)).
  Phones, Low and Medium draw soft puffs on the same shapes.
- #88: trees with leaves on High and Ultra on a computer ([D-151](../DECISIONS.md)).
- #87: snow, frost, thaw and wet ground by the date, and crops that differ ([D-153](../DECISIONS.md)).
- #84: shadows of trees, hedges and houses out to 4 km, and fire that lights what is near it ([D-149, D-150](../DECISIONS.md)).
- #89 and #92: on a computer the first flight after an update loads in 2.6 s instead of 12; phones load as before ([D-156](../DECISIONS.md)).
- #74: the game draws with WebGPU, and with WebGL 2 where a browser has none; the ground is painted once instead of in every frame
  ([D-144, D-145, D-146](../DECISIONS.md)). `?renderer=webgl` forces the fallback.
- #85: the sun's glare fades out without a ring and no longer shines through an overcast, for the player and the AI ([D-073](../DECISIONS.md)).
- #75: towns with streets, squares and gardens, and hedges along the fields ([D-147](../DECISIONS.md)). Aerodromes in use are clear of houses.
- #73: watch a flight again from the debrief, from any camera and at any speed, and take pictures in photo mode
  ([D-143](../DECISIONS.md)).
- #76: finer aircraft and cockpits, with a gunsight that no longer hides the target ([D-148](../DECISIONS.md)).
- #71 and #72: the first step of the [visuals plan](visuals.md). Trees out of view are no longer drawn, far-off aircraft are one simple shape, and
  woods in the distance no longer turn into flat patches ([D-142](../DECISIONS.md)). New tools measure the scene (`pnpm perf:layers`) and show two versions
  side by side (`pnpm compare:builds`).
- #68: a flight pauses when the controller flying it disconnects, a near miss no longer heals a wounded pilot, and gusts change
  with time, which makes the air rougher and bombing raids harder ([D-141](../DECISIONS.md)).
- #66: the browser tests can be started by hand on GitHub's Macs (D-139), and every run of them ends with its slowest tests (D-138).
- #63 and #64: shorter waits for checks. CI tests on two machines, `pnpm test` runs its halves at once and `pnpm test:fast` is new
  (D-138), and without a GPU the browser tests draw only what a test looks at (D-139). No game code changed.
- #57, #58 and #60: a linter ([D-135](../DECISIONS.md)), a formatter (D-136), and the sixteen most complicated functions split, with
  a limit on new ones (D-137). The game plays the same. Live `prodcheck` OK after each (2027-01-01).
- #51 to #54: the gun fixes, the sound of bullets passing close, and the browser tests on every pull request
  ([D-133](../DECISIONS.md)). Before them,
  `91dad8c`: three.js r188 (#48), what a fresh clone needs (#49), bomb targets that stay together (#50), and Blender pinned
  with a weekly check for vulnerable tools (#47); live `prodcheck` OK (2026-12-31),
  `2c72ea3`: CI on Ubuntu 26.04 (#44) and the dependency reminder (#45),
  `f839bec`: development tools updated (#43), `f215aca`: unlimited ammunition
  shown as ∞ (#42), `b12113c`: the damage demo and a fixed ammunition counter (#41), and `bb00af7`: the refactors (#21–#23, #25–#37, [D-130](../DECISIONS.md)) and flight reports that say what limits the
  frame rate (#39, D-129). Previous: `ba1f81a` (joystick, terrain cliffs, stutter).

## Now

| Track | Branch | Next action |
|---|---|---|
| Stutter | live | The pauses fixed in D-127 are gone, and the rare 100 ms gap between frames is not the game's: headless Chrome sat idle through it ([Q-16](BACKLOG-ARCHIVE.md#q-16--rare-100-ms-gap-between-frames)). Ten flights in a visible window at 1280×720 kept up with the 120 Hz screen without a late frame. At a real window size High ran at about 120 fps with no late frame, and the steady 30 fps in older human flights was almost certainly the browser's Energy Saver ([Q-17](BACKLOG-ARCHIVE.md#q-17--frame-rate-in-real-play)). |
| Refactors | live | Owner flies it. `pnpm demo:damage` sets off bullet holes, a fire, a lost wing, the red flash and a gunner following an enemy. Also to look at: messages, sound, the map in flight, and the briefing map while the window is resized. For the game before the refactors, make a worktree of `264b127` with `git worktree add --detach ../rb2r-refactor-main 264b127`, run `sfw pnpm install` there, and add `--port 5175 --root ../rb2r-refactor-main` to the demo. Speed, still pictures and whole missions already match or beat that version ([D-130](../DECISIONS.md)). |
| Visuals | a branch for each step | The owner said on 2027-01-01 to work through the [visuals plan](visuals.md), with before and after examples in each pull request, and that pull requests may be merged once ready. Every step has gone live, with a few parts left: WebGPU with a WebGL 2 fallback and the ground painted once (steps 1 to 3, [#74](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/74)), clouds ([#91](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/91)), far shadows and fire ([#84](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/84)), snow, fields and leafy trees ([#87](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/87), [#88](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/88)), towns and hedges, finer aircraft, and the replay and photo mode. On the owner's iPhone on High, all of it together ran a little faster low over woods than the version before #84 (12.5, 15.7 and 17.5 ms of graphics time a frame against 15.7, 18.7 and 18.8, taken in turns, 2027-01-02). Next, for the owner to choose: soft contact shading (step 5), sunlight through the wings, oil and torn fabric (step 8), shrubs along wood edges and snow on trees (H-60, H-75), bigger wreck fires (H-54), and the full clouds on phones (H-85). The live world behind the menus works but is held ([H-81](DEFERRED-TODOS.md#historical-conditional-ideas-preserve-individually-do-not-redispatch)). One crash at the first WebGPU start on the iPhone never came back; the owner set it aside. To try a branch on a phone: `pnpm preview:phone` in its checkout; it saves flight reports to `playtests/inbox/`. |
| — | — | Waiting on the owner's iPhone and Xbox playtest, which now includes a graphics check of the visuals pass ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)) and the Q-07 and Q-09 decisions. |

## Next

Each waits for the owner's word:

- **Defer, best after #74 merges:** nine follow-ups from the owner's iPhone playtest of 2027-01-01, Q-18 to Q-26 in the
  [BACKLOG](BACKLOG.md#iphone-playtest-2027-01-01): touch controls that fit the seat, Fire drops bombs, easier aiming on a
  phone, the AI in any seat, settings in flight, unlimited bombs, heavier anti-aircraft fire,
  a bomb camera, and silence while paused (Q-26, a small fix to do first).
- **Defer:** softer gusts or a steadier bomb run (H-47), if raids prove too hard or the air too rough.
- **Defer:** the other bugs found during and after the refactors, H-39 to H-42, each until its trigger.

Other open contracts: [BACKLOG](BACKLOG.md). Visual follow-ups from the visuals pass are parked as H-32 to H-34 in
[DEFERRED-TODOS](DEFERRED-TODOS.md#historical-conditional-ideas-preserve-individually-do-not-redispatch).

## Blocked on the owner

- Q-07 pursuer calibration: needs rated human dogfight reports.
- Q-09 damage/career/raid policy decisions ([BACKLOG](BACKLOG.md#q-09-damage--damage-path-default)).
- Q-12 touch: physical iPhone/Safari acceptance.
- Q-13 controller: physical Xbox acceptance (USB and Bluetooth, Chrome and Safari).
