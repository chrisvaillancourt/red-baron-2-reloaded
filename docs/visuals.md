# Visuals plan

Goal (owner, 2027-01-01): make the game look amazing. The owner also decided that day to move to WebGPU before writing new
effects, so that no shader is written twice. This plan says what holds the picture back, what to build and in what order. Done so far:
step 1, the villages and hedgerows of step 6, most of step 8 (finer models and cockpits, but no sunlight through the wings, oil or torn fabric), and the
replay and photo mode of step 9. How the renderer works now: [world.md](world.md).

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
   scattered trees look like lollipops, and towns are conspicuous stars of houses. (Trees have leafy crowns on High
   since D-151.)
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

### Where a frame's time goes

Measured on 2027-01-01 to see what the new effects can afford. **The game isn't slow on this Mac:** drawing takes 4 to 6 ms a frame on
High, and 60 fps allows 16.7. The findings matter for phones and weaker machines, none of them measured yet, and for
making room for new effects.

Method: each view held still, on High at 2268×1290 in headless Chrome, and drawn 24 times without pause, with one part left out at a time.
Median milliseconds per drawing, of six batches. The savings don't add up to the whole.

| View | Everything | Without ground | Without trees | Without clouds | Without glow and grade |
|---|---|---|---|---|---|
| Twelve-aircraft fight at 1,500 m | 4.4 | 1.7 | 4.3 | 3.8 | 4.2 |
| The same place, seen from 60 m | 4.4 | 1.5 | 4.3 | 4.0 | 4.2 |
| Aerodrome beside woods, from 60 m | 5.3 | 4.1 | 2.9 | 5.1 | 4.8 |
| Under cloud, 700 m | 4.7 | 2.8 | 3.9 | 4.0 | 4.1 |
| Overcast, 500 m | 6.1 | 3.4 | 5.7 | 4.2 | 5.4 |

On the main thread, a moving fight at 60 fps takes 2.4 ms a frame. Drawing is 1.9 of it, and the simulation and AI together 0.14. With
the thread slowed six times, to imitate a weak processor, it takes 15 ms, 12 of them drawing.

Rough stand-ins for cheaper arrangements gave the following. Each preset ran at its own size: 1512×860 on Low, 1890×1075 on Medium, and
2268×1290 on High and Ultra.

| Today | Stand-in | Before → after, ms |
|---|---|---|
| The ground shader works out a largely fixed landscape (fields, woods, craters, trenches) from noise, for every pixel in every frame, on every preset | Five texture reads, same lighting | Fight: Low 2.2 → 1.6, Medium 3.1 → 1.6, High 4.4 → 2.3, Ultra 5.0 → 2.8. Arras from 800 m: 5.1 → 2.2 |
| The trees in range are drawn in every frame, even those behind the camera. On High and Ultra, broadleaf trees have 384 triangles each in cells within about 1.3 km. At the aerodrome, trees are 7.7 of the 8.1 million triangles | A batch for each kind of tree in each 500 m cell, so that three skips the cells out of view | Aerodrome 5.1 → 3.5 |
| Both of these | Both | Aerodrome 5.1 → 2.3; Arras 5.3 → 2.2; overcast 6.0 → 4.0 |
| Aircraft have one level of detail. Twelve make 403 of the fight's 626 draw calls, shadow map included, and eight of them are over 600 m away, where a wingspan covers under 14 pixels | Aircraft beyond 600 m merged into three meshes each, without damage effects or spotting dots | Mean main-thread drawing 1.8 → 1.3; slowed six times 12.9 → 9.1 |
| About 1,900 objects have their transform worked out again in every frame, and about 900 of them are scenery | The 645 in rivers, roads and towns left alone | The same, 1.8 → 1.7; slowed 12.9 → 12.0 |

