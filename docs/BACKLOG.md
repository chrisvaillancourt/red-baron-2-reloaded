# Backlog contracts

This file holds one contract for each open item: what it is for, how we will know it is
done, what it won't do, and what it waits on. It is not a queue: [STATUS](STATUS.md) owns
Now and Next and decides what runs. Receipts, run logs, review history, closed items and
superseded policy are in [BACKLOG-ARCHIVE](BACKLOG-ARCHIVE.md). Untriggered ideas and
upstream harness conditions stay in [DEFERRED-TODOS](DEFERRED-TODOS.md).

## Operating decisions

- Check STATUS Now/Next and confirm claims in git or CI before dispatch; this file does not override STATUS.
- Work-in-progress limits are in AGENTS.md "Work in progress".
- Use isolated workspaces and exact base SHAs. One owner for each shared production file; freeze pursuer/damage policy during tactics comparisons. One exclusive GPU verification slot.
- Ready work requires observable acceptance and satisfied prerequisites. Blocked work names its unblock condition; deferred work names a trigger or date.
- Prioritize release safety, reproduced player problems, enabling work, repeated friction, then conditional polish. Refactor locally where duplicated knowledge is already causing errors; do not build speculative frameworks.
- Record committed, reviewed, integrated, deployed and release-verified separately. No task-branch handoff implies deployment.
- Baseline numbers identify commit, seeds/settings, cohort and command. Same-SHA A/B runs establish reproducibility, not improvement. CPU surveys do not replace human ratings or actual-browser evidence.

## Q-07 — Human-like pursuer calibration

**Goal.** Fit the human-like pursuer to comparable, rated human fixed-gun evidence, so
surveys that use it reflect how real players shoot.

**Acceptance.**
- The fit is trained and evaluated on comparable cohorts: aim-bearing default dogfights
  with settings, build and human provenance, rounds, and ratings or notes.
- A held-out evaluation cohort reports error and limitations, at appropriate repetitions.

**Non-goals.**
- Battery raids, balloon runs and synthetic pilots as substitutes for human dogfights.
- A pooled percentage from mixed, unrated or provenance-unknown reports, or a
  training/holdout split of today's tiny default-flight counts.
- Changing the fit during tactical A/Bs, which freeze it.

**State.** Blocked on the owner: rated human dogfight reports, as a provenance-confirmed
cohort with enough firing opportunities for a meaningful held-out comparison.
TODO(owner): how many reports or rounds count as "enough" is not defined.

