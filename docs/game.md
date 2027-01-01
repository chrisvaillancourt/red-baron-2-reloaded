# Game layer (`src/game`)

The glue: app bootstrap, the in-flight loop, input, cameras and the mission
director. Everything else is reached through one composition point, split
into a menu half (bound at boot) and a flight half (a lazily loaded chunk).

## Files

| File | Role |
|---|---|
| `modules.ts` | **Composition point, menu half.** `menuModules` (audio, campaign, UI); lazy flight and defense launchers, `loadFlightChunk`, `prefetchFlightChunk`. |
| `flightModules.ts` | **Composition point, flight half.** `flightModules` (`simModules` plus the world renderer, aircraft visuals and HUD) — its own build chunk. |
| `simModules.ts` | **Composition point, simulation half.** `simModules`: what `SimCore` flies with. Part of `flightModules`, and what the autoplayer and the tools use alone, so they fly the same game. |
| `moduleTypes.ts` | `GameModules` factory signatures (= `MenuModules` + `FlightOnlyModules`), `AIControllerOptions`, `UiHandle`. The HUD type is `Hud` from `src/ui/hud/types.ts`. |
| `app.ts` | `startApp(root, menuModules)`: settings, `GameServices`, display catalog (`setUiCatalog(catalogFromCampaignData())`), UI mount, error recovery (`restart()`), `installGlobalErrorHandlers`. |
| `errorOverlay.ts` | `showFatalError` (recoverable: "Return to menu" / "Reload") and `showFlightInterrupted`. |
| `activeFlight.ts` | Registry of the flight in progress; `abortActiveFlight(err, { silent })`. |
| `flightSession.ts` | `createFlightLauncher(modules, audio)` → `FlightLauncher.fly`. Setup, the loop and teardown; pause, map and end-flight cards; who has the input (touch, controller, context loss). |
| `flightScene.ts` | `FlightScene`: the aircraft, balloons and ground targets in the renderer's scene, kept to their entities' state. |
| `flightAudio.ts` | `FlightAudio`: the audio engine as a flight uses it; the first failure silences it for the rest of the flight. |
| `flightMessages.ts` | `eventMessage`: what the HUD says about an event. |
| `wingmanOrders.ts`, `viewCommands.ts` | What the order keys and the view and target keys do. |
| `timeCompression.ts` | `TimeCompression`: the time scale and what drops it to x1. See "Time compression". |
| `pixelSampler.ts` | Test hook behind `__rb2.session.samplePixels()`. |
| `activeDefense.ts` | Independent battery registry and abort path; no flight/career ownership. |
| `defenseSession.ts` | `createDefenseLauncher(audio)` → `DefenseLauncher.defend`: fixed-step battery combat, contextual mouse/keyboard/Xbox input, HUD, pause/resupply and terminal teardown. |
| `defenseGamepad.ts` | Stable standard-pad ownership, reused command frame, shaped aim and neutral-gated combat transitions. |
| `simCore.ts` | `SimCore`: the headless flight — world, combat, AI controllers, mission director, the fixed step, landing detection, wingman orders. Shared by `FlightSession` and the autoplayer. |
| `heightCache.ts` | Tiled bilinear cache (32 m cells, 1024 m tiles, 600-tile LRU) over `terrainHeightAt`; every ground query in a flight goes through it. |
| `autoplay.ts` | Autoplayer: `runAutoplay(mission)` flies a mission headlessly with the player's aircraft on an AI controller; `headlessModules`. |
| `flightRecorder.ts` | `FlightRecorder`: the flight report's statistics (`MissionResult.telemetry`): hits taken, loss cause, combat time, each enemy's first pass, gunnery (`aimStats.ts`), time at each crew station, time compression, fps. See "Flight report". |
| `flightDisplay.ts` | What a flight was drawn on, for its report: view size, pixel ratio, browser name, battery. |
| `replay/` | The flight on tape, watching it again, and photo mode. See "Replay and photo mode". |
| `aimStats.ts` | `AimTracker`: the player's gunnery by mount, aim error with the trigger held, firing range and time to the first shot (flight recorder and autoplayer). |
| `lossCause.ts` | `LossCauseTracker`: what took the player out. Shared by the autoplayer and the recorder. |
| `world.ts` | `buildWorld`: entities from a `MissionDefinition` (formation offsets, ground starts, spawn delays), `WorldQuery`. |
| `missionDirector.ts` | Kill credit → `VictoryClaim`, radio chatter, when objectives are decided, end conditions, `MissionResult`. |
| `objectives.ts` | One rule per objective kind: when it is achieved, when it can no longer be. |
| `outcomes.ts` | What became of an aircraft and its pilot: lost or not, and the pilot's fate. |
| `input.ts` | Keyboard (rebindable actions), mouse (direct stick / mouse-aim instructor), gamepad, flight stick. |
| `flightStick.ts` | Which non-standard sticks fly, their axes per browser, the learned centre, the throttle lever. No flight imports, so the menus use it too. See "Flight stick". |
| `stickButtons.ts` | What a flight stick's buttons do: default layout, the player's own, gun and bombsight meanings. Also free of flight imports. |
| `actions.ts` | The commands (`EDGE_ACTIONS`) and which held or pressed keys mean what. |
| `flightPad.ts` | `FlightPad`: which gamepad or stick flies, and that nothing held counts until it has been released. |
| `padMapping.ts` | What each button and axis does: `readGamepad` and `readFlightStick`. |
| `mouseAim.ts` | The mouse-aim instructor. |
| `axis.ts` | Dead zone, response curve and easing of an axis. |
| `cameras.ts` | Cockpit (head look, snap views), chase, padlock, fly-by, target, orbit, and the crew views: gunner and bombsight. |
| `hudView.ts` | `buildHudView` → the UI's `HudView` each frame; `toScreen`, `advanceWaypoint`. |
| `crewSeat.ts` | Crew-seat logic (pure): seat cycling, the starting seat, the AI pilot's route pickup, a flexible gun's aim clamped to its station's fire arcs, the arcs' outer edge, `StationInputs` from aim and buttons. See "Crew stations". |
| `playerCrew.ts` | `PlayerCrew`: the player's seat in flight. Seat keys, gunner aim, bombsight and release, camera and input mode, the HUD's seat, sight and bomb fields. |
| `bombsight.ts` | The bombsight's drift, each target's release radius (from the sim's blast), the release solution. The impact is the sim's `predictBombImpact`. |
| `testing/crewMissions.ts` | Isolated fixtures for a Bristol fight at a chosen seat and a D.H.4 bomb run; production raids use the campaign builder. |
| `stubs/` | `sim`/`campaign` stand-ins used by unit tests (no stub is bound in the game any more). |

The height cache refreshes recency on sampling and prefetch. Linked entries avoid
allocation or Map reinsertion on hits; consecutive samples in the newest tile skip
the Map lookup. Evicted entries and sample arrays are recycled through one detached
spare (600 cached tiles plus one spare in ordinary use). A miss publishes only after
sampling finishes, so callback failures cannot corrupt completed tiles. Nested
sampling may temporarily need extra buffers. Switching tiles on every hit pays for
recency updates; the newest-tile fast path favours clustered flight queries.

## Airfield Defense

`src/core/defense.ts` defines this action separately from `MissionDefinition` and
`MissionResult`. `createLazyDefenseLauncher` dynamically loads the production scene
and pure `createAirfieldDefense` model; the normal flight loader remains separate.
The two launcher directions reject competing sessions. UI disposal and app restart
abort the battery and close its host, including a scene that finishes loading late.

The session uses 60 Hz fixed ticks (RAF delta capped at 0.1 s), with model-internal
120 Hz collision slices. Local metres are centered on the gunner at `(0, 4, 0)`.
The scene places that origin at Bertangles and supplies the actual modeled muzzle
ray; no player aircraft, flight control manager, mission director or recorder exists.
Enemy aircraft entities are presentation/audio mirrors of scripted raid paths.
Audio-only event conversion never publishes kills through the flight event bus.

`raid → resupply → raid` repeats through five attacks. Scheduled groups, threats,
bombs and player ordnance all settle before resupply/victory; held fire cannot keep
the last shells alive indefinitely. Only the battery earns aerial kill/interception
credit. All assets destroyed means `lost`; leaving means `aborted`. Reports retain
value snapshots; subsequent commands cannot resurrect a terminal action.

Three weapons share authoritative ammunition, heat, cooldown and reload state.
HQ protects income, the depot speeds reloads, and the hospital repairs surviving
assets between raids. Resupply freezes combat; prices/affordability come from the
model. Repair can rebuild a destroyed asset while another survives. Next raid
refills magazines and clears heat/reload. Veteran changes coordination and counts,
not health or the requisition ceiling; lead assistance changes no combat state.

Pause, blur, hidden page, capture loss and active-controller loss clear held
fire/focus/keys. The disconnect event also catches same-slot reconnects between
frames. Escape/shared pause bindings remain pause-only, including repeated keys
or a focused fuze slider; Backspace does not resume. Resume needs an explicit
capture gesture or keyboard/controller-mode choice.
Session cancellation also terminates renderer workers and streaming during blocked
model loading. WebGL loss interrupts the action rather than continuing invisibly.
Terminal teardown removes both navigation/game RAFs, observers, input listeners,
GPU resources, audio and `window.__rb2Defense` (development only).

`DefenseGamepad` reuses `applyDeadzone`/`expo` from flight input, honors Gamepad
enablement and pitch inversion, and reuses one mutable output frame. Gameplay pins
the first standard-mapped pad until disconnect; replacement pauses rather than
silently transferring held fire. Left stick aims at a fixed angular rate, LT
reduces it and focuses, RT fires, LB/RB cycle stations, X reloads, right-stick click ranges, and
D-pad up/down adjusts fuze. Menu is a fresh pause/resume edge even while combat
controls await neutral. Station/lifecycle changes require released buttons and
centered aim axes before combat input is armed again.
Battery handoffs snapshot the current owner's button mask in `reset(pad)`, not
only the adapter's last RAF sample. An overlay's A callback therefore consumes
a simultaneous Menu press before creating the next raid's pause, while a later
released-and-repressed Menu still works during combat neutral gating.
Connection events provide their own button snapshot. Keep the known controller
identity through a same-slot reconnect: held-at-connect Menu is consumed, while a
fresh Menu after that event is still detected before the next RAF.
If no valid owner is present, a connection event adopts the first standard pad
before the next RAF and updates scoped resume focus. An unrelated connection never
samples or consumes a valid existing owner's fresh commands.

The battery owns a scoped `createNav` only while pause/resupply is visible; the
parent menu remains inactive until report handback. D-pad/left stick moves focus,
A activates once per press, and B closes raid pause without capture or abandonment.
Before scene readiness any standard pad can cancel loading; afterward only the
gameplay owner navigates the battery overlay. Existing parent-menu mappings remain
unchanged. Navigation resets across scope/activation/controller transitions and
observes neutral input before accepting buttons. A poll stops if activation changes
its owner, including a resupply panel rebuilt inside the same overlay element:
held A or an A/B or A/Menu chord cannot buy twice, advance a raid and resume its new overlay.

Foreground error cards own navigation and focus restoration above menus and the
battery. The battery pauses behind a card; Menu/B and resume buttons cannot restart
combat until the card is dismissed. Focus restoration accepts only controls within
the current owner, and navigation gives programmatic focus the existing visible
ring even after mouse use. No new settings or shared core contracts are introduced.


## Loop

```
per rAF frame (dt clamped to 0.1 s):
  if contextLost: hold simulation while a new renderer starts (rendererRecovery.ts); return before tick
  updateTouch; input.enabled = !inputCaptured
  input.update -> handle edge commands (views, seats, time, wingmen, pause...)
  held = flightHeld (pause, touch capture, touch map/background)
  if valid player, !held, and station unchanged during command handling:
      PlayerCrew.pilotControls -> player.controls at the pilot's seat
      PlayerCrew.applyInput -> gun aim/buttons at a crew station
  TimeCompression.update: note threats (hits, silent damage, enemy rounds within 40 m);
      if faster than x1 and something forbids it, drop to x1
  if !held: accumulator += dt * TimeCompression.scale; while accumulator >= 1/120:
      PlayerCrew.beforeStep: stationInputs / pilot bomb release
      world.time += h; spawn due flights
      every 4th step (30 Hz): ai.update(ac, world, 4h) for AI aircraft
      sim.stepFlight(ac, env, realism, h); landing detection
      combat.update(world, h); director.update(h)
      player lost / mission over at a station -> release AI pilot, return to pilot
  visuals/camera/render/audio and HUD/map update (held poses do not advance)
  director.ended -> build MissionResult, teardown, resolve
```

`inputCaptured` covers HUD cards, touch capture, context loss and touch map/hidden
page. It blocks input intent; `flightHeld` separately gates control application
and fixed-step advancement, so a silent hold can still accept safe commands.

Events go through one `EventBus` per session; `onAny` fans out to
`renderer.handleEvent`, `audio.handleEvent`, and HUD messages (radio,
victories, jams, objectives) plus a red hit flash when the player is struck.
The director emits `aircraft-destroyed` itself for outcome changes not
already reported by combat (e.g. crashes into the ground), so kills are
counted exactly once.

`controls.clearJam` is an edge: the session clears it after the first sim
step of the frame. Flexible (rear) guns are driven by the AI via
`modules.setGunnerTarget`, except at the station the player works (below).

## Crew stations

Bombers wave 1 (docs/bombers.md, D-086 contracts). Every aircraft has crew stations,
pilot first (`crewStations(spec)` in `src/data/crew.ts`); the player can take any of them.

- **Keys.** `stationNext` C and `stationPrev` V cycle the stations, `stationPilot` F goes
  straight back to the pilot's seat, `viewBombsight` F6 takes the bomb aimer's seat and
  looks through the sight (again: back to his gun), `releaseBomb` R releases. The starting
  seat is `MissionFlightMember.station` of the player (the autoplayer ignores it).
- **Who flies** (D-090). At any station but the pilot's, `SimCore.setPlayerStation` gives the
  player's aircraft an AI controller on the flight's own task, as the autoplayer does. It
  sees the route from the player's next waypoint on (a `WorldQuery` view whose `getFlight`
  returns the trimmed route), so a pilot taking over mid-mission doesn't turn back for
  waypoints already flown; a recalled flight's new pilot heads home. The HUD's next
  waypoint moves on within 1.5 km, so on the run-in it can lie past the target: the pilot
  never skips a bomb or attack waypoint whose work isn't done (targets left, or bombs
  aboard for a bomb run) and picks up at the first of those (`pilotPickupWaypoint`). The
  aircraft keeps `controller: 'player'`: combat's invulnerability, the AI's collision rules
  for the human (the AI flying it splits the other way, `splitSide`), the HUD and the
  director still find him. The session stops copying input into `controls`. Back at the
  pilot's seat the AI is dropped and released (`releaseAIPilot`), the gunner's target is
  reset to automatic, and `InputManager.syncTo` takes the throttle and mouse stick from
  where the AI left them, re-centres the mouse-aim point on the nose and starts a fresh
  instructor. That frame's input was built at the gun, so `PlayerCrew.pilotControls` skips
  it and the controls stay where the AI left them: no jolt. When the aircraft is lost or
  the mission ends at a station, SimCore does the same hand-back (no station inputs, no AI
  pilot) and PlayerCrew follows it.