**The common thread, which is a judgment and not a measurement: the game repeats work whose answer hasn't changed, and draws detail the
screen can't show.** Each layer decides alone what to draw, so no single place prevents this. Some pauses fixed earlier had the same
cause: [layers that scanned the world again in every frame](world.md#renderer-srcrender).

- **The new renderer gains a little too.** With the tree, aircraft and transform changes and plain materials, WebGPU went from 1.8–1.9 ms to 1.4–1.6, and
  the WebGL 2 fallback from 2.6–2.8 to 2.0–2.5. Today's renderer took 2.0. The tree uploads were already fixed in the "before" figures.
- **Shadows need the tree change first.** With today's batches, letting trees cast shadows took the aerodrome from 5.2 to 7.8 ms. With the
  smaller batches it was 3.9 ms, or 5.2 with the shadow map stretched to 2 km across.
- **Anti-aliasing** costs 1.3 ms in the fight.
- **Too cheap in this fight to be worth work:** the simulation and AI (a thread or language of their own would save almost nothing), the
  HUD, memory clean-up, and redrawing today's shadow map. Loading takes 1.4 s from the production build on this Mac.

The stand-ins show cost, not finished pictures: the ground one doesn't look like the landscape, and repainting wasn't timed. The scripts and logs are on
the local branch `prototype/perf-study`, never to be merged.

## Steps

Each step ships by itself, with before and after pictures from the same cameras. After the move to WebGPU, each new look arrives on High
and Ultra first. Low keeps today's look, so the sprite clouds and today's ground are ported once and stay as its version.

### 1. Lighten the scene

On today's renderer and on `main`. Only how the scene is arranged changes, not its shaders, so the work should carry over to the new renderer. Nothing should
look different.

1. **Done: `pnpm perf:layers`** turns the measurement above into a tool, so that each later step shows what it costs. `perf:counts` has a
   sixth camera, low beside woods, because the other five miss the heavy case ([how to use them](ARCHITECTURE.md#performance-checks)).
2. **Done: scenery batches:** one shared way to draw anything placed in large numbers. A layer hands over each cell of trees once, and it is uploaded
   once. Each view, whether the camera or a shadow map, then draws only the cells it can see, and distant cells use simpler shapes.
   Trees first, because they are the costly ones. Towns already work nearly this way and join when their shadows need it. The same batches
   will serve step 6's hedgerows.
3. **Done: a distant version of each aircraft:** one merged mesh, used when the aircraft is small on screen. Nearer aircraft stay as they are: their fixed
   parts are already merged. Charring, lost wings and the spotting dot still show.
4. **Done: still scenery stays still:** the fixed parts of rivers, roads, towns, terrain and aerodromes no longer have their transforms worked out in every frame.

Done when `perf:layers` shows the gains, and the fixed-camera pictures match. Decisions: D-142.

Measured with `perf:layers` on the M3 Max, ms for one drawing (`woods` before the change was noisy, 5.2 to 5.6 in three runs):

| View | High, all | High, main thread | Low, all | Low, main thread |
|---|---|---|---|---|
| `woods` | 5.5 → 3.3 | 1.95 → 0.98 | 2.3 → 1.2 | 1.00 → 0.37 |
| `fight` | 4.4 → 4.3 | 1.78 → 1.18 | 2.2 → 1.8 | 0.91 → 0.59 |
| `chase` | 4.4 → 4.3 | 1.44 → 0.89 | 2.1 → 1.7 | 0.79 → 0.48 |

On High most of what is left is the ground, which is step 3.

### 2. Move to WebGPU, same picture

Nothing here should look different. It is the riskiest step.

1. **Done: make the checks able to fail.** The leak test and the stutter check watched only WebGL. Both now see WebGPU too, and fail if they
   saw no graphics at all.
2. **Trial, before any large rewrite.** Build a small scene on the new renderer with what could sink the port: real trees and towns, a
   piece of terrain, shadows, a see-through batch, high dynamic range with tone mapping at the end, and depth from the cockpit to
   the horizon. Run it on WebGPU, on the fallback, and on the owner's iPhone. Draw the terrain both ways, calculated for every pixel and read
   from textures, so that a cost step 3 removes can't sink the move.
   **Result (2027-01-01): go,** on this Mac. The iPhone and Safari are still to be tried. Reading the ground from textures took the Arras view from 3.3 to 1.05 ms
   on WebGPU and from about 5.4 to 2.0 on the fallback.
   **Stop here if** either path can't draw it correctly or has no time left for the rest of a frame. Then the game stays on WebGL and the
   clouds are built there, still only once.
3. **Port on a branch,** one kind of material at a time, comparing each with today's game on both paths. The ground pattern becomes one
   function, apart from the lighting: it takes a place and how much ground a pixel covers there, and returns color, relief and wetness. Step 3 can then
   call it for a texture instead of the screen. Three's own glow replaces
   ours. Color grade, vignette and grain stay. Choose the anti-aliasing by measuring it.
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

### 3. Paint the ground once

The largest saving in most views measured. The ground pattern is painted into a few square textures around the camera, each covering more
ground in less detail than the one inside it. Only the strips that come into range are painted as the aircraft moves. Each frame then reads the result and
lights it. Lighting, cloud shadows and ripples on water stay live, and the small tiling texture still supplies the finest grain.

It comes before the clouds because it probably frees more time than they cost: the stand-in saved about 2 to 3 ms in four of
the five High views tried, and the half-resolution cloud prototype added 0.2 to 1.4. If the iPhone trial shows that the ground is too slow there, it moves into step 2.
To settle: the cost of repainting in fast low flight, sharpness from 60 m and at shallow angles, seams between the squares, and memory on a phone. Done when the
ground is as sharp as today's in the fixed-camera pictures, fast low flight shows no blur catching up, and `perf:layers` confirms the saving.

### 4. Sky and air

Volumetric clouds, haze that thins with height, shafts of sunlight and high thin cloud. The prototype's method carries over, not its
code. Done when fast turns, camera cuts and weather changes show no smearing, wires and distant dots stay clean against cloud, the
clouds hide an aircraft where `CloudField.transmittance` says they do, and the dogfight still meets step 2's limit.

**In review: volumetric clouds** (D-154, D-155, branch `feat/new-clouds`). On High and Ultra on a computer the cumulus and the
overcast are ray-marched from the AI's own heaps of domes, with bulges, rims against a low sun, distant clouds fading into the sky,
a stratocumulus deck under overcast, shafts and high thin cloud; Low, Medium and phones keep billboards that cover the same domes, and
the sky and haze of a425434 in their shaders (D-155), so they change only in the clouds' shapes. The
sky holds still as the view turns (pitch -1 to +1 degree, yaw 1 degree, below, inside and above overcast and broken cloud). Left:
H-85 (phones and Medium), H-86 (streaks, slivers, dusk colour), H-87 (WebGL 2 and laptop timing).

### 5. Shadows and shading

**Done: sun shadows on High out to some 3.9 km from the far map's center across the sun's rays** (4.9 km on Ultra): the far map is 8 km
square (10 km on Ultra) and fades out before its edge. A near map is drawn every frame and the far one, of still scenery, again only
when needed. Woods, hedgerows, houses, garden hedges and fruit trees cast, near trees and hedges through simpler shapes, and bare winter
crowns cast a thin, dappled shadow (D-150, [how it works](world.md)).

Still to do: soft contact shading.

Trees, houses and aircraft cast shadows out to several kilometers, with soft contact shading. Cloud shadows fall on aircraft
(H-33) and dim only sunlight, so that firelight in step 7 still works. Which trees and houses are drawn, and how far, is decided
together with step 6, in the scenery batches.

### 6. Ground

**Done: villages, towns and hedgerows** (D-147). Houses stand along streets and around blocks, with gardens behind them, and real hedges grow along the
field edges that the ground already showed.

**Done: tree shapes** (D-151). On High and Ultra every kind of tree has its own leafy crown of cut-out leaf cards over dark
cores, lit as one rounded body: small leaves with sky between them, limbs showing through, no card seen edge-on, a dark crown with a thin, warm rim against a low sun,
Lombardy poplars as single tall flames, and no two trees of a batch with the same outline. A wood is as bright as the old round
crowns. Low, Medium and phones keep solid crowns; `?trees=leafy` draws the leafy ones on a phone, to measure them there.

**Done: crops, snow and wet ground** (D-153). On Medium and up every crop kind has its own procedural texture in the
painted ground, varying around the field's color without shifting it; the day's snow, thaw, frost and wetness come
from the date and the weather, and the painted relief near the camera is lit from its world slope (H-32). Procedural,
not texture assets: D-029 stands.

Still to do: woods with a ragged edge of shrubs (H-60); snow on trees, and a muddy rim round the water in shell holes (H-75).

### 7. Fire and smoke

**Done: smoke lit by the sun, fire lights, and flames drawn from a temperature ramp** (D-149). Flames are yellow-white at the root, orange
in the body and dark red at the tips, and black smoke takes over inside the flame's tail. Burning debris trails small ragged flames and a
short dark trail; a burning balloon's fire rolls up the envelope. Fire lights warm aircraft, smoke and ground near a fire.

Still to do: a wreck's fire is small from 600 m, the fire light still puts a bright patch on the lower wing at midday, and a burning
balloon's smoke is lit tan, not black (H-54).

Thick smoke lit by the sun, fire that lights aircraft and ground, and larger, longer explosions.

### 8. Aircraft up close

**Done: finer cockpits, guns, engines, rigging and wing ribs** (D-148).

Still to do: sunlight through fabric wings, oil and torn fabric. Step 1's distant version keeps the finer
models from being drawn far away.

### 9. Showing it off

**Done: a photo mode, and watching a flight again** with replay cameras (D-143). To do: the live world behind the menus.

### Only if the iPhone needs it

Lowering the resolution automatically when frames run late. Q-17 dropped it because High keeps up on the Mac, and a phone hasn't been measured.

## Notes for building steps 1 and 2

Checked in the code at `e27e986` and in three r188 on 2027-01-01.

**Measuring (step 1).**
- Draw a still view many times, then wait with one `readPixels`, and alternate the variants. Two easier ways mislead: with the frame rate uncapped,
  frames overlap, so time on the main thread includes waiting for the graphics card; and the GPU timer query counts overlapping passes, so its parts add up to more than the whole.
- Drawing at a pixel ratio of 0.05 leaves the cost of objects and triangles without that of pixels.
- A script that counts or merges an aircraft's meshes must check their layers. The fixed parts' originals stay in the scene, undrawn
  (`bakeFixedParts` in `src/render/aircraft/parts.ts`), and counting them gives 145,216 triangles for twelve aircraft instead of 89,040.
- A flight started by a script, not from the menus, keeps playing the menu music, which distorts a measurement of sound.

**Trees (step 1).** `worldRenderer.ts` uses the tree layer's `group`, `litMaterials`, `setDate`, `setSeason`, `update`, `pendingCount`, `takePerf` and `dispose`.
`perf-check.mjs` reads `pendingCount` too. `streaming.test.ts` and `workerStreaming.test.ts` cover loading and eviction.

**Aircraft (step 1).** Flights update the visuals before they move the camera, so a distance taken there is one frame old. Airfield Defense and
the hangar page also call `update(ac, dt)`. Charring uses a material for each damage zone, bullet holes hang on the part they hit, and a lost wing or tail is found by
name and moved to the scene.

**The port (step 2).**
- The new renderer ignores `onBeforeCompile`, and it reports no error. Seven files use it: terrain, trees, facades, rivers, aerodromes, aircraft and cloud shadows.
- `PMREMGenerator.fromScene` throws until `await renderer.init()` is done, and today the `WorldRendererImpl` constructor calls it through `setEnvironment`.
- The fallback turns reversed depth off when the browser lacks `EXT_clip_control`, and doesn't switch to logarithmic depth instead. Read the mode after
  `init()` and choose then.
- The fallback is chosen only while starting. A graphics card lost later stops drawing, so a flight needs its own recovery.
- Airfield Defense draws its guns with a second camera after clearing depth, and applies the post effects last.
- Bare winter trees need alpha-to-coverage, and so a multisampled target.
- Instanced meshes of different sizes can share a shader on the new renderer, so small tree batches are fine there.

**Found while porting (three r188).**
- `pass()` draws the scene once per node frame, and only three's own animation loop advances it. Several drawings in one frame need `advanceNodeFrame`, or only the last quad is drawn again.
- A `Fn` without `setLayout` is copied into the shader at every call. `uniform(new Color())` has the type `color`, not `vec3`.
- Inside a branch, WGSL allows neither derivatives nor a texture read that chooses its own level: use `.level(0)`, and take derivatives before the branch.
- three multiplies `colorNode` by the instance color afterwards. A pattern that must come after it overrides `setupDiffuseColor`.
- Billboards need `positionNode`, not `vertexNode`, or haze and logarithmic depth use the unmoved shape. On logarithmic depth, polygon offset does nothing (`logDepthOffset`).
- Buffers marked dynamic are uploaded in every frame, changed or not.
- With tone mapping at the end, anti-aliased edges and see-through effects are averaged in linear light, which thins dark things against a bright sky. A pass's `contextNode` with `getOutput` can store
  every material's output on another curve. `compileAsync` must then go through the pass, because the context is part of every shader.

## Reviews

On 2027-01-01 GPT-6.3 Astra checked the facts here and, in a separate session, whether the plan would work. Its design review
replaced "convert everything inside today's renderer, then swap" with the early trial, and identified the repeated tree uploads,
whose effect on speed was then tested above.

The performance findings and the steps they added (1 and 3) came later the same day. Astra checked those too, and found that the aircraft test had counted
parts twice, because the game already merges an aircraft's fixed parts. That test was redone, the ground was also measured on Medium and Ultra,
and the wording was corrected.
