# Deferred and externally blocked TODOs

[STATUS](STATUS.md) is the **only live dispatch queue**. This register preserves genuine
external blockers and untriggered conditional ideas, not another ready-work list.
A trigger is a reason to reconcile evidence and assign a bounded contract, not automatic
permission to implement. Stable IDs below remain stable when wording or ownership changes.
The integration owner moves eligible work through STATUS; open contracts are in
[BACKLOG](BACKLOG.md), history in [BACKLOG-ARCHIVE](BACKLOG-ARCHIVE.md) and module notes.

## Provenance and limits

Intake: 2026-10-05 UTC, exact base `a91f9b478b964491d1b86f1e493a7969eaab1068`.
The complete friction/source/historical inventory and Q-13/Q-08 read-only audits were
read; their source observations are not fresh execution or physical-device evidence.
Historical measurements keep their own revisions. No hardware compatibility, license,
policy, Claude configuration, authentication/signing bypass or workspace removal is
approved by this register. Existing delivered features and measured rejections are not
reopened merely because old prose mentions them.

Owner labels identify who can supply the prerequisite or define the future contract;
they do not claim a running worker. All acceptance below is **future acceptance**, not
an exercised result. Any dated trigger is explicit; other triggers have no promised date.

## Exhausted review retention

The parent counts at most **three independent review rounds per candidate/scope**:
initial review plus at most two correction/re-review cycles. Each round has independent
Standards and Spec review of an exact frozen revision; a corrected revision does not
reset the count. If round three retains blockers, preserve the branch, worktree,
retained patch and complete findings. Record a task-specific entry here with:

- Task/scope, three round numbers and exact reviewed revisions, full integration base.
- Owner, workspace/branch and concrete retained patch/evidence paths.
- Reason/unresolved findings and precise observable acceptance needed to clear them.
- **Concrete resumption trigger**, such as named owner decision, supplied missing
  fixture or upstream fix receipt; neither “later” nor another automatic retry suffices.

The parent marks STATUS **deferred**, links that entry, releases the implementation
track and does not publish the red candidate. A trigger requires evidence reconciliation
and an explicit newly bounded parent assignment before resuming. This is not an
unattended scheduler or another ready queue. No candidate is recorded as exhausted
without an actual third-round unresolved receipt.


## Blocked task contracts