- **Station inputs.** Before each sim step `PlayerCrew.beforeStep` writes
  `AircraftEntity.stationInputs` in place: `aim` is the gun's body-frame aim turned into a
  world direction by that step's orientation, and `fire` is held. `clearJam` is true for
  the frame's first step only (combat consumes the press). `releaseBomb` is a held input
  (lead decision): true while R is down, never pulsed or cleared by the game; the sim drops
  one bomb per false-to-true edge, and refuses on the ground or with the bomb aimer dead. A
  pilot who aims his own bombs releases through `controls.releaseBomb`, held the same way;
  in any other pilot's seat the game holds it false, and R says who aims. A key held
  across a seat change is ignored until released, so it can't drop a bomb at the new seat.
  A tap quicker than a frame (the press arrives as a command, the key already reads up)
  holds the flag until a sim step has seen it.
- **Aim** (D-091). In `InputManager.stationMode` the mouse (0.0022 rad per pixel, as
  mouse-aim), the flight keys and the left stick (60°/s) swing the gun; left button, the
  fire key and RT fire; the right button (or the mouse with mouse mode off) drags the view,
  which stays off the gun until the gun swings or F1 re-centres it. The aim is held in the body frame
  (the gun turns with the airframe) and clamped to the station's arcs: an aim outside is
  pulled to the nearest point of the union of arc boxes, by angle on the sphere, so pushing
  past an edge slides along it. `StationAim.limited` marks the HUD edge red.
