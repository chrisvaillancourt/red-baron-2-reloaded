# Status

Updated 2026-12-29 by the Claude Code integration session. STATUS is a plan, not proof:
confirm a claim in git or CI before relying on it. Update it in the same commit as the work
that changes Now or Next. History: [STATUS-ARCHIVE](STATUS-ARCHIVE.md).

## Live

- `27ec8a2` deployed by [Actions run 42077273793](https://github.com/chrisvaillancourt/red-baron-2-reloaded/actions/runs/42077273793);
  live `prodcheck` OK (2026-11-05). Adds the visuals pass: post effects (D-123), cloud shadows
  (D-124), ground grain, engine exhaust haze, house facades, inside-out roofs and spires fixed,
  worn aerodromes. Evidence is in the merge commit's message. Previous: `dcb3961` (DOM unit
  tests in Vitest browser mode, D-120, and earlier work).

## Now

| Track | Branch | Next action |
|---|---|---|
| Joystick | `main` | Logitech Extreme 3D support merged 2026-12-29 (D-125), released with the row below. Owner checks it on the real stick ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)); so far only a simulated stick has flown. |
| Visual bugs and stutter | `main` | Terrain cliffs (D-126), floating aircraft parts and in-flight pauses (D-127) fixed and merged 2026-12-29; the owner flew the branch. Confirm the deploy with `prodcheck`, then move both rows to Live. Open question: does any stutter remain on a 120 Hz screen? `pnpm perf:flight` (2026-12-29) found no pause over 8 ms in six flights, but one of them, and two of three before the fix, had a single 80–100 ms gap between frames with no matching work in the game; cause unknown. Not covered: at 1512×860 and pixel ratio 1.5 a High frame takes about 9–10 ms of GPU time on the M3 Max, too long for a 120 Hz screen. |
| — | — | Waiting on the owner's iPhone and Xbox playtest, which now includes a graphics check of the visuals pass ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)) and the Q-07 and Q-09 decisions. |

## Next

Nothing ready; see Blocked on the owner. Open contracts: [BACKLOG](BACKLOG.md). Visual
follow-ups from the visuals pass are parked as H-32 to H-34 in
[DEFERRED-TODOS](DEFERRED-TODOS.md#historical-conditional-ideas-preserve-individually-do-not-redispatch).

## Blocked on the owner

- Q-07 pursuer calibration: needs rated human dogfight reports.
- Q-09 damage/career/raid policy decisions ([BACKLOG](BACKLOG.md#q-09-damage--damage-path-default)).
- Q-12 touch: physical iPhone/Safari acceptance.
- Q-13 controller: physical Xbox acceptance (USB and Bluetooth, Chrome and Safari).
- Q-10 CI runner migration: target 2027-01-31.
