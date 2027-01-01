# Visuals plan

Goal (owner, 2027-01-01): make the game look amazing. The owner also decided that day to move to WebGPU first, so that no
shader is written twice. This plan says what holds the picture back, what to build and in what order. None of the steps
is complete. How the renderer works now: [world.md](world.md).

## What holds the picture back

Seen in captures of `e27e986` on High:

1. **Clouds are sprites.** Cumulus clouds are clusters of up to 35 soft billboards (D-030), and look like cotton wool.
   Heavy overcast is a flat noise-shaded sheet.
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

The geometry of a frozen twelve-aircraft dogfight at 500 m, about 540 to 590 draw calls, with plain materials and our sprite batches
hidden, same Mac, size and uncapped rate. Each run was a new mission, so the scenes differ a little.

| Renderer | Median ms between frames | Of which processor |
|---|---|---|
| Today's WebGL renderer | 2.2, 2.2, 2.0, 2.0 | 1.7 to 1.8 |
| WebGPU | 3.7, 4.0, 3.2, 3.2 | 2.9 to 3.7 |
| WebGPU renderer's WebGL 2 fallback | 4.0, 3.1 | 2.8 to 3.6 |

- **It costs 1 to 2 ms more per frame here,** nearly all of it processor time spent on draw calls. Bundling the scenery's draw calls gave
  no clear gain (3.0, 3.1). Fewer, larger draw calls are the likely cure, and three has the same problem open
  ([#30560](https://github.com/mrdoob/three.js/issues/30560)).
- **What it buys:** in r188, three's ready-made contact shading, reflections, light shafts and temporal smoothing exist only for
  this renderer, and so do compute shaders.
- **What has to change:** it rejects our GLSL. That is about 1,100 lines in 12 files, 461 of them the terrain. It also tone-maps
  at the end of the frame, while our haze, clouds and particles mix their fog color after tone mapping (D-123).
- **It can be done in pieces.** Shaders written in TSL, three's own shader language, also run in today's WebGL renderer
  through an adapter that ships with three's examples. A test ground shader drew correctly beside our normal materials. Its speed there is
  unclear (2.2 and 4.0 ms).
- **Download:** a minimal build grows from 136 to 237 KB compressed.

## Steps

Each step ships by itself, with before and after pictures from the same cameras, `pnpm perf:counts` and alternating
`pnpm perf:flight` runs. After step 1, each new look arrives on High and Ultra first, and Low stays as it is.

1. **Move to WebGPU, same picture.**
   - **Convert the shaders to TSL one at a time,** still on today's renderer, and compare each with today's picture. Start with a
     small one to prove the adapter, then the terrain, the largest. The glow is not converted: three's own replaces it.
   - **Then swap the renderer.** The image becomes high dynamic range, with tone mapping at the end, and the haze and colors are
     retuned to match today's picture. The WebGL-only code changes with it: the `WorldRenderer` contract, lost-context
     handling, shader warm-up, releasing memory after a flight, the pixel sampler, and the development pages.
   - **Go or stop before the swap is merged:** a dogfight on High holds 60 fps at a real window size on this Mac, on WebGPU and on the
     fallback; the 20-flight leak test and the browser tests pass, including in CI, which has no graphics card; and the
     owner's iPhone runs it. If it fails, the game stays on the WebGL renderer and keeps the converted shaders, so that work isn't lost.
2. **Sky and air.** Volumetric clouds, haze that thins with height, shafts of sunlight, and high thin cloud. Done when a fast turn shows
   no smearing, flying into a cloud hides you where the AI thinks it does, and a dogfight still holds 60 fps.
3. **Shadows and shading.** Trees, houses and aircraft cast shadows out to several kilometers, with soft contact shading, and cloud
   shadows fall on aircraft (H-33).
4. **Ground.** Hedgerows and tree lines, real tree shapes, field and soil textures, villages built around streets, and
   snow and wet ground. Textures come from our own Blender pipeline, which ends D-029's "no texture assets". Also
   fixes the stepped crater walls (H-32).
5. **Fire and smoke.** Thick smoke lit by the sun, fire that lights aircraft and ground, and larger, longer explosions.
6. **Aircraft up close.** Finer models and cockpits, sunlight through fabric wings, oil and torn fabric.
7. **Showing it off.** A photo mode, a replay camera, and the live world behind the menus.

Step 1 changes nothing a player sees, and it is the riskiest. Steps 2 to 4 affect the largest parts of the picture.
