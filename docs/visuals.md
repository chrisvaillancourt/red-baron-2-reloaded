# Visuals plan

Goal (owner, 2027-01-01): make the game look amazing. The owner also decided that day to move to WebGPU first, so that no
shader is written twice. This plan says what holds the picture back, what to build and in what order. None of the steps
is complete. How the renderer works now: [world.md](world.md).

## What holds the picture back

Seen in captures of `e27e986` on High:

1. **Clouds are sprites.** Cumulus clouds are clusters of up to 35 soft billboards (D-030), and look like cotton wool.
   Heavy overcast adds a flat, noise-shaded deck.
2. **The air is a flat fog.** It blends toward one sky-derived color with distance. It doesn't thin with altitude or show
   shafts of sunlight, and it leaves a white band at the horizon.
3. **Little casts a shadow.** The sun's shadow map covers a 440 m square around the camera. Aircraft and hangars cast
   shadows in it. Trees and town buildings cast none at any distance, so they seem to float.
4. **Bright things aren't bright.** Colors are squeezed to screen range before the glow is added (D-123), so the sun,
   fire and tracers lose their intensity.
5. **The ground looks flat.** Despite procedural crop rows and furrows, fields read as blocks of color from the air,
   scattered trees look like lollipops, and towns are conspicuous stars of houses.
6. **Fire and smoke look small** at fighting distances and light nothing around them.

## Evidence

### Clouds and haze

![Today on the left, the prototype on the right](screenshots/visuals-plan-clouds.jpg)

A throwaway WebGL prototype (local branch `prototype/volumetric-clouds`, never to be merged) marches rays through the clouds and
lights them from inside. Its haze thins with height and shows shafts of sunlight. It shares cloud locations with the AI, not the
AI's exact density or visibility calculation.

Median time between frames in milliseconds, in two runs, at 2268×1290 on the M3 Max with the frame rate uncapped. Old and
new alternated in one page.

| View, camera still | Today | Prototype, half resolution | Prototype, quarter resolution |
|---|---|---|---|
| Above broken cloud | 4.2, 4.6 | 5.4, 5.9 | 5.3, 5.5 |
| Among clouds | 5.2, 4.6 | 6.3, 6.0 | 5.1, 4.8 |
| Under overcast | 6.4, 6.0 | 6.6, 6.9 | 6.1, 6.1 |

Half resolution added 0.2 to 1.4 ms. 60 fps allows 16.7 ms a frame. Not checked: smearing in a fast turn, a moving
dogfight, Safari, any phone. Known faults: specks of cloud color on thin wires, a dull heavy overcast, and near clouds without
fine detail.

### WebGPU

One frozen twelve-aircraft dogfight (same mission seed, 622–623 draw calls, 1.2 million triangles) at 2268×1290 on the same Mac,
with plain materials, our sprite batches hidden and the frame rate uncapped. Two runs each.

| Renderer | Median ms between frames | Median ms inside `render()` |
|---|---|---|
| Today's WebGL renderer | 2.0, 2.3 | 1.7, 1.9 |
| WebGPU, scene as it is | 3.5, 3.4 | 3.2, 3.2 |
| WebGPU, trees uploaded only when they change | 1.8, 1.8 | 1.6, 1.6 |
| WebGL 2 fallback, scene as it is | 3.1, 3.1 | 2.8, 2.8 |
| WebGL 2 fallback, trees uploaded only when they change | 2.7, 3.3 | 2.4, 2.9 |

- **Speed looks fine on this Mac.** On High, the trees have 16.4 MB of position data marked as changing often, and r188's new renderer
  uploads it again and again even when nothing has changed. With that mark removed, WebGPU was at least as fast as today's renderer. The fallback stayed slower, and one of its runs was noisy.
  Our real shaders, other browsers and phones are not measured.
- **What it buys:** r188 supplies its modern contact shading, screen-space reflection, light-shaft and temporal smoothing effects
  only through this renderer. Native WebGPU also runs compute shaders; the fallback does so only with restrictions, so nothing
  essential may depend on them.
