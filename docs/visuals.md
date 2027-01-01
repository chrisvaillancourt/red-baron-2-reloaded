# Visuals plan

Goal (owner, 2027-01-01): make the game look amazing. This plan says what holds the picture back today,
what to build and in what order. Nothing here is built yet, apart from a throwaway prototype of step 1.
How the renderer works now: [world.md](world.md).

## What holds the picture back

Seen in fresh captures of `e27e986` on High (world harness and real flights):

1. **Clouds are sprites.** Each cloud is up to 35 soft discs (D-030). From beside or above they look like cotton wool,
   and a flight sim's picture is mostly sky.
2. **The air is a flat fog.** One color that depends only on distance makes a white band at the horizon, and sunlight
   never shows in it.
3. **Light stops 220 m from the camera.** The sun's shadow map covers ±220 m, so beyond that no tree, house or
   hangar casts a shadow and everything seems to float. Colors are also squeezed to screen range before the glow is
   added, so the sun and fire can't be much brighter than white paper (D-123).
4. **The ground is flat color.** Fields are single-color patches with hard edges, lone trees are lollipops on
   bare fields, and towns are star-shaped rows of boxes.
5. **Fights are small on screen.** Explosions and smoke are a few soft sprites, and they don't light anything.

## What the prototype showed

![Today on the left, the prototype on the right](screenshots/visuals-plan-clouds.jpg)

The prototype (branch `prototype/volumetric-clouds`, local, never to be merged) replaces the sprites with clouds the
graphics card marches through, lit by the sun from inside, and replaces the fog with haze that thins with height and
shows shafts of sunlight between clouds. It takes cloud positions and sizes from `src/world/clouds.ts`, the field the
AI hides in.

Median time between frames in milliseconds, in two runs, at 2268×1290 on the M3 Max with the frame rate uncapped.
Old and new alternated in one page. Another session's tests were running during the second run.

| View | Today | Prototype, half resolution | Prototype, quarter resolution |
|---|---|---|---|
| Above broken cloud | 4.2, 4.6 | 5.4, 5.9 | 5.3, 5.5 |
| Among clouds | 5.2, 4.6 | 6.3, 6.0 | 5.1, 4.8 |
| Under overcast | 6.4, 6.0 | 6.6, 6.9 | 6.1, 6.1 |

So at half resolution it adds 0.2 to 1.4 ms. 60 fps allows 16.7 ms a frame and 120 fps allows 8.3 ms; the slowest 5% of
frames reached 8.2 ms.

**Not shown yet:** these are still cameras in scenes without a fight. Not checked: smearing when the view turns fast,
a full dogfight, Safari, any phone, and whether the visible edge matches where the AI counts a pilot as hidden. Known
faults: specks of cloud color on thin wires, a dull full overcast, and near clouds that lack fine detail.

## WebGPU

Step 1 stays on WebGL. Step 2 starts with a trial port to three's WebGPU renderer, and the port goes ahead if the trial
holds up.

- **For moving:** in r188, three's ready-made contact shading, reflections, light shafts and temporal smoothing exist
  only for the WebGPU renderer, and so do compute shaders. Steps 2 to 4 want several of these.
- **Cost:** the WebGPU renderer rejects our GLSL materials. About 1,100 lines in 12 files need porting, 461 of them the
  terrain. The cloud shaders from step 1 would be added to that.
- **Why with step 2:** that renderer draws to an off-screen buffer and tone-maps at the end. Our haze, clouds and particles mix their
  fog color after tone mapping (D-123), so a port forces the same color retune that step 2 needs. Doing them together means
  one retune.
- **Risk:** browsers without WebGPU get three's WebGL 2 fallback, and a slowdown with many separate objects is still an
  open three issue ([#30560](https://github.com/mrdoob/three.js/issues/30560)). The trial must measure our own dogfight on both paths.

## Steps

Each step ships by itself, on High and Ultra first. Low keeps today's picture. Each needs before and after captures
from the same camera, `pnpm perf:counts`, and alternating `pnpm perf:flight` runs.

1. **Sky and air.** Build the prototype properly: volumetric clouds, height haze, light shafts, high thin cloud.
   Done when a fast turn shows no smearing, flying into a cloud hides you where the AI thinks it does, and a dogfight
   on High holds 60 fps at a real window size.
2. **Light.** Try the WebGPU port first (above). Render in high dynamic range with one tone-mapping step at the end, so the sun, fire and tracers can be
   truly bright. Shadows out to several kilometers, soft contact shading, and cloud shadows on aircraft (H-33). This
   replaces D-123's approach and changes every color, so it needs a full retune.
3. **Ground.** Hedgerows and tree lines on field edges, real tree shapes, field and soil textures, villages built
   around streets, and snow and wet ground. Textures come from our own Blender pipeline, so nothing needs a license.
   This changes D-029's "no texture assets". Also fixes the stepped crater walls (H-32).
4. **Fire and smoke.** Thick smoke trails lit by the sun, fire that lights the aircraft and the ground, bigger and
   longer-lasting explosions, debris, and splashes.
5. **Aircraft up close.** Higher-detail models for the near view, sunlight through fabric wings, oil and bullet tears,
   and a finer cockpit.
6. **Showing it off.** A photo mode and a replay camera, and the live 3D world behind the menus.

Steps 1 to 3 change most of the screen in every flight, so they come first. Light comes before ground because it
changes how every ground color reads.
