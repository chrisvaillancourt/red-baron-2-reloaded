# Status

Updated 2026-12-29 by the Claude Code integration session. STATUS is a plan, not proof:
confirm a claim in git or CI before relying on it. Update it in the same commit as the work
that changes Now or Next. History: [STATUS-ARCHIVE](STATUS-ARCHIVE.md).

## Live

- `ba1f81a` deployed by [Actions run 52635940145](https://github.com/chrisvaillancourt/red-baron-2-reloaded/actions/runs/52635940145);
  live `prodcheck` OK (2026-12-29). Adds Logitech Extreme 3D joystick support (D-125), the
  terrain cliff fix (D-126), aircraft parts that no longer float, flights without shader and
  sound pauses (D-127), and cloud session setup (D-128). Previous: `27ec8a2` (the visuals pass).

## Now

| Track | Branch | Next action |
|---|---|---|
| Joystick | live | Owner checks the Logitech Extreme 3D on the real stick ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)); so far only a simulated stick has flown. |
| Stutter | live | The pauses fixed in D-127 are gone: `pnpm perf:flight` found none over 8 ms in seven flights. A rare 100 ms gap between frames remains, cause unknown: see Next. Not covered: a 120 Hz screen. At 1512×860 and pixel ratio 1.5 a High frame takes about 9–10 ms of GPU time on the M3 Max, too long for one. |
| — | — | Waiting on the owner's iPhone and Xbox playtest, which now includes a graphics check of the visuals pass ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)) and the Q-07 and Q-09 decisions. |

## Next

1. [Q-16](BACKLOG.md#q-16--rare-100-ms-gap-between-frames): find the cause of the rare 100 ms gap
   between frames by tracing about ten flights on a quiet Mac.

Other open contracts: [BACKLOG](BACKLOG.md). Visual
follow-ups from the visuals pass are parked as H-32 to H-34 in
[DEFERRED-TODOS](DEFERRED-TODOS.md#historical-conditional-ideas-preserve-individually-do-not-redispatch).

## Blocked on the owner

- Q-07 pursuer calibration: needs rated human dogfight reports.
- Q-09 damage/career/raid policy decisions ([BACKLOG](BACKLOG.md#q-09-damage--damage-path-default)).
- Q-12 touch: physical iPhone/Safari acceptance.
- Q-13 controller: physical Xbox acceptance (USB and Bluetooth, Chrome and Safari).
- Q-10 CI runner migration: target 2027-01-31.
- Blood rewrite: approve Phase 0 and three other choices ([plan](BLOOD-REWRITE.md#decisions-for-the-owner)).
  To continue the work, start at [native/README](../native/README.md).