- **What has to change:** it rejects our GLSL, about 1,100 lines in 12 files, 461 of them the terrain. It tone-maps at the end of
  the frame, while our haze, clouds and particles mix their fog color after tone mapping (D-123).
- **Converting shaders inside today's renderer first won't work for the whole game.** Three's adapter for that can't share instanced shapes, which
  our towns do. So the port happens on the new renderer, on a branch.

## Steps

Each step ships by itself, with before and after pictures from the same cameras. After step 1, each new look arrives on High
and Ultra first. Low keeps today's look, so the sprite clouds and the simple ground are ported once and stay as its version.

### 1. Move to WebGPU, same picture

Nothing here should look different. It is the riskiest step.

1. **Make the checks able to fail.** The leak test's graphics probe and the stutter check's shader probe watch only WebGL, and the
   new renderer counts draw calls in a different field. Fix these before relying on them, on `main`.
2. **Trial, before any large rewrite.** Build a small scene on the new renderer with what could sink the port: real trees and towns, a
   piece of terrain, shadows, a see-through batch, high dynamic range with tone mapping at the end, and depth from the cockpit to
   the horizon. Run it on WebGPU, on the fallback, and on the owner's iPhone.
   **Stop here if** either path can't draw it correctly or has no time left for the rest of a frame. Then the game stays on WebGL and the
   clouds are built there, still only once.
3. **Port on a branch,** one kind of material at a time, comparing each with today's game on both paths. Three's own glow replaces
   ours. Color grade, vignette and grain stay. Changes that also suit today's renderer go to `main` as they are ready.
4. **Change what surrounds the renderer.** It starts and shuts down asynchronously, in flights and in Airfield Defense, including when a
   launch is canceled or the graphics card is lost. Distant aircraft need a new dot: the new renderer draws points only one
   pixel wide, which would make them harder to spot. The pixel sampler, shader warm-up, memory release and development
   pages also change.
5. **Merge when all of these hold:**
   - The moving seeded dogfight on High, in a visible window at real size, keeps 95% of frames within 16.8 ms, on WebGPU and on
     the fallback, and stays within the existing stutter limits.
   - Fixed cameras match today's game in every season, in several weathers, in the effects and in Airfield Defense.
   - The 20-flight leak test passes on both paths, and the browser tests pass in pull-request CI, which draws in software.
   - Desktop Safari works, and the owner completes the [iPhone checklist](PLAYTEST.md#hardware-checklist-iphone-and-xbox-controller)
     on the candidate build, not the live site, at 30 fps or better (Q-12).

### 2. Sky and air

Volumetric clouds, haze that thins with height, shafts of sunlight and high thin cloud. The prototype's method carries over, not its
code. Done when fast turns, camera cuts and weather changes show no smearing, wires and distant dots stay clean against cloud, the
clouds hide an aircraft where `CloudField.transmittance` says they do, and the dogfight still meets step 1's limit.

### 3. Shadows and shading

Trees, houses and aircraft cast shadows out to several kilometers, with soft contact shading. Cloud shadows fall on aircraft
(H-33) and dim only sunlight, so that firelight in step 5 still works. Which trees and houses are drawn, and how far, is decided
together with step 4.

### 4. Ground

Hedgerows and tree lines, real tree shapes, field and soil textures, villages built around streets, and snow and wet ground.
Textures come from our own Blender pipeline, which ends D-029's "no texture assets". Also fixes the stepped crater walls (H-32).

### 5. Fire and smoke

Thick smoke lit by the sun, fire that lights aircraft and ground, and larger, longer explosions.

### 6. Aircraft up close

Finer models and cockpits, sunlight through fabric wings, oil and torn fabric.

### 7. Showing it off

A photo mode, a replay camera, and the live world behind the menus. A replay needs the flight to be recorded: today's replay
tools rerun the mission and don't reproduce the player's flight.

## Reviews

On 2027-01-01 GPT-6.3 Astra checked the facts here and, in a separate session, whether the plan would work. Its design review
replaced "convert everything inside today's renderer, then swap" with the early trial, and identified the repeated tree uploads,
whose effect on speed was then tested above.
