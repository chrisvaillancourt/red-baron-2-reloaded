# Status

Updated 2026-12-30 by the Claude Code integration session. STATUS is a plan, not proof:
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
| Stutter | live | The pauses fixed in D-127 are gone, and the rare 100 ms gap between frames is not the game's: headless Chrome sat idle through it ([Q-16](BACKLOG-ARCHIVE.md#q-16--rare-100-ms-gap-between-frames)). Ten flights in a visible window at 1280×720 kept up with the 120 Hz screen without a late frame. Larger windows are not covered: at 1512×860 and pixel ratio 1.5 a High frame takes about 9–10 ms of GPU time on the M3 Max, too long for a 120 Hz screen. |
| — | — | Waiting on the owner's iPhone and Xbox playtest, which now includes a graphics check of the visuals pass ([checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)) and the Q-07 and Q-09 decisions. |

## Next

1. [Q-17](BACKLOG.md#q-17--frame-rate-in-real-play): record more about frame rate in flight reports,
   then let `perf:flight` fly at real window sizes. The last six saved human flights ran at about
   30 fps, cause unknown.

Other open contracts: [BACKLOG](BACKLOG.md). Visual follow-ups from the visuals pass are parked as H-32 to H-34 in
[DEFERRED-TODOS](DEFERRED-TODOS.md#historical-conditional-ideas-preserve-individually-do-not-redispatch).

## Blocked on the owner

- Q-07 pursuer calibration: needs rated human dogfight reports.
- Q-09 damage/career/raid policy decisions ([BACKLOG](BACKLOG.md#q-09-damage--damage-path-default)).
- Q-12 touch: physical iPhone/Safari acceptance.
- Q-13 controller: physical Xbox acceptance (USB and Bluetooth, Chrome and Safari).
- Q-10 CI runner migration: target 2027-01-31.