- **Views.** `gunner`: the camera at the station's eye (`AircraftVisual.stationEyes`, else
  `stationEye(spec, station)`), looking along the gun; snap-look keys turn the head away
  while held; F1 at a gun is this view (again: re-centre the head), and padlock works from
  the station's eye. `bombsight`: wings-level and heading-up, looking down the sight line
  to the sim's predicted impact (`predictBombImpact`, D-092), with the player's own
  aircraft hidden. The release cue shows while the impact lies within the target's release
  radius: where the sim's `blastDamage` falls to 0.25 for the next store's charge, plus the
  half-width of the target's narrower side (`releaseRadiusM`; about 19 m for a lorry and
  12 m for a battery under a 20 kg charge). F6 on a type whose pilot aims goes to the
  pilot's seat and his sight. External views are unchanged. The
  3D cockpit (pilot hidden) shows only from the pilot's seat.
- **Bombs.** A flight tasked to bomb, or the player's flight on a bombing raid, starts with
  its full load (the sim's `loadBombs`). Every aircraft of a type that can carry bombs is
  trimmed at `effectiveMass`, so a D.H.4 flying without its load starts lighter.
  `MissionResult` `bombsDropped` / `bombHits` are `getBombStats(player)` (a hit is a
  bomb that damaged an enemy ground target), only for a sortie that carried bombs.
- **Flight report.** On a type with more than one station, `FlightTelemetry.stationTimeS`
  (and the report's `outcome.stationTimeS`) gives the mission seconds spent at each.

## HUD wiring

The session builds the UI's `HudView` directly (no adapter layer):

- **Target box**: the padlocked entity, else the one selected with T, else
  the nearest live enemy aircraft within 2.5 km that the player could know
  about (below). Lead point is drawn only on the relaxed flight model (HUD rule).
- **Threat ring**: enemies within 3 km that the player could know about;
  `danger` when behind, closing and under 800 m.
- **What the player could know** (`PlayerAwareness`, `src/game/playerAwareness.ts`):
  an enemy a human could see (4 km, shortened by sun glare and cloud, as the AI's
  perception), one shooting at the player within 900 m, or one that hit the player,
  within the last 8 s. An enemy diving out of the sun or hiding in cloud gets no
  triangle and no auto box. Padlock and a T-selected target are not filtered.
- **Sun glare** (`HudView.sunGlare`): a wash-out 15° around the sun, full in the
  core 5°, fading with low sun and gone when cloud covers it, so an enemy close to
  the sun is hard to see on screen too.
- **Waypoint**: the player's next waypoint; advances within 1.5 km.
- **Wingmen**: flight-mates with status (ok / engaged / damaged / down /
  landed) and the last acknowledged order.
- **Mouse-aim**: aim circle and nose cross (`HudView.mouseAim`).
- **Menus**: Esc → HUD pause card (resume / end flight / abandon); N → HUD
  end-flight card (safe → recorded as returned; unsafe → abandon, captured if
  over enemy lines); O → orders card (closes when an order is given); M → map
  card (`MapView` centred on the player, 40 km across).
- **Losing the controller** in flight opens the pause card, which says why, if it was used in that flight:
  one that never flew and switches itself off doesn't interrupt a keyboard or mouse pilot. Once it
  is back, its B resumes and it flies again, unless another pad has been used since. Resume flight
  carries on without it.

## Kill credit and fates

- Credit goes to `killerId`, else `victim.damage.lastAttackerId`.
- **Witnessed** if the kill is over the player's own lines or a live
  friendly aircraft is within 3 km. **Shared** if another friendly also hit
  the victim. Ground targets are objectives, not victory claims.
- Enemy aircraft forced down on your side (`landed-enemy`) count as lost.
- Player fate: killed (pilot killed, fire, structural failure, collision,
  impact > 45 m/s), captured (down or landed behind enemy lines, abandoning
  over enemy lines), wounded, landed-elsewhere (> 2.5 km from home), returned.
- A safe "End flight" needs no enemy within 5 km **and** friendly ground
  below. "Abandon mission" always works: over enemy lines he is captured;
  over our own it is `landed-elsewhere` with `MissionResult.aborted` set, which
  always fails the mission (and gets its own CO remark in the debrief).
- **Objectives** are checked every tick. Each one can complete early, fail
  early (`objective-failed` event plus a radio call and HUD warning), or be
  judged only at the end (`survive`, `protect-balloons` success). An escort
  (`protect-flight`) only counts at the end if its charges have been out over
  the lines, so a player lost on the way out doesn't earn it. The rules
  for each kind are in `objectives.ts` and docs/campaign.md. When every primary objective is
  decided, the radio says so. If the job was tied to other aircraft or
  balloons (escort, intercept, balloon defence) and no enemy is within 4 km,
  the director's `onRecall` hook fires. `SimCore` then orders the player's
  wingmen home, and the player too when the player is AI-flown.
- `MissionResult.acesDown` lists every historical ace lost in the fight
  (either side, whoever brought him down); the campaign retires killed and
  captured ones from the career.

## Time compression

x1/x2/x4/x8. `TimeCompression` (`timeCompression.ts`) refuses
it, or drops it to x1 with a HUD message, when:
- an enemy aircraft is within 4 km (`COMPRESSION_SAFE_RANGE`);
- the player was threatened in the last 8 s (`ThreatWatch`): hit, damaged
  without an event (trench small-arms fire), a flak burst within 200 m, or an
  enemy round passing within 40 m;
- the player is below 300 m AGL over enemy-held ground, or near a live enemy
  ground target (2.5 km; AA guns 4 km).

## G-effects

`stepGEffect` (`gEffect.ts`) builds grey-out a g below the pilot's sustained
tolerance (sim `pilotGTolerance`: 5.5 g fit, down to 2.5 g badly wounded), so a
fit pilot greys from 4.5 g and a wounded one sooner. Red-out starts at -1.5 g,
scaled by the same ratio.

## Mouse-aim

In flight the instructor is `mouseAimAssist` (`mouseAim.ts`): it drives the
AI's model-inverse `Autopilot` (src/ai) in gun-aim mode, so it respects each
type's stall AoA, g limit, Vne, torque and the terrain. Limits per realism
level live in `INSTRUCTOR` (relaxed 5 g / wide margins … authentic 6.2 g).
It takes stick and rudder only; throttle and blip stay with the player.

- **Ground:** mouse steers with rudder, wings held level, tail up to
  accelerate, rotates at 1.15 Vs when the aim is raised, tail down on
  rollout.
- **Landing:** throttle under 30% below 150 m switches to a landing law
  (no terrain-margin defence, gentle g), so pointing at the field lands.
- Keyboard or gamepad input overrides it and re-syncs the aim to the nose.
- **Cockpit view:** the head leads toward the aim point by at most ±25° yaw,
  +12° / −10° pitch (`aimHeadLead`, `cameras.ts`), eased at 4/s, so the nose,
  struts and horizon stay in view in hard manoeuvres. Free-look, snap views and
  padlock keep the full neck range. When the aim point leaves the view the HUD
  pins its ring to the screen edge (`pinToEdge`, `hudView.ts`).
- `mouseAimControls` is the legacy PD law, kept as the fallback when no
  WorldQuery is available (unit tests, harnesses).

Regression tests on the real sim: `mouseAim.realsim.test.ts` (duels; full
10-type × 3-level table with `MOUSEAIM_SOAK=1`, written to
`test-results/mouseaim-soak.txt`), `mouseAimField.realsim.test.ts`
(take-off/landing), `keyboardFeel.realsim.test.ts` (held keys).

## Flight stick

The Logitech Extreme 3D (USB 046d:c215) has no standard gamepad mapping, so `isFlightStick`
recognizes it by id and `readFlightStick` (`padMapping.ts`) gives it its own mapping. Hints and
manual pages come from `stickPrompts` (`flightPrompts.ts`), checked against it by test.
Ownership, arming and loss work as for a standard pad (`FlightPad`).

- **Axes.** Chromium on macOS indexes them by HID usage: X 0, Y 1, twist 5, lever 6 (-1 is
  forward), hat 9 (eighths over -1..1, centred at 9/7). Firefox on macOS packs X, Y, hat,
  twist, and Safari X, Y, twist; neither reports the lever. All three were read from the
  browsers' sources. Linux gives the stick and buttons alone.
- **Buttons.** `DEFAULT_STICK_BUTTONS` until the player changes one in Options → Joystick,
  then `controls.stickButtons` (an action per button). Any edge action, fire, blip or
  nothing. At a gun, padlock view / padlock nearest / chase view become previous station /
  next station / back to the pilot, and in the bombsight the cockpit/chase switch drops a
  bomb. Those meanings follow the action to whatever button it is on, and give way when the
  crew or bomb action has a button of its own. On the pause card the trigger always selects
  and 2 always goes back, because the browser numbers them as a pad's A and B.
- **Centre.** The owner's stick rests at x +0.13, y -0.24, past the default dead zone.
  `StickCentre` learns the rest position while the stick is disarmed and still for 0.5 s,
  then scales each side so both stops still give full deflection. A stick held still at the
  start, or for 3 s after a pause, teaches a wrong centre; pausing, resuming and keeping
  hands off for 3 s replaces it.
- **Dead zone.** x and y use half the Options value (a stick needs less than a thumbstick);
  twist uses all of it.
- **Lever.** `LeverThrottle` takes the throttle only after the lever moves 3 %, then tracks
  it exactly until the keys, the wheel or the session set the throttle.
- **Mouse.** Moving the stick takes the aircraft from the mouse until a left click, so a
  centred stick means centred controls, not the mouse-aim instructor's.
- **Not covered:** menus outside a flight, Airfield Defense, and other joysticks. If a
  standard pad is connected as the flight starts, it owns the flight and the stick is ignored.

## Render interpolation

`renderInterp.ts` blends aircraft poses between the last two 120 Hz sim
steps by the accumulator fraction for drawing only, then restores the true
state before audio/HUD/sim — no stutter when a frame sees 0, 1 or 2 steps
(120/144 Hz displays).

## Playtest screenshots

`pnpm exec node tools/playtest/flight-shots.mjs --aircraft <id> --views cockpit,chase,padlock --fly 4`
against a running dev server (`--port`, `--keys Space --hold 1.5`, `--count`,
`--start`, `--realism`; `|`-separate views that carry JS). The session debug
handle exposes `rig`, `visuals` and `freeze()` for QA.

## Binding subsystems

Every entry is real. To swap an implementation, edit `modules.ts` (audio,
campaign, UI), `simModules.ts` (simulation and AI) or `flightModules.ts` (the rest of
what a flight needs). Keep
flight-only code out of `modules.ts` and `app.ts`: anything they import
statically lands in the boot bundle (see Robustness → Bundles).

## Debug hook and tests

`window.__rb2 = { services, session }`. `session` exposes `time`,
`timeScale`, `paused`, `cameraMode`, `station` (the player's crew station), `player`, `world`, `frames`, `samplePixels()` (reads
back the picture right after a render; blank if its canvas isn't shown in the page), `command(action)`,
`endFlight()`, `abandon()`, and test hooks: `aiState(id)` (an AI's
behaviour label, e.g. `formation`, `engage #4`, `rtb`), `placeAtHome()`
(parks the player, stopped, on the home strip to exercise the landing rules),
`simulateContextLoss(recoverable, { loseNext })` (lose the device; with `recoverable` false no new renderer starts;
`loseNext` new renderers lose theirs too, while they load), `rendererStarts` and `throwNextFrame(message)`
(see Robustness).

- `pnpm test`: `missionDirector.test.ts` (claims, witnesses, objectives,
  fates, end flight), `input.test.ts` (bindings, shaping, mouse-aim),
  `src/ui/campaignCatalog.test.ts` (campaign ids → display names).
- `pnpm e2e` (Playwright, installed Google Chrome; `PW_CHANNEL=chromium` for
  Playwright's own browser; `E2E_PORT` to change the dev-server port, which is
  never reused so a server from another worktree can't serve stale code):
  - `smoke.spec.ts`: launches a quick mission through `services.launcher`,
    flies 10 s, checks a non-blank frame, no console errors, the MissionResult.
  - `ui-flow.spec.ts`: (a) Quick Mission screen → briefing → 15 s flight →
    Esc → Abandon → debrief → back to Quick Mission; (b) career: enlist
    (Germany, 1 April 1917, Jasta 11) → HQ → briefing → take off → 10 s →
    N → end flight → debrief pages → HQ shows 1 sortie → reload → roster →
    HQ still shows 1 sortie.
  - `missions.spec.ts`: wingman orders (radio acknowledgement + AI state
    change), time compression up/down and refused near enemies, end flight
    refused near enemies, abandon = aborted failure, landing at home =
    returned, a career balloon attack at x8 (balloons on the enemy side).
  - `robustness.spec.ts`: see Robustness below.
  - `crew.spec.ts`: Bristol seat switch (C, keyboard aim, the arc limit, F hands back with
    the throttle unchanged, V, F1 at a gun), a mission starting at the gun, and a D.H.4 bomb
    run (R from the pilot's seat, F6 to the bombsight and back). Screenshots in
    `test-results/crew/`.
  - `soak.spec.ts` (skipped unless `E2E_SOAK=1`; `pnpm e2e:soak`).
  Screenshots land in `test-results/`.

## Autoplayer

`runAutoplay(mission, { maxTime, realism, contactRange, endFlightWhenSafe })`
builds a `SimCore` with `aiPlayer: true` (the player's aircraft gets an AI
controller at its own skill) and steps it at 120 Hz until the director ends
the mission. Like a human it presses "end flight" once its AI is heading home
and the end-flight rules allow it. It reports the `MissionResult` plus: first
contact time (enemy within 3 km), initial enemy range, first shot, player
kills, losses, balloons/ground targets destroyed, spawns below 30 m AGL,
balloons/targets on the wrong side of the front, aces present/downed, and an
event histogram. Historical D-043 observations put headless runs at ~200× real time,
with analytic terrain calls around 20 µs. These are not current-main/hardware guarantees.

- `playerLossCause` (`LossCauseTracker`, `lossCause.ts`) classifies what took the player out:
  - `collision-<wingman|friendly|enemy|balloon>`;
  - `enemy-fire(<outcome>)` for bullets within the last 25 s;
  - `flak/ground(<outcome>)` for damage without a bullet hit (a shot-up airframe
    that fails later, a zone jumping to 1, still counts as enemy fire);
  - `self(<outcome>, <AI phase>)` for everything else.

  The soak summary prints a histogram of these causes and the claims per
  mission.
- `collisions` lists every aircraft–aircraft collision in the flight as
  `<player|ai>-<enemy|wingman|friendly>[ wreck] <angle between noses>deg
  <stateA>/<stateB> t=<s>`; the soak prints them per mission (`COLL …`) and a
  `COLLISIONS` histogram (head-on = noses 130–180° apart).
- `pilot: 'human'` (or `AUTOPLAY_PILOT=human` in the environment, which every soak
  and the replay honour) keeps the AI player's tactics but aims and fires like a
  mouse-aim human: aim lag, reaction delay, drifting bias and jitter, long bursts
  (`src/ai/humanAim.ts`; docs/ai.md "Human-like pursuer"). `AUTOPLAY_HUMAN=
  aimLagS=0.4,biasDeg=1,...` overrides single parameters for calibration sweeps.
  The report's `aim` holds the player's gunnery (`aimStats.ts`, as in the flight
  report) and `humanPilot` says which pilot flew.
- `passivePlayer: true` replaces the AI player with one that holds wings
  level and the nose on the horizon and never fights.
- `src/game/autoplay.test.ts` (in `pnpm test`):
  - two career patrols must reach contact inside 330 s and end cleanly;
  - a passive recruit must survive the first 60 s of at least 90% of 16
    missions.
- `src/game/autoplay.soak.test.ts` (skipped unless `AUTOPLAY` is set):

  ```sh
  AUTOPLAY=career,quick AUTOPLAY_MISSIONS=5 AUTOPLAY_OUT=/tmp/ap.txt \
    pnpm vitest run src/game/autoplay.soak.test.ts
  ```

  `career` flies `AUTOPLAY_MISSIONS` consecutive missions for 20 pilots (all
  four nations, dates 1915-08..1918-10), applying each result through the
  campaign (promotions, medals, wounds, fates) and logging a debrief line;
  `quick` flies every quick-mission type. `AUTOPLAY_QUICK_REPS=N` repeats each
  quick setup with N fixed seeds, and `AUTOPLAY_DIFFICULTY=recruit|pilot|ace`
  sets the career difficulty. `AUTOPLAY_SEED_BASE=N` offsets the career pilots'
  seeds so parallel runs sample different careers. The quick setups include the
  Quick Mission screen's default (`QUICK_DEFAULTS`, src/data/quickDefaults.ts);
  `AUTOPLAY_QUICK_SETUPS=default,camel,dvii` and
  `AUTOPLAY_QUICK_TYPES=dogfight,ground-attack` select setups and types, and
  `AUTOPLAY_QUICK_BY_SETUP=1` summarises per setup as well as per type. The output ends with a per-type
  table: contact %, median contact time, success %, kills per mission,
  returned/killed/captured/wounded %, timeouts. ~110 missions take ~10 min.
  Note the AI player is a `veteran`; its death rate is an upper bound on a
  careful human's, not a target to drive to zero.

## Flight report

`FlightRecorder` (`flightRecorder.ts`) rides along on every flight and fills
`MissionResult.telemetry` (`FlightTelemetry` in `src/core/types.ts`) when the
flight ends. The debrief turns it into the flight report (see docs/PLAYTEST.md
"Human playtests"). It is headless: `FlightSession` feeds it `afterStep()` after
every sim step, and `frame()` and `frameWork()` every rendered frame, and a test
can wrap any `SimCore` (`src/game/testing/recordedFlight.ts`).

- **Hits taken:** `bullet-hit` events on the player.
- **Loss cause:** the autoplayer's rules (`LossCauseTracker`).
- **Combat time:** mission seconds with the player alive and an enemy within
  1.5 km, sampled at 10 Hz.
- **Each enemy's first pass:** `EntryTracker` (`src/ai/entryStats.ts`, the same
  geometry as the gunnery soak). Height advantage when he closed inside 600 m,
  from above (100 m or more), up-sun (within 15° of the sun seen from his
  target), and whether his target knew about him. For the player that is the
  HUD's `PlayerAwareness`: the same "could a human know?" model that gates the
  threat triangles.
- **Time compression:** real and mission seconds above 1x, and the highest
  factor.
- **Frame rate:** a 0.5 ms histogram of unclamped frame times. `p50` is the
  median, and `p95` is the rate at the 95th-percentile frame time (the slow end).
  `late` counts frames over 25 ms after the one before, `longestMs` is the longest such
  wait, and `workMs` is the game's own main-thread time per frame. Time in a hidden tab
  is left out, because nothing is drawn there.
- **Display** (`display`, added by `FlightSession`): the view's size in CSS pixels, the
  pixel ratio drawn at, the browser and its version, and in Chromium browsers the battery.
  Vivaldi passes for Chrome.
  Reading them together helps say what limits a slow flight:
  - `workMs` near the frame time: the game's own code, or a WebGL call waiting for a GPU
    that has fallen behind.
  - Little work, and a large view or pixel ratio: probably the GPU.
  - Little work and a steady 30 fps, on a computer running on battery: probably the browser's
    Energy Saver, which draws every page at 30 fps, below 20% charge or whenever unplugged,
    as the player set it (`chrome://settings/performance`; in Vivaldi,
    `vivaldi://settings/performance/`).
- **Gunnery** (`aim`, `aimStats.ts`; the autoplayer records the same): rounds and
  hits split into the player's and the AI crew's, since `outcome.hits` also counts a
  two-seater's AI-aimed rear gun. A gun is the player's when it belongs to the
  station he is at (`stationInputs.station`, the pilot's by default; `bullet-hit`
  carries `mountIndex`, and `stationForGun` in `src/data/crew.ts` maps it). While
  his fixed guns fire, seconds by angle from the gun line to the true lead of the
  enemy nearest it inside 400 m and 30° (1° buckets to 20°); while any of his guns
  fire, seconds by range to the target nearest the gun line (50 m buckets to 1 km).
  Each time an enemy inside 400 m comes within 10° of the gun line's lead, the
  seconds to his first fixed-gun shot. This is what the autoplayer's human-like
  pilot is fitted to (docs/ai.md "Human-like pursuer").

A recorder failure is logged and the debrief goes on without telemetry.

**Replay.** `src/game/replay.soak.test.ts` (skipped unless `REPLAY=<report.json>`;
wrapped by `pnpm exec node tools/playtest/replay-report.mjs <report.json>`) flies a report's
mission with `runAutoplay` at the report's realism, `REPLAY_REPS` times (default
8). It prints one line per run and a `fairnessLine` row (`autoplaySummary.ts`,
shared with the fairness soak). Run 0 uses `headlessModules`, the game's own seeds,
and repeats exactly: a headless flight is deterministic. Runs 1 and up use
`seededHeadlessModules(n)`, which reseeds combat's chance draws and each AI
controller. `runAutoplay` takes `modules` for this. `--browser` launches the
mission in a running dev server through `window.__rb2.services.launcher.fly`.


## Replay and photo mode

Step 9 of the visuals plan (docs/visuals.md), the part that doesn't wait for the new renderer.
Not the flight-report replay above: that flies the mission again with the autoplayer, and
this shows the player's own flight as it was. Airfield Defense keeps no tape.

**How a player uses it.** "Watch the flight" on the debrief's combat report plays the flight
that just ended, in quick missions and in a career. "Photo mode" on the pause card (on a touch screen: Menu, then Pause), and on the
replay's bar, stops the picture for a photograph; "Save picture" downloads it as a PNG.

**The tape** (`replay/tape.ts`, `tapeRecorder.ts`). `FlightSession` starts it in `setup()`
(`startTaping`, `replay/lastTape.ts`), calls `afterStep()` after each sim step, and keeps it
in `teardown(true)` when the flight ends with a debrief. Starting a flight lets the last tape go.
The recorder is pure: it reads `SimCore`'s world, combat and bus, and writes typed arrays sized
once, so a frame allocates nothing (`tape.test.ts` counts the garbage collections).

- Frames, 20 a second of flight time: each aircraft's position, orientation, velocity and
  angular velocity, engine rpm, airspeed, angle of attack, sideslip and g, fuel, controls, the
  guns fired since the last frame,
  each gun station's aim, damage by zone, fire and smoke, crew, engines, bombs
  aboard, outcome and whether it is in play; balloons' position and state; ground targets'
  state; where the frame's bombs in flight are in the bomb ring. Damage, health and fuel take a
  byte each, with the ends exact: 255 only at 1 and above (an engine at 0.9999999999999999 is not
  dead), 0 only at 0 and below.
- Tracers: each as it left the gun, and the frame by which it had ended (within one frame).
- Events: those that set off effects and sounds (`eventCodec.ts`), with their times. Radio,
  objectives and the mission's end are left out.
- Bounded: 30 MB in all (`BUDGET_BYTES`). The rings of events (98,304), tracers (49,152) and
  bombs come first, about 6 MB. The bomb ring has room for every bomb aboard at take-off to fall
  for 45 s (`BOMB_FALL_S`; at least 16,384 records, at most 8 MB), so a raid keeps all its bombs:
  five Breguets' 160 take about 5.5 MB. The frame ring gets the rest, up to 15 minutes
  (`WINDOW_S`). A single-seater takes about 60 bytes a frame (3 more for each gun station of the
  flight's most crewed aircraft), so a dogfight of five keeps 15 minutes
  in about 6 MB of frames, about 20 aircraft still fit 15 minutes, and 30 get about 10. Each ring drops its oldest records first, and
  `startTime` is the first moment all of them still cover.

**Playback** (`tapePlayer.ts`, `tracks.ts`). `TapePlayer` makes entities of the flight's own
shapes and puts them at any time: positions by cubic Hermite from the recorded velocities,
orientations by each sample's angular velocity blended between the two (plain slerp was off by
half a degree in a snap roll), and everything discrete from the last sample. Tracers are flown
from the gun with the round's own drag and gravity at the sim's step, and bombs on from the last
sample with the sim's own `stepBomb` (drag and wind), within a millimetre of where they fell
(`bombs.test.ts`). `advance(t, emit)` hands
each event between the last time and `t` over once, in order; `seek(t)` moves without any.
`tape.test.ts` flies a dogfight in Node and checks the playback against the flight at every
fifth step: flying aircraft within 2 cm and 1° at worst (0.2° at the 99th percentile), wrecks within
1 m (one that strikes the ground between two samples), the same after jumps in any order.

**Watching** (`replaySession.ts`, `replayScene.ts`, `replayWorld.ts`). `FlightLauncher.replay`
(`src/core/interfaces.ts`) mounts a `ReplaySession`, which builds a world renderer, the aircraft
visuals and the audio as a flight does, and feeds them through `WorldQuery` (`replayWorld`),
`AircraftEntity` views and `handleEvent`. Nothing is simulated again. A jump either way runs
`ReplayScene.afterJump()`: `WorldRenderer.clearEffects()` takes away smoke, fire, flashes and fire lights (so a jump
forward piles no flames up at the new place, nor leaves a light at the old one), and the craters after a jump back
only: a jump forward keeps them, since the new time has them too. In the next frame each burning or smoking aircraft
gets the last moments of its trail laid along its path at once (`EffectsSystem` `layTrail`), so a paused jump or photo
mode after one shows its flame. A jump to the time already shown (L at the end) is none. After a jump back
each aircraft visual that shows more damage than the new time had (bullet holes, a lost wing),
each wrecked ground target, each burnt balloon and each balloon whose observer had not yet jumped is made again. A jump asked for during that
waits, and the last one asked for wins. The replay registers as the flight in progress
(`activeFlight.ts`), so error recovery ends it; a failing frame or jump, or a lost graphics card, ends it
too, and the player is back at the debrief with a note. It is silent while paused, at its end
and in photo mode.

**Cameras** (`replayCameras.ts`): orbit around any aircraft, the game's own chase and fly-by
(`CameraRig`), the cockpit, and a free camera; a change glides over 0.8 s.

**Photo mode** (`photoMode.ts`, `livePhoto.ts`, `savePicture.ts`). The world stands still,
the HUD goes, and the camera orbits or flies free near one aircraft, with field of view and roll.
From a paused flight it can't tell the pilot more than his views do: the camera stays within
80 m of his own aircraft (`LIVE_REACH_M`), the lens no narrower than 45° (`LIVE_MIN_FOV`), no
labels are drawn and no time passes; Back returns to the pause card at the same moment. From
the replay the reach is 2 km and the lens 15°. "Save picture" draws one picture at
`devicePixelRatio` through `WorldRenderer.resize` and reads it with `canvas.toBlob` in the same
task, then puts the size back.

**Controls.** The bar's buttons take Tab, the arrows and a controller's D-pad and A, as the
game's other cards do (`src/ui/nav.ts`); Esc or B leaves photo mode, then the replay. With the
controller switched off in Options, none of it reads the controller, and a flight stick never turns
the camera. Photo mode takes the input while it is open, so the replay's camera is where it was
when the player comes back. After the replay, the debrief's Continue has the focus.

| Input | Replay | Photo mode |
|---|---|---|
| Drag (mouse, one finger) | Turn the camera | Turn the camera |
| Wheel, pinch | Zoom (orbit), forward (free) | The same |
| W A S D, R F | Fly the free camera | Fly the free camera |
| Q E | | Roll |
| K, or Space on the picture | Play or pause | |
| J / L | Back or on 10 s | |
| , / . | Slower or faster (¼× to 4×) | |
| T / Shift+T, [ / ], LB / RB | Next or previous aircraft | Orbit or free (LB / RB) |
| F1–F5 | Cockpit, chase, fly-by, orbit, free | |
| P | Photo mode | |
| Right stick, LT / RT | Turn; zoom or fly | The same |
| X / Y | Play or pause / next camera | — / orbit or free |

**Tests.** `replay/tape.test.ts` (above); `tests/e2e/replay.spec.ts`: photo mode from the pause
card and back to the same moment, a saved PNG at the screen's size from both ways in, the
replay's cameras, jumps and speeds, Tab order, a controller, and leaving to the debrief. With
`REPLAY_SHOTS=<dir>` it keeps its pictures there.

## Robustness

### Long sessions (no per-flight leaks)

A flight builds a fresh canvas, `WebGPURenderer`, scene, workers and audio
loops; all of it must go when the flight ends.

- **GPU sweep.** three.js adds a `'dispose'` listener to every geometry,
  material and texture it uploads, and `WebGLRenderer.dispose()` does not
  remove them. Anything that outlives the flight — the aircraft model cache,
  livery canvases, shared balloon materials, three's own module-level DFG LUT —
  would otherwise pin every past renderer with its GL context and programs.
  `WorldRenderer.dispose()` therefore first calls `releaseGpuResources`
  (`src/render/releaseGpu.ts`), which disposes everything reachable from the
  scene (including renderer-injected uniforms), then force-loses the context.
  Shared resources stay usable: three re-uploads them next time. The flight
  session disposes the renderer *while aircraft are still in the scene*.
- **Livery cache** (`src/render/aircraft/livery.ts`) is an LRU capped at
  `LIVERY_CACHE_MAX` (48): every squadron mate has a personal marking.
- **Teardown** isolates each step, so one throwing `dispose` can't leave the
  `fly()` promise unsettled.
- **Soak test**: `E2E_PORT=5323 pnpm e2e:soak` (`E2E_SOAK_FLIGHTS`, default
  20) flies consecutive quick and career flights in one page and asserts,
  after every flight: 0 live graphics devices (WebGL contexts or WebGPU devices,
  seen by `tools/playtest/graphics-probe.mjs`), no WebGPU memory left held,
  0 workers, no extra rAF loop, no live audio source with music off, and
  bounded DOM/listener/heap growth. It fails if a flight made no graphics
  device or the first built no shader, because the probe would then be blind.
  Historical D-055 leak-sweep evidence: each flight previously left its context
  alive (6 flights → 6 contexts); the sampled 20-flight sweep levelled near 26 MB
  heap and 1,200 DOM nodes. PR #14 skipped the gated soak; current heap acceptance
  requires an explicit new soak run, not those old figures.
- **Hunting a leak**: with a dev server running,
  `pnpm exec node tools/playtest/retainers.mjs <port> diff 2 3` lists the object
  groups that grow per flight, and
  `pnpm exec node tools/playtest/retainers.mjs <port> path 3 <CtorName|~prefix>` prints
  the retainer path from a GC root.

### Errors

| Failure | Behaviour |
|---|---|
| Exception in a frame or in flight setup | Flight tears down, `fly()` rejects, "Flight interrupted" card (`#rb-flight-error`). Nothing is recorded. |
| Exception in audio during a flight | Audio is switched off for that flight; the flight continues. |
| Graphics device or WebGL context lost | Three restores neither, so the simulation holds still, the HUD says "restoring", and a new renderer starts on a new canvas beneath the flight's first one, which keeps the input, focus and pointer lock (`rendererRecovery.ts`). Terrain streams in, every pipeline is built, and the flight goes on: "Graphics restored". A device lost again meanwhile starts another, up to 4 in a flight; a loss while the flight loads recovers behind the loading screen. A renderer that starts after `CONTEXT_RESTORE_TIMEOUT_MS` (8 s) is released when it arrives. If none can be brought back, the flight ends there as if the player had ended it (a safe end where "End flight" would be one, else an abandon): debrief, career entry and victories kept, and the debrief says the graphics failed (`MissionResult.graphicsLost`). Before take-off nothing is kept: "The flight could not start". Airfield Defense, lost at any time, ends the battery. |
| WebGL 2 without float color buffers | The renderer refuses to start, with a message saying why (every preset draws through half-float targets). |
| Uncaught error / rejection outside a flight | Fatal overlay (`#rb-fatal`) with "Return to menu" (`App.restart()`: aborts any flight, remounts the UI) and "Reload". ResizeObserver loop noise is ignored. |
| Missing aircraft GLB | Procedural fallback mesh (`src/render/aircraft/fallbackModel.ts`). |
| No WebAudio | `NullAudioEngine` (silent). |

`tests/e2e/robustness.spec.ts` covers each row, using the
`throwNextFrame` / `simulateContextLoss` debug hooks and request routing for
the missing GLB.

### Saves

`CareerStore` (`src/campaign/storage.ts`, tests in `storage.test.ts`):

- **Read-modify-write**: each mutation re-reads storage and changes only its
  own pilot, so two tabs never erase each other's careers.
- **Quarantine**: a record that fails validation is kept in `quarantined`,
  never dropped by the next save.
- **Newer version**: a document with `version` above ours is never written
  (`readOnly`); changes stay in memory for the session.
- **Migration**: `migrate()` upgrades old documents (version-less → v1). Add a
  step there with every schema change and bump `VERSION`.
- **Corrupt JSON** is copied to `rb2r.campaign.v1.corrupt-<time>` before the
  store starts afresh.
- **Quota**: a refused write leaves memory authoritative until one succeeds.
- **Interrupted flights**: a career changes only when `applyMissionResult` runs
  after a flight, and missions are generated deterministically from the
  pilot's state. Closing the tab mid-flight therefore loses nothing and skips
  nothing: the same sortie is waiting (e2e: "closing the tab mid-flight…").
  The flip side: quitting a doomed flight dodges its outcome (no "ironman" mode).

### Bundles and the production build

- Historical D-056 sizes: boot/menu bundle ~580 kB (180 kB gzip), lazy flight
  chunk ~670 kB. The current split also has an independent defense loader and
  shared chunks; use build output for actual sizes. The flight half is prefetched
  when the browser is idle after menus mount
  and awaited by the first `launcher.fly()`. Workers are their own chunks.
  Dev harness pages (`dev/*.html`) are not part of the build.
- `base: './'` makes the build hostable from any path. `assetUrl()` returns
  absolute URLs because a relative `url()` inside a CSS custom property
  resolves against the stylesheet (`dist/assets/`) rather than the document.
  That bug hid the title key art in production builds only.
- Check a build: `pnpm build && pnpm preview --port 5325 --strictPort`, then
  `pnpm prodcheck 5325` (or `pnpm prodcheck 5326 /sub/` against
  `vite preview --base /sub/`). The check loads the menus, flies a mission,
  and fails on any 4xx, any asset served as HTML, any console error, a missing
  GLB or worker, the lazy flight chunk not loading, or a blank frame.
- Check the deployed site the same way: `pnpm prodcheck https://chrisvaillancourt.github.io/red-baron-2-reloaded/`.
  Every run uses a fresh browser context, so it measures a cold-cache first load.
