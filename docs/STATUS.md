# Status

Updated 2026-12-31 by the Claude Code integration session. STATUS is a plan, not proof:
confirm a claim in git or CI before relying on it. Update it in the same commit as the work
that changes Now or Next. History: [STATUS-ARCHIVE](STATUS-ARCHIVE.md).

## Live

- `bb00af7` deployed by [Actions run 52876088735](https://github.com/chrisvaillancourt/red-baron-2-reloaded/actions/runs/52876088735);
  live `prodcheck` OK (2026-12-30). Adds the refactors (#21–#23, #25–#37, [D-130](../DECISIONS.md)) and flight
  reports that say what limits the frame rate (#39, D-129). Previous: `ba1f81a` (joystick, terrain cliffs, stutter).

## Now

| Track | Branch | Next action |
|---|---|---|
| Joystick | live | Owner checks the Logitech Extreme 3D on the real stick ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)); so far only a simulated stick has flown. |
| Stutter | live | The pauses fixed in D-127 are gone, and the rare 100 ms gap between frames is not the game's: headless Chrome sat idle through it ([Q-16](BACKLOG-ARCHIVE.md#q-16--rare-100-ms-gap-between-frames)). Ten flights in a visible window at 1280×720 kept up with the 120 Hz screen without a late frame. At a real window size High ran at about 120 fps with no late frame, and the steady 30 fps in older human flights was almost certainly the browser's Energy Saver ([Q-17](BACKLOG-ARCHIVE.md#q-17--frame-rate-in-real-play)). |
| Refactors | live | Owner flies it. `pnpm demo:damage` sets off bullet holes, a fire, a lost wing, the red flash and a gunner following an enemy; it is on the branch `feat/damage-stage` (`a60755d`), so far only in the worktree `rb2r-refactor-all` on the owner's Mac. Also to look at: messages, sound, the map in flight, and the briefing map while the window is resized. For the game before the refactors, add `--port 5175 --root ../rb2r-refactor-main`, a worktree kept at `264b127` for this. Speed, still pictures and whole missions already match or beat that version ([D-130](../DECISIONS.md)). |
| — | — | Waiting on the owner's iPhone and Xbox playtest, which now includes a graphics check of the visuals pass ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)) and the Q-07 and Q-09 decisions. |

## Next

Each waits for the owner's word:

- **Do:** a pull request for `feat/damage-stage`, with a fix for the "500+Infinity" ammunition counter (H-43).
- **Do, after the owner has flown:** delete the sixteen merged branches `claude/nifty-meitner-wgh7ne*` on GitHub and the
  worktrees `rb2r-refactor-all` and `rb2r-refactor-main`.
- **Defer:** the bugs found during the refactors, H-35 to H-42, each until its trigger.

Other open contracts: [BACKLOG](BACKLOG.md). Visual follow-ups from the visuals pass are parked as H-32 to H-34 in
[DEFERRED-TODOS](DEFERRED-TODOS.md#historical-conditional-ideas-preserve-individually-do-not-redispatch).

## Blocked on the owner

- Q-07 pursuer calibration: needs rated human dogfight reports.
- Q-09 damage/career/raid policy decisions ([BACKLOG](BACKLOG.md#q-09-damage--damage-path-default)).
- Q-12 touch: physical iPhone/Safari acceptance.
- Q-13 controller: physical Xbox acceptance (USB and Bluetooth, Chrome and Safari).
- Q-10 CI runner migration: target 2027-01-31.
- Blood rewrite: approve Phase 0 and three other choices ([plan](BLOOD-REWRITE.md#decisions-for-the-owner)).
  To continue the work, start at [native/README](../native/README.md).
