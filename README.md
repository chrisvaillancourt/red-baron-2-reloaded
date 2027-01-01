# Red Baron II: Reloaded

**[Play online](https://chrisvaillancourt.github.io/red-baron-2-reloaded/)**: no install,
just a desktop browser with WebGL2 and a real GPU.

A modern rebuild, playable in the browser, of Dynamix's 1997 First World War flight sim
*Red Baron II*. You fly as a German, British, French or American pilot over a 1:1-scale
Western Front, from July 1915 to November 1918.

![Title screen](docs/screenshots/menu-title.png)

> **Fan project.** This is a non-commercial fan rebuild, not affiliated with Dynamix or
> Sierra. It uses none of their code, art or sound. "Red Baron" is in the title only to
> refer to the original game. See [DECISIONS.md](DECISIONS.md) D-008.

## Play it

The quickest way is the [online build](https://chrisvaillancourt.github.io/red-baron-2-reloaded/),
which is redeployed from `main` whenever the game changes. To run it locally, you need pnpm 12 (it fetches the pinned Node 26 LTS itself) and a desktop browser with WebGL2 and a real GPU (Chrome, Edge,
Safari or Firefox).

```sh
sfw pnpm install   # Socket Firewall wrapper; plain `pnpm install` also works
pnpm dev           # then open http://localhost:5173
```

For a static build, run `pnpm build`; the build goes into `dist/`, and `pnpm preview`
serves it. Careers and settings are saved in the browser's local storage.

On your first take-off, a one-page **Flying School** card explains the controls. You can
open it again from the **Flying Manual** on the main menu.

### Your first flight

1. On the title screen choose **Quick Mission**. The default is a fair first fight: your
   Camel and a wingman against two veteran Fokker D.VIIs, head-on, meeting in about 25
   seconds. For a gentler start, set the enemy skill to Novice or Regular.
   Press **To the briefing**, then **Take off**.
2. **Click the flight view** to capture the mouse. With mouse-aim (the default), move the
   mouse to put the small circle where you want to go; the aircraft follows it. The view
   stays mostly forward, as in the original, and leads a little toward the circle.
3. **Space** or the left mouse button fires. Fire only when the target is close, inside
   about 200 m. Tracers show where your rounds go. If a gun jams, press **U** repeatedly.
4. **P** (or F4) padlocks your view on the nearest enemy; press it again, or **F1**, for
   the cockpit. **T** cycles targets.
5. **K** speeds up time on the way to the fight. It drops back to normal on its own when
   enemies come near, when you are hit, or when you fly low over enemy guns.
6. When no enemy is near, **N** ends the flight. **Esc** pauses and opens the flight menu;
   abandoning a career flight over enemy lines means capture, and the game asks first.

Then try a **Career**: enlist, read your orders at squadron HQ, and fly the sorties the
squadron gives you. Death or capture ends a career.

## What's in it

- **Career mode.** Enlist as a German, British, French or American pilot on any date from
  July 1915 to October 1918, in one of 32 historical squadrons. Squadrons include Jasta 2
  "Boelcke", Jasta 11, No. 56 Sqn, Naval 3, the Cigognes and the 94th "Hat in the Ring".
  - Each squadron flies the aircraft it had at that date.
  - You earn claims, which headquarters may or may not confirm.
  - You rise through the ranks and receive your nation's medals, up to the Pour le Mérite
    and the Victoria Cross.
  - A career also brings newspaper headlines, and you can be wounded, taken prisoner or
    killed.
  - 43 historical aces follow their real service dates, and some of them appear in your
    missions.
- **Missions:**
  - offensive and defensive patrols
  - escorts
  - interceptions of two-seaters
  - balloon attacks and balloon defence
  - ground attack
  - free hunts
- **Quick Mission.** Pick your aircraft, the enemy, numbers, skill, altitude, start
  position, time of day and cloud. You can also face a named ace such as Richthofen or
  Fonck.
- **Airfield Defense.** Man a first-person battery at Bertangles through five authored
  raids, ending with an airship attack. Switch between machine gun, cannon and timed
  flak; intercept bombs; protect headquarters, the ammo depot and the hospital.
  Repair, rebuild and upgrade between raids. Regular/Veteran difficulty, optional
  visual lead hints and seeded replay belong to this action alone, not your career.
- **33 aircraft, all available to the player in Quick Mission.**
  - Fighters from the Fokker E.III, D.H.2 and Nieuport 11 to the Fokker D.VII,
    SPAD XIII, S.E.5a, Camel and Bristol Fighter.
  - Reconnaissance two-seaters: B.E.2c, F.E.2b, Farman F.40, Albatros C.III,
    Rumpler C.IV, Halberstadt CL.II and R.E.8.
  - Bombers: D.H.4, D.H.9, Breguet 14 B2, Voisin III, AEG G.IV, Gotha G.V and O/400.
    Choose **Bombing raid** to carry their bomb load. Choose a crew seat before flight,
    or switch seats with C/V and return to the pilot with F.
  - Each type is tuned to its historical top speed and climb rate.
- **Flight and combat.**
  - Rotary-engine torque, so the Camel snaps into right turns.
  - Stalls and spins.
  - Wings that fail under too much load: don't dive an Albatros too steeply.
  - Gun jams, which you clear by hammering the breech.
  - Lewis gun drums that you change by hand.
  - Archie (anti-aircraft fire), balloons that burn, mid-air collisions.
  - Every one of these can be turned off under **Options → Realism**.
- **The Western Front at 1:1 scale.**
  - Flanders, Artois and the Somme, with real towns, rivers and airfields.
  - Front lines move with the date across 25 historical snapshots.
  - Trenches and shell craters, towns and farms, woods, the sea.
  - A sky that changes with the time of day, and clouds.
- **Views:**
  - cockpit with head look
  - padlock, which locks your view onto an enemy, as in the original
  - chase
  - fly-by
  - target view
- **Flying aids.** Time compression, wingman orders, a map overlay, and "end flight" when
  it's safe.
- **Controls.** Mouse-aim (point, and the aircraft follows), direct stick, gamepad, a
  Logitech Extreme 3D joystick, and rebindable keys.

## Controls (defaults)

| Action | Keys |
|---|---|
| Stick (pitch / roll) | ↑ ↓ ← → or W S A D · mouse-aim |
| Rudder | Z / X (or Q / E) |
| Throttle | = / − · 9 full · 0 cut · mouse wheel |
| Blip switch (rotary engines) | B |
| Fire | Space · left mouse button |
| Clear a jammed gun | U (press repeatedly) |
| Views | F1 cockpit · F2 chase · F3 fly-by · F4 / P padlock · F5 target |
| Targets | T cycle · Y padlock nearest |
| Look | right mouse (hold) · Numpad 4 / 6 / 2 / 8 |
| Wingmen | O orders card · 1 attack · 2 engage · 3 form up · 4 cover me · 5 go home |
| Time | K compress · L normal |
| Map, HUD, end flight, pause | M · H · N · Esc |

The full list of flight keys, with the gamepad and joystick mappings, is in the in-game **Flying
Manual**. Flight actions can be rebound under **Options → Keys**.

**Joystick.** The Logitech Extreme 3D flies the aircraft in Chrome and other Chromium
browsers: stick, twist rudder, throttle lever, hat to look, trigger to fire. **Options →
Joystick** sets what each button does. Press any button on it once so the browser reports it. Menus and Airfield Defense don't use it.

**Airfield Defense** supports mouse, keyboard and a standard-mapped Xbox controller
(not touch). Mouse / arrows aim; left mouse / the shared fire binding fires; right
mouse focuses. **1 / 2 / 3** change guns, **R** reloads, wheel adjusts the flak fuze
and **F** ranges the tracked threat. **Esc** pauses and releases capture.

On Xbox: **left stick** aims, **RT** fires, **LT** focuses/fine-aims, **LB / RB**
cycle guns, **X** reloads, **right-stick click (R3)** ranges and **D-pad up / down** adjusts fuze.
**Menu** pauses/returns; **D-pad / left stick** navigates menus and resupply,
**A** selects and **B** closes pause without abandoning. Choose **Use controller**
to resume without mouse capture. Release controls after station/pause/controller
handoffs; disconnecting the active controller pauses combat. Gamepad enablement,
deadzone and pitch inversion use ordinary Options.
Briefing choices, the guide, pause, resupply and report/replay are pad-navigable;
typing a custom seed or adjusting Options sliders still needs keyboard/mouse.

The briefing's **Gunner’s Guide** explains lead, fuze range, asset benefits and
resupply. Graphics, audio and shared mouse/fire/pause bindings use Options;
battery ammunition and heat remain active even with unlimited flight ammunition.

## How it's built

TypeScript, [Three.js](https://threejs.org) and Vite, with no UI framework. Everything is
generated by code; no assets come from anywhere else:

- **Aircraft models.** A parametric generator runs in headless Blender and builds every
  type from the historical data in `src/data/aircraft.ts`. The results are
  `public/models/*.glb`.
- **Liveries.** Squadron colours and insignia are painted onto the models when the game
  runs.
- **Key art.** Rendered with Cycles to `public/art/*.jpg`.
- **Terrain, sky, clouds and effects.** Procedural, in Three.js.
- **Sound and music.** Synthesised live with the Web Audio API.

A fresh clone has everything the game needs, the finished models and art included. Each step needs only this installed:

| To | You need |
|---|---|
| Run or build the game | pnpm 12. It fetches the exact pnpm and Node that `package.json` pins. |
| Run `pnpm test` | Google Chrome as well |
| Run `pnpm e2e` | Google Chrome, and a real GPU unless you set `E2E_SWIFTSHADER=1` |
| Retake the menu pictures | Google Chrome and ffmpeg |
| Rebuild the models or the art | The Blender version in `tools/blender/VERSION` ([how to install it](docs/models.md#blender-version)) |

To rebuild the models or the art:

```sh
pnpm exec node --experimental-strip-types tools/export-aircraft-json.ts
blender --background --factory-startup --python-exit-code 1 --python tools/blender/build_models.py
zsh tools/blender/render_art.sh
```

| Command | What it does |
|---|---|
| `pnpm test` | Vitest logic/regression tests and Node tooling regressions |
| `pnpm test:fast` | The same without the simulated flights and tooling, in a few seconds |
| `pnpm typecheck` | TypeScript check |
| `pnpm lint` | Oxlint: likely mistakes, and which modules may import which |
| `pnpm format` | Oxfmt: lays the code out the same way everywhere. `pnpm format:check` only reports |
| `pnpm e2e` | Playwright browser tests (uses installed Chrome and the GPU; set `E2E_SWIFTSHADER=1` on machines without a GPU) |
| `pnpm e2e:soak` | Long-session leak test: 20 consecutive flights in one page (`E2E_SOAK_FLIGHTS` to change) |
| `pnpm perf:flight` | Stutter check: flies a fixed 60 s dogfight and fails on main-thread pauses, dropped frames, shaders compiled in flight or too much memory allocated. Needs a GPU and a quiet machine |
| `pnpm perf:counts` | Draw calls, triangles and late shader compiles in a fixed scene, against `tools/playtest/perf-limits.json`. A few seconds with a GPU. Without one it draws in software: about 3.6 minutes on High on a fast Mac, longer in a cloud session |
| `pnpm perf:layers` | What each part of the scene (ground, trees, clouds, aircraft, shadows, glow...) costs to draw from the same fixed cameras. Needs a GPU and a quiet machine; two or three minutes for all six views |
| `pnpm prodcheck <port>` | Checks a served production build (`pnpm build && pnpm preview --port <port>`): assets, workers, a flight, no errors. Pass a full URL to check a deployed site, e.g. the live build |
| `node dev/walk-menus.mjs <url>` | screenshots every menu screen with real campaign data (dev server) |
| `node dev/walk-menus.mjs --publish <url>` | Retakes the menu pictures in `docs/screenshots` after a change to a menu (dev server) |

Developer test pages served by `pnpm dev`:

- `/dev/world.html`: fly freely over the front.
- `/dev/hangar.html`: aircraft and liveries.
- `/dev/audio.html`: sound test bench.
- `/dev/ui.html`: screens with mock data.

More reading:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the module map.
- `docs/*.md`: one file per subsystem.
- [DECISIONS.md](DECISIONS.md): the log of design decisions.

## Screenshots

| | |
|---|---|
| ![Enlistment](docs/screenshots/menu-enlistment.png) | ![Squadron HQ](docs/screenshots/menu-hq-orders.png) |
| ![Briefing](docs/screenshots/menu-briefing.png) | ![Combat report](docs/screenshots/menu-debrief-report.png) |
| ![Newspaper](docs/screenshots/menu-debrief-newspaper.png) | ![Medal](docs/screenshots/menu-debrief-medal.png) |
| ![In flight](docs/screenshots/world-arras-front-1917.png) | ![Quick Mission](docs/screenshots/menu-quick-mission.png) |

### In the air

Captured in real missions (HUD hidden) at the Ultra preset.

| | |
|---|---|
| ![A Camel closes on a Fokker Dr.I, March 1918](docs/screenshots/game-dogfight.png) | ![A kite balloon goes up in a hydrogen fireball; the observer takes to his parachute](docs/screenshots/game-balloon-flamed.png) |
| ![A Nieuport 17 low over the Somme trenches, September 1916](docs/screenshots/game-trench-strafe.png) | ![Dawn patrol of Fokker triplanes, March 1918](docs/screenshots/game-dawn-patrol.png) |
| ![An Albatros D.V above the cumulus](docs/screenshots/game-above-clouds.png) | ![An Albatros falls in flames](docs/screenshots/game-burning.png) |
| ![An S.E.5a on the field at Vert Galand at dusk](docs/screenshots/game-aerodrome-dusk.png) | |

## License

[MIT](LICENSE) for this project's own code, rendered art, models, synthesized sound and
documentation, all made for this project (D-122). The license grants no rights in the
*Red Baron* name or in Dynamix or Sierra's games; the title only refers to the original
game (D-008).