**Evidence.** [Calibration evidence gate](BACKLOG-ARCHIVE.md#calibration-evidence-gate-q-07),
[report inventory](BACKLOG-ARCHIVE.md#report-inventory-and-replay),
[AI human-like pursuer](ai.md#human-like-pursuer-srcaihumanaimts), D-087.

## Q-08-TUNING — Bomber pacing and interception tuning

**Goal.** Change formation speed, catch rate or escort pacing only after a measured,
reproducible issue gets an owner-approved behavioral target. The Q-08 measurement is done.

**Acceptance.**
- Controlled and production evidence are kept separate, covering both relevant load
  states and fixed cohorts.
- Aircraft historical performance is preserved unless separately authorized.

**Non-goals.** Guaranteeing that every scout catches every bomber.

**State.** Deferred until a fresh revisioned measurement identifies a reproducible issue
and the owner approves a behavioral target. TODO(owner): no target has been named.

**Evidence.** [Q-08 measurement](BACKLOG-ARCHIVE.md#q-08--bomber-pacing-and-interception-measurement-only),
[bombers](bombers.md), D-093/D-098/D-099.

## Q-08-HUMAN — Bomber pacing: human difficulty and visual feel

**Goal.** Establish how hard bomber interception is for people and how formations look,
which CPU pacing data cannot show.

**Acceptance.** An explicit human or visual cohort with screenshots, reported separately
from reproducibility equality and simulation metrics.

**Non-goals.** Human-difficulty or visual claims drawn from CPU pacing data.

**State.** Deferred until comparable real player reports or ratings exist, or an in-engine
inspection is separately scheduled.

**Evidence.** [bombers](bombers.md),
[raid baseline](BACKLOG-ARCHIVE.md#frozen-baseline-fairness-and-raids).

## Q-09-DAMAGE — Damage-path default

**Goal.** Decide the damage-path default; it is off today.

**Acceptance.**
- Evidence under both rules, across cohorts, plus human feel supports the selected default.
- All affected callers and docs state the policy truthfully.

**Non-goals.** Treating tooling (F-57/F-58) or telemetry as approval to change the default.

**State.** Blocked on the owner: select the default and measurable acceptance before any
flag change.

**Evidence.** D-089, [sim](sim.md),
[debt dispositions](BACKLOG-ARCHIVE.md#debt-dispositions).

## Q-09-SPONGE — Bullet-sponge feel

**Goal.** Agree on a target for how much punishment aircraft absorb, and which lever
(tail damage, hitbox or g-limit) may move it.

**Acceptance.** Real comparisons against both pursuers and across cohorts, plus rated play,
show the agreed effect.

**Non-goals.** Silently changing unrelated airframe performance.

**State.** Blocked on the owner: comparable human complaints or ratings, and an explicit
choice of feel and allowed lever.

**Evidence.** D-089, [sim](sim.md), [AI](ai.md).

## Q-09-DAY — Day-bomber career eligibility

**Goal.** Decide whether the Gotha and O400 are eligible as day bombers in careers. This is
an undecided historical policy, not a proven bug.

**Acceptance.**
- Builder and service pools, UI, persistence and invariants agree on the choice.
- Old saves are exercised.

**Non-goals.** Inferring career eligibility from the all-seven-carrier Quick measurements.

**State.** Blocked on the owner: choose historical day/night eligibility and the resulting
career scope.

**Evidence.** [bombers](bombers.md), `src/campaign/squadronUtil.ts`,
[debt dispositions](BACKLOG-ARCHIVE.md#debt-dispositions).

## Q-09-RAID-ENEMY — Bombing-raid enemy restriction

**Goal.** Decide whether bombing-raid enemies are restricted to fighters. Selection is
unrestricted today; this is a historical policy question.

**Acceptance.** Programmatic builders, persisted options and the UI enforce the same
chosen policy.

**Non-goals.** UI-only filtering.

**State.** Blocked on the owner: an explicit raid-enemy policy.

**Evidence.** [STATUS archive](STATUS-ARCHIVE.md), `src/ui/screens/quick.ts`,
[campaign](campaign.md).

## Q-12 — High-end modern iPhone playability

**Goal.** The game plays well on a recent Pro-class iPhone in Safari with touch alone. The
touch browser path is published; what remains is acceptance on a physical device.

**Acceptance.** On the device:
- Record model, iOS/Safari version, viewport/orientation and graphics preset.
- Touch-only flight, camera, fire, throttle and crew controls work without keyboard, mouse
  or controller; desktop controls are retained.
- Menus, briefing, HUD, options and debrief fit landscape safe areas with readable touch
  targets; rotation and browser chrome are handled.
- Quick Mission and career run from start through flight, debrief, save and reload,
  including repeated sorties, app switching, backgrounding and resume, and WebAudio unlock.
- A representative 15-minute flight measures the frame-time distribution, stalls, memory
  and thermal behavior before the mobile preset is chosen. Provisional target: stable
  30 FPS minimum, aiming for 60 FPS on high-end hardware; the exact device/quality budget
  comes from this study.

**Non-goals.** Desktop device emulation as acceptance; promising desktop Ultra or
inferring performance from emulation; claiming mobile support before this passes.

**State.** Blocked on the owner: physical iPhone playtest. It began on 2027-01-01 with the #74 build; what
it found about the controls is in [Q-18 to Q-20](#q-18--touch-controls-that-fit-the-seat).

**Evidence.** [Original contract](BACKLOG-ARCHIVE.md#q-12--high-end-modern-iphone-playability),
[implemented browser path](BACKLOG-ARCHIVE.md#implemented-browser-path-cycle-two).

## Q-13 — Xbox controller coverage and ergonomics

**Goal.** A modern Xbox controller works well for all common controls, not just basic
stick input. The software is merged (`04ddbae`); what remains is acceptance on a physical
controller.

**Acceptance.** With a real Xbox controller:
- Record model, transport (USB and Bluetooth), OS and browser (Chrome and Safari).
- Controller-only play runs menu → flight → crew, bombs, views and orders → debrief and
  replay.
- Disconnect/reconnect, sleep and focus loss behave; multiple pads are tested when
  available. Unavailable cases are left marked unverified.
- Explicit findings on whether the controls are comfortable and repeatable (feel).

**Non-goals.** Remapping, sensitivity, inversion or controller-selection options
([Q-13-OPTIONS](#q-13-options--controller-preference-options)); `src/core` contract
changes; treating browser stubs as hardware evidence.

**State.** Blocked on the owner: physical Xbox playtest (planned for 2026-11-04).

**Evidence.** Merge `04ddbae` (its message), D-113,
[original contract and finish plan](BACKLOG-ARCHIVE.md#q-13--xbox-controller-coverage-and-ergonomics).

## Q-13-OPTIONS — Controller preference options

**Goal.** Add remapping, sensitivity, look-inversion or controller-selection preferences
only if a real device need shows the existing ones fall short.

**Acceptance.** A justified, bounded settings contract with its lifecycle and caller
migration.

**Non-goals.** Treating keyboard rebinding as pad remapping, or mouse sensitivity as pad
sensitivity.

**State.** Deferred until a reproducible physical or accessibility need shows that the
existing enablement, deadzone, pitch inversion and stable standard owner cannot suffice.
The Logitech Extreme 3D was one such need: its buttons can be reassigned
([game.md](game.md#flight-stick)). Standard controllers still have a fixed layout.

**Evidence.** `src/core/settings.ts`,
[Q-13 history](BACKLOG-ARCHIVE.md#q-13--xbox-controller-coverage-and-ergonomics).

## Q-13-FOLLOWUPS — Controller polish follow-ups

**Goal.** Fix the small controller issues deferred from the Q-13 finish.

**Acceptance.**
- Pressing B and View in one frame toggles the map once.
- Hint timing under time compression and faint D-pad glyphs are addressed.
  TODO(owner): no observable check was given for these two.

**Non-goals.** Anything beyond these three issues; new controller options (Q-13-OPTIONS).

**State.** Deferred until the next controller change.

**Evidence.** [Finish plan](BACKLOG-ARCHIVE.md#finish-plan--2026-11-04).

## iPhone playtest, 2027-01-01

Q-18 to Q-26 come from the owner's playtest on an iPhone on 2027-01-01. None is about the build
under test (#74). The code was read at `0a87f29`. For all nine:

- **State:** each waits for the owner's word. Building them after #74 merges is a suggestion: #74
  rewrites parts of `src/game/flightSession.ts`, which several of them would also change.
- **Suggested order:** Q-26, a small fix, then Q-18 with Q-19, Q-23, Q-22, Q-24, Q-25, Q-21. Q-20 starts with a trial
  on the owner's phone, so it can run beside them.

## Q-18 — Touch controls that fit the seat

**Goal.** On a touch screen, show only the controls that do something in the seat and view the
player is in. Reported: flight controls while playing as the rear gunner.

**Findings.** Confirmed. `src/ui/touchControls.ts` shows one fixed set and changes only the seat's
name. Away from the pilot's seat the AI flies (D-090), so these are dead:

| Control | Pilot | At a gun | Bombsight |
|---|---|---|---|
| Stick / aim | flies | aims the gun | swings a gun you can't see |
| Look | works in the cockpit view | works in the gunner view | does nothing |
| Fire | works, if the pilot has guns | works | fires that unseen gun (Q-19) |
| Rudders, Throttle | work | do nothing | do nothing |
| Blip | works on rotary engines only | does nothing | does nothing |

**Approach.** Add what the player controls (pilot, gun or bombsight) to `TouchControlView`, and show
controls by it. The freed space can hold a button back to the pilot's seat, which now takes a trip
through the menu.

**Acceptance.**
- At a gun: the aim pad (labeled "Aim"), Look and Fire, and no rudders, Blip or throttle. In the
  bombsight view: only the release button (Q-19) and whatever changes seat or view.
- Changing seat with a finger down leaves nothing held, as today.
- A `*.dom.test.ts` checks what each seat shows, and a browser test checks the phone layout in
  landscape and portrait.

**Non-goals.** A layout the player can edit.

**Evidence.** `touchControls.ts` `setFlying`, `PlayerCrew.pilotControls`, `CameraRig.lookDown`.

## Q-19 — Fire drops the bombs in the bombsight view

**Goal.** Drop a bomb with one tap while looking through the bombsight.

**Findings.** On a touch screen a bomb takes Menu, then Release bomb, and the flight stands still
while that menu is open, so timing a release is guesswork. In this view Fire shoots the aimer's gun,
and neither the gun nor its sight is in view. All seven bomb carriers have a gun at the aimer's seat.

**Recommendation.** Yes, reuse Fire, on every input: the touch button, Space, the left mouse button
and the controller's right trigger. R and the controller's X keep working.

**Acceptance.**
- In the bombsight view the touch button reads "Drop bomb". One press drops one bomb, and no gun fires.
- A Fire press held while entering or leaving the view does nothing until it is released: no bomb on
  the way in, no shots on the way out. Today R is guarded this way across a change of seat
  (`releaseArmed`), and the controller's X across a change of view (`latchBombButton`).
- An empty rack says "No bombs left".
- The release cue, the hints and the Flying Manual name the right control for the input in use. The
  cue says "RELEASE — R" today, also on a phone.

**Non-goals.** Changing what Fire does in any other view. R already drops bombs from the aimer's seat in
every view, and still should.

**Evidence.** `PlayerCrew.applyInput` and `command`, `InputManager.bombsightMode`, D-092.

## Q-20 — Easier aiming on a phone, by drag or by tilt

**Goal.** Flying and aiming on a phone that the owner no longer finds difficult.

**Findings.**
- **The phone flies without the help the mouse gets.** With the default mouse setting, the player
  points and an instructor works the stick. Touch turns that off (D-108), so the thumb is the raw stick.
- **The pad is small.** In landscape the thumb moves 44 CSS pixels from the center to full deflection,
  and about the first 5 do nothing. The center is fixed, so a thumb that lands off it steers at once.
- **Tilt is possible on an iPhone.** Safari gives motion data to secure pages after a tap grants
  permission (`DeviceOrientationEvent.requestPermission`, iOS 14.5). It can't lock the screen's
  rotation, so a large tilt can flip the screen, and a resize drops held touches.

**Recommendation.** Offer tilt as an option, not as the only way: it needs a steady hold and a way to
recenter. Try dragging first, because it brings the phone the help that the mouse has. Both can move
the same aim point, so they can share the code behind it.

**Approach.** Build a rough version of each and let the owner fly them on the phone before either is
finished: (1) drag anywhere on that side to move the aim point, with the instructor flying, or swing
the gun directly; (2) tilt moves the same aim point; (3) today's stick, larger, centered where the
thumb lands.

**Acceptance.**
- The owner picks from the trial. The choice is a setting, and today's stick stays available.
- Tilt, if kept: asks for permission from a tap, leaves the touch controls working if the player says
  no, has a sensitivity and a recenter button, and does nothing while the flight is paused.
- A decision entry says how this amends D-108.

**Non-goals.** Tilt as the default. Tilt for looking around.

**Evidence.** `InputManager.flyByMouse` and `touchAxes`, `axis` in `touchControls.ts`,
[permission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceOrientationEvent/requestPermission_static),
[rotation lock](https://developer.mozilla.org/en-US/docs/Web/API/ScreenOrientation/lock).

## Q-21 — Let the AI work the seat you are in

**Goal.** Sit in any seat, pilot or gunner, and switch the AI on to do that seat's job while you watch.

**Findings.** Half of it exists. The AI already flies while the player is at a gun, and hands back
without a jolt (D-090). It can't fly while he sits in the pilot's seat, because `SimCore` makes that
AI pilot only when he leaves it. It can't shoot from his seat either: the sim gives a gun to the
player whenever he is at it.

**Approach.** Keep "which seat" apart from "who works it". In the pilot's seat, create the same AI
pilot without changing seat. At a gun, an optional flag on `StationInputs` gives the gunner back to the
AI, and the view follows his aim (`getStationAim`, which is null while he has no target). Some gunners
work two stations, such as the Gotha's dorsal and tunnel guns, and the AI moves between them, so the
view must follow or he must be kept at one. For the bomb aimer, the same flag lets the AI release
(`BombRun.release` leaves it to the player today).

**Acceptance.**
- One command turns it on and off in any seat, on the keyboard, the controller and the touch screen.
  The HUD shows when the AI has the seat.
- Taking over leaves throttle, controls and gun where the AI had them. Changing seat, losing the
  aircraft or ending the flight leaves nothing behind.
- The flight report records the time the AI flew or shot in the player's seat, and the gunnery figures
  (`aim`) leave it out. They count every shot from the player's seat as his, and Q-07 needs human
  shooting.
- With it off, flights are the same as before (the exact probes).

**Non-goals.** A new kind of AI pilot. An option to hold a course and height only.

**Evidence.** `SimCore.setPlayerStation`, `src/sim/combat/gunners.ts` `update`, `src/game/aimStats.ts`.

## Q-22 — Change settings during a flight

**Goal.** Change settings from the pause card, such as unlimited ammunition, without ending the flight.

**Findings.** Possible. The pause card has no settings today. The Options screen saves a new settings
object, while a flight keeps the one it was given at take-off, so the change has to reach that one too.
If it does, this is when the flight sees it:

| Setting | When the flight reads it |
|---|---|
| Flight model, torque, gun jams, fuel, collisions, invulnerability, automatic rudder | Every step |
| Blackouts, target labels, units, mouse, keys, controller | As it goes |
| Limited ammunition | Half: switched off, the counter stops where it is; switched on, guns loaded as unlimited stay so for the flight |
| Enemy skill | When each AI pilot is made, before take-off |
| Graphics quality, field of view | At take-off |

**Approach.** A Settings card under the pause card, built from the rows of the Options screen. Start
with realism, sound and controls.

**Acceptance.**
- A change applies on resuming and is saved as the Options screen saves it.
- Limited ammunition works both ways: off shows ∞, on loads full guns.
- Whatever can't change in flight is shown as "from the next flight", or left out.
- The flight report records realism at take-off and each change to it. It takes the settings at the
  debrief today, so the autoplayer would replay the whole flight with the last ones.
- Works by touch, keyboard and controller, and fits a phone in landscape.

**Non-goals.** Graphics quality in flight. Changing the mission.

**Evidence.** `src/ui/hud/cards.ts` `showPauseMenu`, `src/ui/index.ts` `updateSettings`,
`src/sim/entity.ts` `createGunStates`, `src/core/flightReport.ts`, `src/ui/screens/options.ts`. The
ammunition row was measured with `SimCore`.

## Q-23 — Unlimited ammunition covers bombs

**Goal.** With Limited ammunition off, bombs don't run out either.

**Findings.** Confirmed: with it off, a D.H.4 takes off with unlimited rounds and four bombs. The
setting covers every aircraft's guns, the enemy's too.

**Recommendation.** Cover the bombs of the player's aircraft only. An AI bomber with endless bombs
could keep coming round while it had a target.

**Approach.** Don't count the bomb down at release, as the guns do with a round. Every count then stays
a normal number, and the aircraft stays at its loaded weight. Two readers of that count need a look:
- **The AI flying the player's aircraft** ends its bomb runs when the racks are empty. It could now keep
  coming round while targets remain, which suits practice, but the player needs a way to end it.
- **The replay** keeps room for each bomb carried at take-off. Many more would shorten how far back it
  goes (`src/game/replay/tape.ts`).

Turning the limit off in flight (Q-22) must also restore the full bomb load.

**Acceptance.**
- With the setting off, the player can drop more bombs than the aircraft carries, and the HUD shows ∞.
- AI bombers, and every flight with the setting on, drop the same bombs as before.
- The debrief counts every bomb dropped.
- The setting's text in Options mentions bombs.

**Non-goals.** Bombs on other missions: the player's aircraft carries them only on a bombing raid.
Choosing which bomb falls next: the heaviest still goes first, so a Gotha's small bombs would never fall.

**Evidence.** `src/sim/combat/bombing.ts` `release`, `src/sim/combat/guns.ts` `fire`,
`src/game/world.ts` `sortieCarriesBombs`.

## Q-24 — Choose the anti-aircraft fire in a Quick Mission

**Goal.** Set how heavy the anti-aircraft fire is, up to where it changes how you fly.

**Findings.** It is as weak as it feels. In each row a Bristol held a straight, level course 3 km behind
the front for 200 minutes (40 runs of 5), with the guns always in range. The combat code was the game's
own. Flight physics was off, so "lost" means that combat destroyed the aircraft or killed its pilot:

| Altitude | AA guns near | Bursts a minute | Bursts close enough to hurt (30 m) | Aircraft lost |
|---|---|---|---|---|
| 2,500 m | none | 11 | 10 of 2,140 | 0 of 40 |
| 2,500 m | 2 | 29 | 18 of 5,828 | 0 of 40 |
| 2,500 m | 8 | 29 | 18 of 5,828 | 0 of 40 |
| 1,000 m | 2 | 29 | 34 of 5,869 | 0 of 40 |

- **Shells rarely come close, and hardly hurt when they do.** Each is aimed afresh, with a sideways
  scatter of 75 m plus 2% of the height above ground, 30% more up and down, and a quarter less near an
  enemy balloon.
- **More guns than two change nothing:** the rate is capped there.
- **There are few guns:** none in a dogfight, intercept or escort, three at the balloons, one in a
  ground attack, two in a raid.
- **Where it stops:** no shell is aimed at an aircraft 500 m or less above the ground. Over your own side
  only a nearby enemy gun or balloon draws fire. Small arms fire below 250 m over enemy ground.

**Approach.** An "Anti-aircraft fire" choice (Off, Light, Heavy, Intense) in the Quick Mission setup,
carried in the mission to the combat system. Light is today's. Heavier fire needs all three: more
shells, less scatter and more damage. To make it something to fly against, let the scatter shrink while
an aircraft holds its course and grow when it turns.

**Acceptance.**
- Light is the default and leaves every flight as it is (the exact probes).
- The same measurement shows each level clearly worse than the one before, and that turning helps.
- The owner flies Heavy and Intense and agrees with the feel before the figures are fixed.
- The mission carries the choice, so a flight report replays with it.

**Non-goals.** Careers. Shells that visibly leave a particular gun. Airfield Defense.

**Evidence.** `src/sim/combat/flak.ts`, `src/campaign/quickMission.ts`, `src/ui/screens/quick.ts`. Trust
the code over "Archie" in [sim.md](sim.md), which gives 1.5–3 s between bursts near a balloon (the code
has 2.5–4.5) and leaves out fire over your own side. Correct it with this change.

## Q-25 — Watch the bombs fall

**Goal.** An option to follow a bomb down and see where it hits and by how much it missed.

**Findings.** Possible. The sim already gives each falling bomb's position every frame, and where it
burst and which targets it reached. The burst names the aircraft and not the bomb, so several falling
at once need telling apart. Leaving the sight is safe, because on all seven bomb carriers the
AI flies while the player aims. From 2,000 m a bomb falls for about 20 seconds.

Until this exists, the replay after a flight shows the bombs falling: debrief, then the replay, with
the Free camera.

**Approach.** A camera that follows the player's latest bomb from behind and above, stays on the burst
for about 3 seconds and returns to the bombsight. Use the whole screen: a small second picture would
draw the scene twice each frame.

**Acceptance.**
- A setting turns on following by itself after a release, and a command does it once. Either can be
  left at any time.
- Another bomb can be dropped while watching. The camera stays with the one it has.
- After the burst, a line gives the result: what was hit, or the distance and direction to the
  nearest target.
- The ground at the burst is drawn in full detail when the camera arrives, checked with pictures.
- The flight itself is the same with the option on or off.

**Non-goals.** A picture in a picture. A bomb camera in the replay, which can come later.

**Evidence.** `CombatSystem.bombs`, the `bomb-exploded` event, `src/game/cameras.ts`, D-092, D-143.

## Q-26 — A paused flight is silent

**Goal.** Nothing of the flight is heard while it is paused. Reported: the engine keeps running.

**Findings.** Confirmed in a test with the game's own flight session and audio engine: 30 frames into a
pause, game time stands still and the player's engine and both others in earshot still sound.
`FlightSession.tick` updates the sound every frame, paused or not, and each update starts the engines
again. So it happens on every device, and:

- on the pause card, the end-flight card, and the touch Menu and map, which also hold the flight;
- after switching apps or locking the phone: the flight falls silent, then the first frame back on the
  pause card brings the engine back.

Photo mode, a paused replay and a paused Airfield Defense raid are silent already.

**Approach.** When the flight is held, fall silent once (`FlightAudio.pause`) and skip the sound update
until it goes on. The next update starts the engines again. Don't suspend the whole audio context: the
pause card's own clicks use it too.

**Acceptance.**
- Silent within about half a second in each case above, and the sound is back on resuming. The cards'
  clicks are still heard.
- On a desktop, where the flight goes on under the map, its sound goes on too.
- A test fails before the change: it pauses a session and looks for engines still sounding.
- Checked by ear on the iPhone.

**Non-goals.** Hearing a bang after resuming that was still on its way when the flight paused. Pausing
drops it, as photo mode does today (H-50).

**Evidence.** `src/game/flightSession.ts` `tick`, `setPaused` and `interruptTouch`, `WebAudioEngine.stopFlight`,
[audio.md](audio.md), which already says that a pause is silent.

## Closed items

Delivered, dropped or superseded. History is in [BACKLOG-ARCHIVE](BACKLOG-ARCHIVE.md#closed-items).

| Item | Outcome | Decision or receipt | Archive |
|---|---|---|---|
| Q-01 | Non-publishing CI validation released | [PR #9](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/9) | [Initial contracts](BACKLOG-ARCHIVE.md#initial-work-contracts), [evidence](BACKLOG-ARCHIVE.md#evidence-and-implementation-notes) |
| Q-02 | Isolated browser automation released | [PR #9](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/9), D-112 | [Initial contracts](BACKLOG-ARCHIVE.md#initial-work-contracts), [implemented seams](BACKLOG-ARCHIVE.md#implemented-seams) |
| Q-03 | Frozen gameplay baseline collected | Historical, not current calibration | [Evidence](BACKLOG-ARCHIVE.md#evidence-and-implementation-notes) |
| Q-04 | Survey adapters released | [PR #11](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/11) | [Q-04](BACKLOG-ARCHIVE.md#q-04--survey-adapters) |
| Q-05 | Collision correction released | D-115; [PR #10](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/10) closed as superseded | [Q-05](BACKLOG-ARCHIVE.md#q-05--corrected-collision-integration-contract), [first wave](BACKLOG-ARCHIVE.md#workflowz-first-integrated-wave--2026-10-05-utc) |
| Q-06 | Flight-mate mutual support dropped | D-121 | [Q-06](BACKLOG-ARCHIVE.md#q-06--ordinary-flight-mate-mutual-support) |
| Q-08 | Bomber pacing measurement released; tuning continues as Q-08-TUNING | D-093/D-098/D-099 | [Q-08](BACKLOG-ARCHIVE.md#q-08--bomber-pacing-and-interception-measurement-only) |
| Q-10 | CI runner moved to Ubuntu 26.04 | D-077, [rehearsal](https://github.com/chrisvaillancourt/red-baron-2-reloaded/actions/runs/53087611804) | [Q-10 row](BACKLOG-ARCHIVE.md#deferred-todos-blocked-task-table-before-2026-11-04) |
| Q-11 | LICENSE chosen: MIT | D-122 | [Q-11](BACKLOG-ARCHIVE.md#q-11--license) |
| Q-14 | Airfield Defense released | D-110, D-113, [PR #13](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/13), [PR #14](https://github.com/chrisvaillancourt/red-baron-2-reloaded/pull/14) | [Q-14](BACKLOG-ARCHIVE.md#q-14--production-airfield-defense), [release review](BACKLOG-ARCHIVE.md#airfield-defense-release-review--2026-10-04) |
| Q-15 | Claude worker routing superseded | D-119 | [Q-15](BACKLOG-ARCHIVE.md#q-15--deferred-claude-worker-routing) |
| Q-16 | Rare 100 ms gap between frames: not the game, and not seen in a visible window | No game change | [Q-16](BACKLOG-ARCHIVE.md#q-16--rare-100-ms-gap-between-frames) |
| Q-17 | Steady 30 fps in saved flights: the browser's Energy Saver, almost certainly, not the game | D-129; no graphics change | [Q-17](BACKLOG-ARCHIVE.md#q-17--frame-rate-in-real-play) |