Open Q-item contracts (goal, acceptance, non-goals, state) live only in
[BACKLOG](BACKLOG.md); the table that used to be here is preserved in
[BACKLOG-ARCHIVE](BACKLOG-ARCHIVE.md#deferred-todos-blocked-task-table-before-2026-11-04).

- Q-07: [BACKLOG](BACKLOG.md#q-07--human-like-pursuer-calibration).
- Q-08-TUNING, Q-08-HUMAN: [BACKLOG](BACKLOG.md#q-08-tuning--bomber-pacing-and-interception-tuning).
- Q-09-DAMAGE, Q-09-SPONGE, Q-09-DAY, Q-09-RAID-ENEMY: [BACKLOG](BACKLOG.md#q-09-damage--damage-path-default).
- Q-10: closed, moved to Ubuntu 26.04 (D-077).
- Q-12-PHYSICAL: [BACKLOG Q-12](BACKLOG.md#q-12--high-end-modern-iphone-playability).
- Q-13-PHYSICAL, Q-13-OPTIONS: [BACKLOG Q-13](BACKLOG.md#q-13--xbox-controller-coverage-and-ergonomics).
- Joystick on real hardware: [checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller). The owner no longer has a
  Logitech Extreme 3D. Its support (D-125) stays in, tested with a simulated stick. Run the checklist if one turns up, or
  when a player reports a fault.
- Q-06: closed, dropped (D-121).

## Conditional developer tools and fixtures

| Stable ID | Reason / missing prerequisite | Unblock trigger | Owner | Acceptance after unblock | Source |
|---|---|---|---|---|---|
| F-43 (includes F-64) | One noninteractive partial-staging utility request, explicitly deferred; not two tracks. | Recurring concrete partial-staging need. | Tools lead | Only selected current index-diff hunks staged; caller content/unrelated index untouched; spaced paths/add/delete/multiple hunks covered; binaries/renames/no-hunk input fail clearly. Prefer separate logical edits now. | [FRICTION F-43/F-64](FRICTION.md#open); [BACKLOG debt](BACKLOG-ARCHIVE.md#debt-dispositions) |
| F-2 | Fairness custom setup reader is absent, but sweeps are not currently required. | Candidate setup sweeps recur. | Survey-tools lead | One inspectable `AI_FAIR_SETUP` JSON cohort actually reaches both real reporters; default sets unchanged; invalid/empty cohorts fail; effective inputs recorded. Distinct from active F-53 quick overrides. | [FRICTION F-2](FRICTION.md#open); `src/ai/fairness.soak.test.ts` |
| F-6 | Node unit environment has no actual DOM consumer need assigned. | Next UI task needs real DOM interaction unit tests. | UI/tools lead + integration owner | Dev-only DOM environment with decision/dependency approval and an actual consumer regression; pure tests remain Node; browser focus/render/controller gates remain separate. | [FRICTION F-6](FRICTION.md#open); `vite.config.ts` |
| F-73 | Whole AircraftVisual lifecycle lacks fixture; fallback mesh alone cannot supply canvas textures/real constructor seam. | Next render task requires whole-visual tests. | Render lead | Real constructor/update/crew/bomb/material ownership and multiple-instance disposal execute with explicit canvas/texture solution; no fake network fallback; shipped GLB/browser proof remains separate. | [FRICTION F-73](FRICTION.md#open); [models](models.md); `src/render/aircraft/aircraftVisual.ts` |
| F-7-HOOK | Debrief page order/selectors already documented; speculative hook would add a second convention. | Repeated concrete navigation behavior selectors cannot cover. | UI lead | Bounded page-selection seam addresses the identified behavior without changing conditional page order or other navigation. | [FRICTION F-7](FRICTION.md#open); [UI](ui.md); [BACKLOG debt](BACKLOG-ARCHIVE.md#debt-dispositions) |
| F-69-VITEST | Native full-graph SSR measurement is delivered; separate scratch-Vitest config is only a residual test-framework need. | Genuine Vitest-specific scratch experiment. | Tools lead | Explicit opt-in config selects requested scratch tests only; default CI discovery unchanged; missing selector fails. No TS runtime transpile loader resurrection. | [FRICTION F-69](FRICTION.md#open); [Architecture exact probes](ARCHITECTURE.md#exact-cpu-differential-probes) |

## Upstream harness conditions (not game-source tasks)

Each defect retains its own ID even where mitigations overlap. No local gameplay workaround,
weakened integrity guard or global harness patch is authorized by this table.

| Stable ID | External condition | Unblock trigger | Owner | Acceptance on current upstream version | Source / mitigation |
|---|---|---|---|---|---|
| F-82 | Browser-open viewport mismatch and stale LSP reference locations. | Upstream correction/current-version proof. | Harness maintainer + reporting owner | Requested viewport is actual CSS/backing/PNG size; post-edit references are fresh. | [FRICTION F-82](FRICTION.md#open); verify actual dimensions, fresh file anchors. |
| F-87 | Video preview writes transient directories into checkout; local 18.6.0 patch is not portable upstream proof. | Loaded upstream fix verified after upgrade/restart. | Harness maintainer + reporting owner | Fresh preview/contact-sheet reads retain behavior with no workspace writes. | [FRICTION F-87](FRICTION.md#open); avoid unpatched reads during integrity checks. |
| F-91 | jq substitute slurps per-file instead of one multi-file aggregate. | Upstream correction/current-version proof. | Harness maintainer + reporting owner | Real multi-file slurp yields one correct aggregate. | [FRICTION F-91](FRICTION.md#open); use one explicit programmatic inventory. |
| F-92 | Accessible-name lookup disagrees with observe; offscreen click fails to scroll. | Upstream correction/current-version proof. | Harness maintainer + reporting owner | Actual named element matches and offscreen scroll/click succeeds. | [FRICTION F-92](FRICTION.md#open); observed IDs/explicit scroll; native Playwright for critical input. |
| F-94 | Custom app.path launch ignores requested viewport (related to F-82, separate receipt). | Upstream launch fix/current-version proof. | Harness maintainer + reporting owner | Requested CSS/backing/PNG viewport matches without manual repair. | [FRICTION F-94](FRICTION.md#open); explicit setViewport/reload, no physical-mobile claim. |
| F-99-UPSTREAM | Attach/recovery pointer-lock WrongDocumentError and cropped resized CDP PNG; exact cause unproven. Operational native cutover already delivered. | Upstream owned-page attach/recovery proof. | Harness maintainer + reporting owner | Native capture, pause/resize, full PNG and teardown pass on current attach path. | [FRICTION F-99](FRICTION.md#open), D-112; shared native Playwright remains default. |
| F-108 | Bounded raw reads append pagination footer framing and corrupt concatenated structured data. | Upstream verbatim raw-mode correction/current-version proof. | Harness maintainer + reporting owner | Bounded raw chunks concatenate to original bytes and parse without footer stripping; normal paginated reader remains usable. | [FRICTION F-108](FRICTION.md#open); retain exact chunks and remove only known framing for current evidence, never modify game code. |
| F-112 | Internal-URI glob cannot discover known readable local artifacts; semicolon-separated local-URI grep is routed as one malformed URI. | Upstream URI-discovery/routing fix and fresh current-version proof. | Harness maintainer + reporting owner | Glob discovers known matching readable artifacts; multi-URI grep searches each named artifact without treating the joined text as one URI. | [FRICTION F-112](FRICTION.md#open); issues reported, read known artifacts separately meanwhile. No game-source patch. |

## Historical conditional ideas: preserve individually, do not redispatch

These entries retain old observations/preferences, not current reproduced defects. Source
pointers lead to the historical inventory and relevant module. A trigger requires fresh
problem/evidence and an owned scope; prior rejected designs remain rejected.

H-35 to H-42 were found during the refactors of December 2026 ([D-130](../DECISIONS.md)), in the code of `f394e60`,
and left alone because a refactor should not change how the game plays.

| Stable ID | Conditional idea / reason | Trigger | Owner | Acceptance after trigger | Source |
|---|---|---|---|---|---|
| H-01 | First-visit balloon difficulty; veteran autoplay mortality is not human preference. | Human ratings find actual balloon defaults punishing. | User + UI/AI lead | Agreed policy, real first-visit/persisted choices and balloon cohort measured. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-02 | First-visit escort difficulty. | Human ratings find actual escort defaults punishing. | User + UI/AI lead | Agreed policy and real first-visit/persisted escort cohort; no default-dogfight reopening. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-03 | Low-level defence beyond reversal; previous scissors/dive/climb/jinks performed worse. | Low fights still too easy after Q-06. | AI lead + user | Meaningful low-altitude threat with both pursuers, terrain safety and no collision/fairness regression. | [AI](ai.md), D-085 |
| H-04 | Split flightModules download chunk; old chunk sizes are not current measurements. | Real cold first flight slow on weak connection. | Game/performance lead | Cold-cache weak-network A/B, no eager menu imports or loading/error lifecycle loss. | [game](game.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-05 | Generic stalker patience/ambush frequency is a pacing preference. | Career players want more ambushes. | User + AI lead | Actual unaware-entry geometry, career pacing and fairness; not head-on-only benchmark. | [AI](ai.md); `src/ai/tactics.ts` |
| H-06 | Own wing does not occlude HUD sun glare exactly. | Current cockpit evidence establishes unwanted glare behind wing. | Game/render lead | Actual visible/wing-hidden sun captures with correct model/view geometry; no implicit AI perception change. | [game](game.md); `src/game/hudView.ts` |
| H-07 | Refuge priority near cloud is an untried variant; cloud escape exists. | Specific player evidence identifies poor refuge choice. | AI lead + user | Define bounded priority problem, both-pursuer/collision/fairness measurements. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-08 | Signature straggler-score tuning; scoring already exists. | Specific rated evidence identifies shallow/wrong target preference. | AI lead + user | Actual signature-specific target/threat and fairness outcomes; no generic missing-feature claim. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-09 | Wingmen up-sun during stalk is an untried formation variant. | Player evidence identifies the formation weakness. | AI lead + user | Bounded formation contract and real ambush geometry/collision/mirror checks. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-10 | Lafayette player US rank ladder differs from French service intent. | Lafayette careers receive attention and rank-transfer policy agreed. | Campaign lead + user | French ranks until 103rd transfer; equivalence/promotion, old saves and transfer date covered. | [campaign](campaign.md), [PLAYTEST](PLAYTEST.md) #11 |
| H-11 | Near-black tree-lined ribbon seen historically from 2 km; cause unreproduced. | Current location/altitude visual reproduction. | World/render lead | Matched actual-engine images identify tree/road/wood contributor before change. | [world](world.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-12 | Fixed-axis trench bays may stretch on east-west front. | Players notice stretched bays. | World/render lead | Arc-length-aligned near/far captures across orientations; audit worker/chunk transport if adding attribute; no LOD/width/AA seams. | [world](world.md); `src/render/terrain/terrainMaterial.ts` |
| H-13 | Muted dawn drama is a visual preference. | Players request more dawn drama on current build. | Render lead + user | Matched dawn/day captures, correct low sun and measured performance. | [world](world.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-14 | Muted dusk/golden-hour drama is a distinct visual preference. | Players request current dusk/golden-hour change. | Render lead + user | Matched day/dusk captures preserve sky/light correctness and performance. | [world](world.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-15 | Busy openfield strips at 700–1500 m; distance averaging already exists. | Current players still notice contrast/shimmer. | World/render lead | Matched 700/1000/1500 m captures reduce busy contrast while retaining near identity, no duplicate averaging. | [world](world.md); `src/render/terrain/terrainMaterial.ts` |
| H-16 | Long burning-aircraft flame trails may feel arcade-like; old length unmeasured now. | Current players object to the effect. | Render lead + user | Actual burning aircraft across speed/quality with shorter perceived flame, smoke/visibility intact. | [world](world.md); `src/render/effects/effectsSystem.ts` |
| H-17 | Full-follow cockpit toggle is an optional player preference; limited aim lead exists. | Players request old view. | User + game/UI lead | Settings/core/game/UI ownership agreed before dispatch; both views and existing camera controls verified. | [game](game.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-18 | Remaining E.III aiming rock needs current evidence; earlier airframe fixes rejected. | Players report current rocking. | AI/sim lead | Multi-start real-sim/actual-view comparison, preserve instructor margins; no resurrection of rejected fixes without new evidence. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-19 | Veteran-defender ground attacks may be hard by chosen difficulty. | Comparable human complaints at that difficulty. | User + AI/UI lead | Rated ground-attack cohort and agreed difficulty target before tuning. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-20 | Hard quick-survey setups are not automatically balance bugs. | Comparable rated complaints for the exact setup. | User + AI/UI lead | Explicit cohort/difficulty target and bounded measurements; do not reuse archived percentages as current baseline. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-21 | Veteran-career mortality is conditional balance policy. | Comparable career complaints/ratings. | User + campaign/AI lead | Rated career cohort, agreed target and exact revisioned surveys. | [AI](ai.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-22 | Pre-Dec-1915 German recon uses deliberate C.III fallback; Aviatik C.I content gap. | 1915 careers get attention. | Data/sim/render/campaign leads | Sourced/calibrated real Aviatik spec/model/livery/service pool/mission flow in bounded coordinated slices, not a rename. | [bombers](bombers.md), [STATUS archive](STATUS-ARCHIVE.md); `src/campaign/twoSeaters.test.ts` |
| H-23 | D.H.2 boom/prop interference is historical model debt, old dimensions unconfirmed. | Model task/current player evidence warrants correction. | Model/render lead | Measured shipped boom/disc clearance and actual runtime screenshots; flight performance unchanged. | [models](models.md), [STATUS archive](STATUS-ARCHIVE.md) |
| H-24 | Persistent whole squadron roster beyond quarterly reseeding is future design. Dead-mate revival already fixed. | Owner requests persistent roster design. | User + campaign lead | Save/identity/transfer contract; persistent living identities, lost mates never revived, old saves valid. | [campaign](campaign.md), [STATUS archive](STATUS-ARCHIVE.md); `src/campaign/names.ts` |
| H-25 | Workspace cleanup needs the owner's approval and an ownership audit. | Since 2026-11-04 the owner approves removing worktrees that `tools/dev/worktrees.mjs` lists as safe; anything else still needs explicit approval. | User + integration owner | Run `worktrees.mjs` first; archive ignored evidence (`tools/dev/scratch`, `test-results`, `playtests/inbox`) in one step and remove in a separate one; preserve protected merges, inboxes and user playtests. | [AGENTS Work in progress](../AGENTS.md#work-in-progress) |
| H-26 | Rough/sloped-field bomber operation not established by delivered readiness. | Actual field use requires acceptance. | Sim/game lead + user | Exact loaded aircraft/field slope/roughness measured through takeoff/landing; no claim from flat-field tests. | [bombers](bombers.md), D-101/D-103 |
| H-27 | Crosswind bomber limits remain unmeasured. | Player evidence or explicit crosswind acceptance request. | Sim/game lead + user | Revisioned wind/field/load envelope with real sim and game evidence; no automatic performance retuning. | [bombers](bombers.md), D-101/D-103 |
| H-28 | Bomber squadron additions are content/policy, not Q-08 measurement acceptance. | Explicit historical roster/content choice. | User + campaign/data lead | Sourced roster/date/pool and save/mission invariants, independently scoped. | [bombers](bombers.md); Q-09-DAY above |
| H-29 | Night bombing is separate policy/content scope. | Explicit owner night-bombing request. | User + campaign/game lead | Agreed visibility/mission/eligibility/runtime acceptance, not inferred from all-seven daytime Quick coverage. | [bombers](bombers.md); Q-09-DAY above |
| H-32 | Crater walls stair-step and checker at low altitude: the terrain bump uses screen-space derivatives of `tBump`, which are per 2×2 pixel quad. Present before the visuals pass; clamping the bump tilt did not help. | Players notice it while strafing, or a terrain shader task touches craters. | World/render lead | Analytic or world-space finite-difference crater gradients (about 3× the crater cost near the camera) with matched `low-somme-40` captures and frame-time A/B. | [world](world.md); `src/render/terrain/terrainMaterial.ts` |
| H-33 | Cloud shadows darken terrain, trees, towns and aerodromes, not aircraft, balloons or ground targets (D-124). | A capture shows an aircraft or target lit inside a shadow and it reads wrong. | Render lead | `addCloudShadows` on those materials (aircraft materials are built per visual in `aircraftVisual.ts`) with in-shadow captures. | D-124; `src/render/cloudShadows.ts` |
| H-34 | `FlightSession.samplePixels` re-renders its frame with post off, which adds one near-zero frame-time sample to `stats()`. QA-only. | Someone combines pixel sampling with performance measurement. | Game lead | Exclude the sampling render from frame timing. | `src/game/pixelSampler.ts` |
| H-39 | While one of the finest chunks is missing, the terrain can draw a 65 km chunk in place of all the detail there: 12 of 3,600 frames in a simulated minute. | The ground flickers to a coarse shape in play. | Render lead | A missing chunk is covered by its nearest loaded ancestor only. | `src/render/terrain/` |
| H-40 | With `startOnGround`, "destroy aircraft" objectives usually fail in the first half second, because targets over 15 km away over their own lines count as escaped. Seen; only tools and tests use the option. | A career mission starts on the ground. | Campaign/game lead | A target can escape only after the flight has met it or taken off. | `src/game/objectives.ts` |
| H-41 | Map drawing: "Corrected to…" runs out of the title box, the scale label crosses its box, aerodromes off the sheet show a name without a symbol, and the paper loses its grain after a graphics reset. Seen. | Next map task. | UI lead | Each fixed, with a before and after picture. | `src/ui/map/` |
| H-42 | Small faults: `mission-end` is sent after its listeners are gone; the quick mission screen does not check a saved mission type; a quick dogfight moved by cloud keeps the home field of its first position; the flight recorder logs `?` for the phase of an AI pilot who took over partway; leaving while aircraft load does not release those already loaded. | A task touches the code in question. | Game lead | The fault is fixed with a test in that task. | `src/game/flightSession.ts`, `src/game/simCore.ts`, `src/ui/screens/quick.ts`, `src/campaign/` |
| H-47 | Moving gusts (D-141) made the air rougher, and the AI's bombing raids succeed less often: 54–71% of them, from 79–83%. In the roughest weather, aiming with the mouse is harder too. | The owner finds the air too rough, aiming in it too hard, or raids too hard. | Sim/AI lead + user | An agreed raid success rate, measured with the `raid` soak: soften the gusts, or steady the AI's bomb run and the mouse steering. | D-141; `src/sim/atmosphere.ts`, `src/ai/bombRun.ts` |
| H-48 | No trees are drawn at all more than about 2,500 m above the ground: the draw radius halves there, to less than the height itself. It was so before step 1 of the visuals plan. | Steps 5 and 6 of the visuals plan, which decide how far trees are drawn, or someone notices woods going bare in a climb. | Render lead | Woods keep their trees, or something that looks like them, up to the height where they are smaller than a pixel. | [visuals plan](visuals.md); `src/render/trees.ts` |
| H-49 | The distant version of an aircraft (D-142) still has most of the model's triangles (a Camel 7,000 of 7,800), at a size of 14 pixels, and a wing that falls off is drawn in full detail at any distance. | Many more aircraft in one view, or finer models (step 8 of the visuals plan). | Render lead | A few hundred triangles with the same outline in the hangar pictures, and distant debris drawn with the distant material. | D-142; `src/render/aircraft/distant.ts` |
| H-51 | Painted ground (D-145): after much low flying, distant land use that changed with the terrain's detail can stay out of date, because near strips always go first. | Someone sees a wood or a town edge in the distance that is wrong until you get close. | World/render lead | The waiting repaint shrinks to nothing within a minute of level flight, within the same limits per frame. | D-145; `src/render/terrain/paintedGroundPlan.ts` |
| H-50 | Replay (D-143): a jump clears smoke, fires and craters and doesn't build them again, tracers end up to 40 m past what they hit, sound plays at normal pitch at every speed, a lost graphics card ends the replay, a sound still on its way when the game is paused is dropped and not heard after, and the debrief plays its usual music afterwards, not the music for how the flight ended. | Someone notices one of them, or the replay gets its next feature. | Game lead | Effects rebuilt from the taped events before the new time, the exact end of each bullet, the flight's own recovery used by the replay, and a way to ask the audio engine what was playing. | D-143; `src/game/replay/` |
| H-52 | Aircraft up close (D-148): propellers share the instrument board's grain and have no laminations, wheels have no spokes, trailing edges are scalloped only in shading, tails have no ribs, inline engines have no manifolds or radiator cores, the sights point at the aiming mark, 0.3 degrees under where the bullets meet, and the wing relief of every type flown stays in memory (1 MB each). | Aircraft models are next worked on. | Game lead | Each in `tools/blender/aircraft_gen.py`, or in the wing relief for tails. | D-148; `docs/models.md` |
| H-53 | Towns and hedges (D-147): near a town or the front no hedges grow, but the field edges that would carry them are still painted dark. Network roads cross some aerodromes in use. Churches don't follow a slope as houses do. Two hedge trees can stand close together where two cells meet. If the hedge worker fails, the main thread builds a whole cell in one frame, up to about 90 ms. | The ground pattern is next changed, or someone notices one of them. | Game lead | The shader given the rule that keeps hedges away from towns and the front, roads that go around a field, and a cell built over several frames. | D-147; `src/render/hedgeCells.ts`, `src/render/townTiles.ts` |
| H-54 | Fire (D-149): a wreck's fire is small from 600 m; at midday the aircraft's fire light still puts a bright patch on the lower wing from 15 m; a burning balloon's black smoke shows tan in the first seconds (its glowing billows and fire light); a burning aircraft's side tongues still stand out as a dark red crest at 200 m; at 400 m the flame, though drawn 1.7 times as wide, is a few pixels long, against the live game's long pale plume; and the smoke of a burning aircraft now starts right behind the flame, 3% more cover from a chase camera than before step 7. The old sort's pops were not visible in the one film made (side view, 30 m), so the gain from sorting every frame is shown only by the unit test. | A player or the owner finds a burning target hard to see, or a wing or balloon looks wrong; or the wreck fires are next worked on. | Render lead | A wreck fire as large as the live game's from 600 m, a wing lit warm without a white patch at midday, black balloon smoke, and a film from ahead of a burning aircraft with and without the every-frame sort. | D-149; `src/render/effects/effectsSystem.ts`, `src/render/effects/particles.ts` |
| H-60 | Tree shapes (D-151): woods have no ragged edge of shrubs; willows by rivers are drawn as oaks, since placement gives them the broadleaf kind; a tree's own lean and bulges come from its number in its batch, so they change (by under a pixel) where the near shape gives way to the far one at 1.3 km; the bulges bend each card a little; against a low sun the rim glows on a crown's whole outer clumps, wider than a real crown's thin edge; the woods view costs about 0.38 ms more than the old crowns on High (0.35 to 0.44 in three runs), at the edge of the 0.4 ms allowed; phones keep the round crowns until the leafy ones are measured on one; hedge pollards have no far shape and keep their near one at every distance; the orchard scene still stands about 80 m from the nearest fruit tree, so no close picture of one exists; and Low and Medium keep the round crowns. | Step 6 of the visuals plan goes on to woods and fields, the game lead measures `?trees=leafy` on a phone, or someone notices one of them. | Game lead | A shrub kind along wood edges and a willow kind by water (placement in `treeCells.ts`, which changes instance counts), a per-instance seed from the instance's position, a phone frame time with `?trees=leafy` against without (turn the leafy crowns on for phones in `presetFor` in `quality.ts` if it fits), and an orchard camera found from `townTiles.ts` at 30 m. | D-151; `src/render/treeShapes.ts`; `src/render/quality.ts` |
| H-54 | Fire (D-149): a wreck's fire is small from 600 m; at midday the aircraft's fire light still puts a bright patch on the lower wing from 15 m; a burning balloon's black smoke shows tan in the first seconds (its glowing billows and fire light); a burning aircraft's side tongues still stand out as a dark red crest at 200 m; at 400 m the flame, though drawn 1.7 times as wide, is a few pixels long, against the live game's long pale plume; and the smoke of a burning aircraft now starts right behind the flame, 4% more cover from a chase camera than before step 7. The old sort's pops were not visible in the one film made (side view, 30 m), so the gain from sorting every frame is shown only by the unit test. | A player or the owner finds a burning target hard to see, or a wing or balloon looks wrong; or the wreck fires are next worked on. | Render lead | A wreck fire as large as the live game's from 600 m, a wing lit warm without a white patch at midday, black balloon smoke, and a film from ahead of a burning aircraft with and without the every-frame sort. | D-149; `src/render/effects/effectsSystem.ts`, `src/render/effects/particles.ts` |
| H-55 | Smoke trails (D-149) at two rare moments. A replay's jump lays the last 1.5 s or 90 m of a burning or smoking aircraft's trail from its present speed, whenever the damage came: just after it caught fire the trail is too long (60 m where ordinary playback shows 5 m). And at 8x time compression the puffs are spaced by the frame's real time, not the flight's, so a fast dive's trail has breaks of 8 to 32 m (more at a low frame rate), still there for about half a second after the return to 1x. | The replay or time compression is next worked on, or a player notices. | Render lead | `layTrail` stops where the recorded damage began; trail placement gets the elapsed flight time (`dt` times `setTimeScale`'s value), which closed the breaks in a trial. A test on where puffs lie, not how many there are. | D-149; `src/render/effects/effectsSystem.ts` (`layTrail`, the trail's `dt`) |
| H-70 | Flat layers on the ground (`groundLayers.ts`): town streets are level across their width, so on about 8 % of their length, where the ground slopes sideways, the pale edge of the country road shows along the uphill side. Lanes, roads and the highest garden plots share one height (0.12 m) and can speckle where they overlap. Rivers cover the roads that cross them, since there are no bridges. | Someone notices one of them, or lanes are next changed. | Game lead | Lane quads tilted across their width as garden plots are, a height of its own for each layer, and bridges. | `src/render/townTiles.ts` (`packLanes`), `src/render/rivers.ts` |
| H-80 | A speed check that runs by itself on a phone. A throwaway page did it on 2027-01-01: one tap, then it flew the live game and a new build through the same views, left out the ground, clouds, trees and so on one at a time, and sent the times to the Mac. It found in ten minutes what every check on the Mac had missed. | Before clouds, trees, snow or far shadows go live on phones. | Game lead | The page as a tool beside `tools/dev/phone-preview.mjs`, with the builds to compare as arguments, and its result in the pull request. | F-205, [PLAYTEST](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller) |
| H-81 | The live world behind the menus (visuals plan step 9) is built on `feat/menu-world`, and it costs the menu and the loading of a flight nothing. It is held: the painted title picture is more striking than its three scenes, and on the other screens the paper panels hide most of it. | The new clouds, fire and trees are live. | Game lead | A scene framed like the title picture, a close chase above sunlit clouds, compared with that picture before it goes in. | `feat/menu-world` |

## Excluded from deferral (still active or already resolved)

- Debt in our own tools stays in [FRICTION](FRICTION.md) with its trigger, not this register.
  Being unimplemented is not an external blocker.
- **F-26/F-28/F-65:** Q-04 delivered the real adapters and 36-repetition defaults;
  do not reimplement. **F-90:** help was exercised; no replay rewrite. **F-63:**
  instruction fix is done, and the two-file utility is part of F-56.
- **F-95 signing:** historical PR10 local signing failure is superseded by the
  current authorized signed `9aa8c3d`, successful with existing settings and pushed
  only to `fix/workflowz-collision`. No authentication/signing change or bypass.
- Published bomber readiness/player access/per-engine prop behavior, F-71 prone
  station containment and F.E.2b second Lewis are delivered/superseded, not deferred.
  Attack-extension correction is current Q-05 integration, not a new design;
  SPAD mirror/return self-crash observations belong in its applicable fairness/survey
  evidence, not independent speculative fixes. Historical baseline replay is Q-03
  evidence with exact cohort/revision, not a hidden next-work queue.
- F-24 and related sandbox observations have documented harness-specific mitigations;
  current tool proof alone can establish upstream correction. F-97/F-98 are resolved
  operationally; verify effective browser/child root per future task, do not reopen.
- Intentionally skipped premises remain **Skip**: SwiftShader acceptance in place of
  real GPU, browser e2e in CI, Remotion/video pipeline, and measured-rejected D.V
  airframe/boom-zoom/high-yo-yo variants. Only an explicit new user requirement or new
  measured evidence changes their premise. This register does not authorize them.
