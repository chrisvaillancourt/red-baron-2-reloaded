# World & renderer

## Pure world module (`src/world`, Node-safe)

| Export | Notes |
|---|---|
| `terrainHeightAt(x, z)` | Metres ASL (sea floor < 0). Authored 0.125° relief grid + named features (Vimy/Artois escarpment, Passchendaele–Messines ridge, Flemish hills) + carved river valleys + coast + smooth fBm (shortest wavelength ~500 m) + flattened aerodromes. About 1 µs per call over the whole sector (see "Query cost" below). |
| `terrainNormalAt(x, z)` | Central-difference normal. |
| `frontOn(date)` | The front on one date, as a `FrontDay` with `line`, `signedDistance`, `side`, `craterIntensity` and `battleFreshness`. Loops over many points keep it, because looking a date up costs as much as some of the queries. The functions below are one-off calls to it. |
| `frontLineAt(date)` / `signedDistanceToFront(x, z, date)` / `sideOfFrontAt(x, z, date)` | Historical lines 1915-07 → 1918-11-11 as six-section keyframes interpolated per section (quiet sectors don't drift). Negative distance = allied (west). Cached per date; about 1 µs per query (see "Query cost" below). |
| `craterIntensityAt(x, z, date)` | 0..1. Every line held up to the date (incl. ground swept by offensives, sampled every 10 days) is rasterised into a 250 m grid on first use per date (~0.1 s), then bilinear lookups. A section of the line that held still counts once, for all its days. |
| `craterGridsForDate` / `installCraterGrids` / `hasCraterGrids` | Hand a date's grids between threads. The renderer builds them in `terrain/craterWorker.ts` at load (`CraterGridLoader`, awaited by `whenReady`), so main-thread queries (effects' `landUseAt` on bullet impacts) never build synchronously. |
| `landUseAt(x, z, date)` | `'field' \| 'pasture' \| 'forest' \| 'town' \| 'water' \| 'trench-zone' \| 'shell-cratered' \| 'beach' \| 'sea'`. |
| `forestDensityAt`, `townDensityAt`, `aerodromeClearance`, `TOWNS_WORLD` | Land-use helpers (towns bucketed). |
| `riverQuery`, `riverPolylines`, `coastDistance`, `roadNetwork` | Water/coast/roads for placement and rendering. |

**The ground is continuous away from the shoreline,** and `world.test.ts` walks the sector
to prove it (any wall over 4 m). Anything added to `terrainHeightAt` must reach zero by the
distance where its query gives up, and must not depend on which of two lines is the nearest:
both leave a wall. Count whatever can raise the ground in `maxTerrainHeight` too: the
simulation skips lookups above it. The Artois scarp fades out behind its edge and towards
its ends; each river cuts its own valley into the same ground and the lowest wins
(`nearestPerLine`); a tributary's water comes down with the main river's valley side, so the
two meet at one level.

`SegmentIndex` serves nearest-segment and signed-distance queries for front lines, rivers,
coast and ridges. It halves each line again and again into a tree of bounding boxes, and skips
every box farther away than the best segment so far. The last query's segment is the first
bound, because the next query is usually close by; it changes the cost, never the answer.
A corner is equally near to both its segments, so a fixed rule decides ties (`winsTie`), and
`segmentIndex.test.ts` checks the index against a search of every segment. Passing a
`NearestHit` output object avoids result allocation. The distance cap is exclusive.

### Query cost

Measured 2026-12-30 on a 2.3 GHz Xeon cloud VM, Node 26.12.1, with
`tools/dev/scenarios/world-bench.mjs`: 200k seeded points over the whole sector
(x −65…78 km, z −90…78 km, the `world-equivalence.mjs` bounds), date 1917-06-01,
median of 3 passes per query. "Before" is `f394e60`, whose `SegmentIndex` searched rings
of grid cells; "after" searches trees of boxes. A shared M3 Max measured the same "before"
to within a tenth.

| Query | before µs/call | after µs/call |
|---|---|---|
| `terrainHeightAt` | ~3.4 | ~0.9 |
| `coastDistance` | ~2.6 | ~0.2 |
| `signedDistanceToFront` | ~3.8 | ~1.1 |
| `sideOfFrontAt` | ~3.9 | ~1.1 |

These points are in random order. The scenery builders ask about neighbours, where the last
answer is a good first guess (same machine; around Ypres, Lens, Amiens, the coast and Lille):

| Builder | before ms | after ms |
|---|---|---|
| `buildChunk`, 33×33 | ~9.6 | ~1.3 |
| `buildTreeCell` | ~1.4 | ~0.4 |
| `buildTownTile`, average | ~49 | ~9 |

Rerun with `node tools/dev/differential-probe.mjs --baseline . --candidate .
--scenario tools/dev/scenarios/world-bench.mjs --timeout-ms 240000`; each side
reports its own timings, so the probe exits 1 by design. The perf guards in
`src/world/world.test.ts` sample the same sector; re-baseline their budgets (~2x the
Vitest idle cost) when a query's cost changes on purpose. By default the guards allow
5x the budget (~10x idle), so that a loaded machine passes and a query that rebuilds
something on every call fails; `PERF_STRICT=1` enforces the budget itself. A slower search
can stay under that, so `segmentIndex.test.ts` times the index against a check of every
segment in the same run.

## Renderer (`src/render`)

Where the picture is going next: [visuals plan](visuals.md).

```ts
const world = await createWorldRenderer(canvas, { quality: settings.graphics, date: mission.date }); // rejects if it can't start
const camera = new PerspectiveCamera(fov, aspect, world.near, world.far); // reversed-Z (log-depth fallback)
world.setEnvironment(mission.date, mission.timeOfDay, mission.weather);
bus.onAny((e) => world.handleEvent(e));
// per frame (after sim):
world.update(dt, camera, worldQuery, combat.bullets);
world.render(camera);
```

* **Renderer** (step 2 of the [visuals plan](visuals.md), in progress): three's `WebGPURenderer`, on native WebGPU or its WebGL 2 fallback (`gpuRenderer.ts`). It starts asynchronously, so `createWorldRenderer` resolves once it can draw; a flight or battery canceled meanwhile disposes what it gets. `?renderer=webgpu` or `?renderer=webgl` in the URL forces a backend in any build (`E2E_RENDERER` does it for the browser tests); `world.stats()` and flight reports give `backend` and `depth` (reversed on WebGPU and on the fallback with `EXT_clip_control`, logarithmic without; there the shader writes the depth and polygon offset does nothing, so decals (bullet holes, rivers) pull their depth a little nearer the eye with `logDepthOffset` in `nodes/shared.ts`.) Flat things on the ground (town lanes, garden plots, roads, craters, mown grass) share a stack of heights, `ON_GROUND` in `groundLayers.ts`, and one rule, `lieOnGround`, that raises them all 0.2 mm more for each metre of distance. So the higher one shows from every angle and in every depth mode, and the rise hides under a quarter of a pixel of a hedge standing on a garden plot. Polygon offset, which grows with the slope, hid such hedges. Each `render()` starts a new node frame (`advanceNodeFrame`): three starts one only in its own animation loop, and a pass draws its scene once per node frame, so without it a second draw in a frame would show the old picture. Every material is a node material, in its own module; what the camera-facing effects share (the GLSL noise, a camera-facing billboard) is in `nodes/shared.ts`. The spotting dot is a quad sized to `DOT_PX` CSS pixels each frame, since WebGPU draws points one pixel wide; each pixel filters its gradient over a footprint 1.2 device pixels in radius, so it spreads over a few pixels as the WebGL point sprite's mipmaps did instead of sitting in one dark pixel (`spotDot.ts` has the measurements).
* **Losing the graphics card:** three restores neither backend's device. A lost device calls `world.onDeviceLost` once and nothing is drawn after. A flight then holds still, builds a new renderer and world on a new canvas beneath its first one (which keeps the input listeners, focus and pointer lock for the whole flight) with the same aircraft, streams the terrain and prewarms, and goes on, as often as it happens (up to 4 new renderers a flight; `world.lost` also shows a loss that came before the handler was set). It ends, with its result, only if that fails (docs/game.md, "Errors"). Airfield Defense ends the battery, as before, whether it was playing or loading.
* **Shaders before take-off:** `await world.prewarm(camera)` reveals everything, draws a warm-up frame through `render()` (below), waits for its pipelines, and again until a frame finds nothing left to build and the ground painted, and waits for the graphics card to finish (`waitForGpu`). Drawing through `render()` makes the pipelines match the flight's: the post pass target and sample count, the lights, the shadow map, the glow's passes and the pass to the canvas.

#### Warm-up

three builds a pipeline the first time something is drawn with it, with the blocking call (`createRenderPipeline`, or a WebGL program linked and checked at once). On a first load after a release, when no driver cache knows the shaders, the graphics process compiles those one after another and the next frame waits for them all. On High, 52 of a flight's 61 pipelines were made that way, 48 of them by the loading screen's own frames, and the live build took 12.3 s to load a flight where the WebGL game took 7.0 (D-156). `compileAsync` asks the parallel way, but only for one scene in one render target: not the shadow map, the glow or the pass to the canvas, which three draws from inside the drawing.

So on WebGPU, from `whenReady()` until it ends, and in `prewarm()`'s drawings but the last, every drawing is a warm-up drawing (`pipelineWarmup.ts`): a real drawing in which three asks for every new pipeline the parallel way (`createRenderPipelineAsync`) and leaves out of that drawing whatever needs one still compiling. The environment map's first drawing and the painted ground's first paint are warm-up drawings too, drawn again once their pipelines are built. What is drawn once and kept (the far shadow map, the clouds' shadows on the ground, the clouds' history) is asked for again in each of `prewarm()`'s drawings, or it would keep what a drawing left out. What is left blocking is three's own mipmap pipelines (three small ones). A pipeline released while it compiles (its object disposed as the scenery streams in) is not waited for.

`prewarm()` waits for every pipeline until it is built, has failed or is no longer used, however long that takes, as `compileAsync` did: a compile that never ends kept the live game on its loading screen too. It ends at once when the world is disposed or its device lost, and nothing is drawn after that. Nothing polls: each pipeline's promise gets one reaction, and three's own release call (`_releasePipeline`) ends the wait for a released one. A pipeline that fails counts as built, as with the blocking call: three logs it with its name and never draws that object. A failure of the environment map's later drawing is thrown by `prewarm()`, once. `prewarm()` first selects the terrain the camera sees, so chunks that arrived while the tab was hidden are warmed up and painted; a warm-up paint that found nothing to paint keeps the painting plan and the next paint asks again.

Phones load the old way too (`inParallel` in `worldRenderer.ts`): built in parallel, two of five first loads on the owner's iPhone never finished, and the others took 34 to 38 s instead of 37 to 38 (D-156).

The fallback draws as before: `pipelineWarmup.ts` works there too (KHR_parallel_shader_compile, and its tests run on it), but three r188 checks such a program once an animation frame until it is done, and for good when it was deleted meanwhile, which throws once the context is lost. Its first load takes 9.4 s, the next flight in the same page 7.7 and a later visit 2.1 (D-156). `perf:counts` fails when more are made the blocking way while loading, or any in flight, and `tools/playtest/first-load.mjs` measures first loads ([ARCHITECTURE.md](ARCHITECTURE.md#performance-checks)).
* **Writing a material: what three does with it in every drawing** (three r188; measured in the held `perf:layers` views). Three keeps no main-thread cost for an object that hasn't changed, except in these cases:
  * **A node property refreshes the object fully in every drawing.** An object whose material has any node property (`colorNode`, `positionNode`, `opacityNode`...) has its nodes updated and every uniform buffer compared and uploaded in every `render()`, moved or not (`NodeMaterialObserver.needsRefresh`, `hasNode`). A plain material gets that only when the object moves or its material changes. For a node material on something that never moves, call `settle(material)` (`nodes/settled.ts`). Then every uniform of its own that changes after it is built must be in `renderGroup` (`uniform(x).setGroup(renderGroup)`), and none may use `onObjectUpdate`. A texture it reads may change: the object still gets a full refresh then. The terrain, trees, rivers and the aerodrome grass are settled. Don't settle what moves in every frame, such as aircraft, effects and clouds: three refreshes those fully anyway.
  * **Uniforms shared by every object go in `renderGroup`.** In the default objectGroup a uniform is uploaded only with an object's full refresh. A still object with a plain or settled material would then keep the value it was first drawn with. Haze, cloud shadows, the sun's colour and the camera axes are in `renderGroup`, where three keeps its own camera, light and fog uniforms.
  * **`DynamicDrawUsage` uploads a buffer in every `render()`, changed or not** (`Attributes.update`), and a frame makes several: the shadow map, the scene pass and the glow. Leave buffers static and set `needsUpdate` (with `addUpdateRange` for part of one) when you rewrite them. Thirteen such buffers in the tracers, particles and clouds cost 0.4 to 0.7 ms of main thread a drawing on WebGPU in the `low` and `woods` views.
* Haze (`haze.ts`): the scene is linear until tone mapping at the end, so haze mixes on display values, as the WebGL game did: `displayToLinear(mix(T(c), T(fog), k))`, with T the renderer's tone map and sRGB encoding (`linearToDisplayNode` in `nodes/shared.ts`). The part of a colour brighter than `HAZE_KNEE` (2.5 linear, about 0.96 on screen) is left out of the tone map and fades linearly with the haze, so a glint still glows through it; below the knee the mix matches the old one to a fifth of a display level (`haze.test.ts`). The fog color is `displayToLinear` of the old display fog color. Three's materials get it from `scene.fogNode`; custom node materials call `applyHazeAlong(rgb, distance, dir)` (or `applyHaze(rgb, distance)` for the flat amount). On every preset the haze thins with height ([Clouds, haze and high cloud](#clouds-haze-and-high-cloud)).
* Add aircraft visuals etc. to `world.scene`. The sun's near shadow map follows the camera (±220 m), so only nearby moving casters matter; set `castShadow` on aircraft.
* Sun shadows (`sunShadows.ts`, `farShadowPlan.ts`; visuals plan step 5). Two maps, joined in the sun's shadow node, so they dim only the sun's own light (cloud shadows still dim it too; ambient and any firelight are untouched):
  * **Low sun** (`goldenLight`): below 14 degrees the sun gets up to 3.5 times stronger and the sky light up to 23% dimmer, or flat ground is lit by the sky alone and long shadows vanish. Only where the preset has shadows.
  * **Near:** `sun.shadow`, 440 m square in light space, drawn in every frame with every caster: anything with `castShadow` (aircraft, balloons, targets, hangars) and the registered still layers. It follows the camera in whole texels, so edges don't crawl. An aircraft's own shadow is always in it, at any height up to the highest ceiling (7,000 m) under any sun the game has: the map is square across the sun's rays and centred on the camera, so the ground where the ray through the camera lands reads it, and its depth reaches the ground down that ray (`nearShadowFar` in `farShadowPlan.ts`: past sea level, with the sun no lower than 1.7 degrees; the game's lowest is 3.25; `keptShadowFar` grows the applied far plane as soon as the needed one passes it and shrinks it only when 20 % too deep, so a climb can't outrun it). From 300 m it shows as a small dark cross; by 1,000 m it is about a pixel (scenes `shadow-own-*`). Other aircraft cast only while within about 180 m of the camera across the rays.
  * **Far** (High: 4096² over 8 km, about 2 m a texel; Ultra: 10 km; none on Low and Medium): the still layers only, registered with `sunShadows.addStill(group, 'all' | 'flagged')`: woods and hedgerows (every mesh casts), and the towns and aerodromes (only meshes with `castShadow`: houses, barns, churches, ruins and the stand-ins of garden hedges and fruit trees; not lanes and garden plots, which lie flat). It is drawn once and kept (`shadow.autoUpdate = false`), and drawn again when the camera is 30 % of its reach from its centre, or when a still layer's `StillGroup.version` changed (a tree cell or town tile came or went) and has since been still for 30 frames, or keeps changing and the last drawing is 150 frames old. Frames, not seconds: the picture tools hold the clock still while a scene loads. `whenReady()` and `prewarm` draw it too. Its centre snaps to whole texels, so each drawing lands on the same grid. Its box is square on the ground: at a low sun its light-space height shrinks with sin(elevation), or most texels would lie far beyond the trees along the sun's bearing. What is hidden is not drawn into it: the tree cells beyond the draw radius, and far cells in their simple shape.
  * **Simpler casters for near trees and hedges:** a near tree or hedge cell casts a stand-in in both maps, not its detailed shapes (`BatchKind.shadow` in `sceneryBatches.ts`, the tree shapes in `treeShapes.ts` `treeShadowGeometry`, the hedge's in `hedgeShapes.ts`): on High a leafy broadleaf casts 96 triangles for its 350, a poplar 36 for 320 (a twenty-sided ball for each mass of leaves, about the size of the mass and inside the clumps around it, on a four-sided trunk), on Medium a poplar 36 for 104, a hedge stretch 14 for 96 (the far mound, drawn in). Hedgerow pollards and oaks and the towns' fruit trees and garden hedges do the same; a town tile adds the stand-in as a second mesh beside its garden mesh (`towns.ts`). The stand-in fits inside the drawn tree, so no sunlit surface lies in its own shadow, and keeps the trunk; a leafy tree's stand-in trunk rises to the middle of its lowest mass of leaves, since it casts no limbs, so a low sun's shadow of the crown stays joined to the trunk's; the far shape has no trunk. A kind with no far shape (the hedge pollard) keeps casting its stand-in from its far blocks. It is a second `InstancedMesh` drawn from the cell's own instance buffers, on `SHADOW_ONLY_LAYER`, which only the two shadow cameras add to their layers (three then uses their mask, not the main camera's); the near mesh is marked `userData.castsThroughProxy`, which both maps' object filters leave out. Only where the preset has shadows.
  * **Bare winter crowns** cast BARE_SHADOW (30 %) of their texels, in an interleaved-gradient dither over 25 cm cells across the sun's rays (`bareShadowMask`, the tree material's `maskShadowNode`), so they cast a thin, dappled shadow. The map's filter softens the dither. The cells belong to the ground, not to the map, which moves with the camera, so the pattern holds still. Set only in winter (`treeMaterial().setSeason`, so woods, hedgerow trees and fruit trees all get it), since a discard in every tree's shadow shader would cost the rest of the year.
  * **Joining:** a surface reads the near map, then blends to the far one across the outer fifth of the near map (in light space, the near map's own axes), so no edge shows; the far map fades to sunlit over its own outer fifth. `prewarm` draws the far map in its first frame, to build its pipelines, and again after hiding what it revealed.
  * **Phones** (`isPhone()`, the option `sceneryInFarOnly`): the near map draws what it did before there was a far one: aircraft, balloons, targets and the aerodromes' hangars, huts and tents (`addStill(group, mode, true)`). Woods, hedgerows and towns are left out of it, stand-ins included, and a surface inside it takes the darker of the two maps' shadows, blending to the far map alone across the same band. So they cast from the far map only, near the camera too, at its 2 m a texel; on a preset without a far map (Medium) they cast nothing. The choice is made when the shadow node is built, not in the shader, since a phone pays for all the code in a shader (D-145); a computer's shader is unchanged. Over woods the near map drawn in every frame cost an iPhone 2.8 to 4.2 ms of the graphics card's time a frame, and 1.3 ms without still scenery in it (D-150).
  * The maps' placement uniforms (centre, axes, size) are in `renderGroup`, as three's own shadow uniforms are, so settled materials see them change (`sunShadows.dom.test.ts`). Under overcast both maps' `shadow.intensity` fades, to 0.15 under full cover.
  * Measuring: `world.sunShadows.farShadow.autoUpdate = true` draws the far map in every frame; `pnpm perf:layers` has that as the variant "far shadow drawn each frame", whose negative saving is what one drawing costs.
* Loading screen: keep calling `update()` with the start camera and `await world.whenReady()` (resolves when no terrain chunks, near tree cells, town tiles within `townDetailDistance` or bushy hedgerow cells within 450 m are pending; farther town tiles and hedges stream in during the first seconds of flight, nearest first). A worker that fails, such as one whose script won't load, never holds it up: its share goes to the other workers or is built on the main thread, a little each frame.
* Balloons: `scene.add(world.createBalloonVisual(b))`; `update()` syncs position, tether length and burning state for every visual it created (keyed by balloon id).
* Ground targets: `o = world.createGroundTargetVisual(type, side)`; set `o.position` and `o.rotation.y = -heading` (models face −Z). On death call `setGroundTargetDestroyed(o)` from `src/render/objects/groundTargets`.
* Models built from many small fixed parts (ground targets, the buildings of an aerodrome) go through `bakeStatic` (`objects/bakeStatic.ts`): one mesh per material and shadow setting, made once and its geometry shared by every copy. Keep a part that moves by itself (a windsock) out of it.
* Flak colour follows the ground under the burst: black over central ground (German archie), white-grey over allied.
* `world.sunDirection`, `world.stats()` (fps, draw calls, triangles, terrain chunks, per-subsystem CPU ms), `world.effects` (direct calls: `explosion`, `flak`, `sparks`...).
* Quality presets: `src/render/quality.ts` (terrain LOD, mask resolution, shadows, tree radius/density, cloud puff budget, building distance, far plane, particle cap, fire lights, post effects).
* Post effects (`post/postFx.ts`): three's `RenderPipeline`. A scene pass in half float, with 4× multisampling when the preset has anti-aliasing. It stores `5.2c / (1 + 5.2c)` on each channel instead of the linear light c (`post/sceneEncoding.ts`), because the graphics card averages what is stored, in anti-aliased edges and see-through effects, and averages of linear light let a bright sky swallow thin dark things such as distant aircraft. Materials write plain linear light (the pass's context encodes every node material's output), and whatever reads the pass's texture must call `sceneDecode`; tone mapping (ACES, exposure 1) and sRGB; on High and Ultra a glow, screen-blended: three's bloom blur of a bright pass on display values (D-123's, brightest channel above 0.86 with a soft knee), so a white sky adds at most what it did on WebGL and the glow stays on the sun, fire and flashes (a bright pass on the linear picture took the whole bright sky and veiled dark things in front of it); then the color grade (`post/grade.ts`, from sun height, overcast and visibility), vignette and film grain on display values. Low has none; Medium has no bloom. An overlay (`world.overlay`: Airfield Defense's guns) is a second pass with its own camera and depth, laid over the first by its alpha before the glow. `__rb2render.post.enabled = false` in the dev console, or `nopost=1` on `dev/world.html`, draws straight to the canvas without effects.
* Cloud shadows (`cloudShadows.ts`, D-124): with the billboard clouds, the domes of each cumulus (`world/clouds.ts`) are splatted as soft blobs, offset along the sun by their height, into a 256² texture (44 km square) in the clouds' drifting frame; with the volumetric clouds the same square is drawn at 512² on the graphics card from the volumetric clouds' own density (`volumetric/cloudShadowPass.ts`), so a shadow has the shape of the cloud over it. Shaders subtract the wind drift each frame, so shadows glide without rebuilds; the texture is rebuilt when the camera travels 3 km or the weather changes. `shadeSunlight(sun, uniforms)` (`cloudShadowNodes.ts`) dims the sun's own light by `cloudShadow(world x, z)`, so every lit material, aircraft included, darkens only its direct sunlight. Off on clear days, under full overcast and with the sun below ~5°.
* Ground grain (`terrain/detailTexture.ts`): a 256² tileable texture generated at startup (R fine grain, G clumps, each centred on 0.5) is sampled at 2.6 m and 21 m in the terrain shader as a brightness modulation and a small bump. Mipmaps average it to 0.5 with distance, so it fades out on its own and stays crisp at grazing angles with anisotropic filtering. Crop fields also get ridge-and-furrow relief and along-row growth streaks; pasture gets tussocks. Both are masked out of churned ground, woods and towns.
* House detail (`facades.ts`): the instanced walls get windows, a door, shutters on some houses, sills and rising damp, laid out in metres from the instance scale (more bays on longer walls, a window row per 2.9 m storey where the whole window fits under the eaves; about one building in eight stays a plain barn). Roofs get tile courses and patchy weathering. Every feature is box-filtered by its pixel footprint, so it fades to its average tone from altitude. Ruins use a separate plain material. `FacadeMaterial` and `RoofTileMaterial` are node materials that paint after the instance color (`setupDiffuseColor`), read scale and seed from the instance matrix (`referenceAttribute`), and never branch, so `fwidth` is legal in WGSL.
* Aerodrome landing grounds (`aerodromes.ts` `wearGrass`): the mown decal is slightly desaturated with patchy growth, a worn landing lane by the T, a scuffed apron before the hangars, and a ragged ~25 m alpha-feathered edge into the fields (transparent, no depth write).
* Winter trees (`treeShapes.ts` `treeMaterial`): bare crowns are alpha 0.38 drawn with alpha-to-coverage, so they are see-through without sorting and never blended. Without multisampling (Low) the alpha is 1, chosen when the shader is built. On High and Ultra the leaf cards keep their cutout in winter, at that alpha, so a bare crown is a thin, ragged haze of twigs.
* Leafy trees (`treeShapes.ts` `leafyTreeGeometry`, D-151; High and Ultra, `leafyTrees` in `quality.ts`): see "Tree shapes" below.
* Aircraft ground bounce (`aircraft/aircraftVisual.ts` `addGroundBounce`): sunlight off the fields, by `clamp(0.5 - 0.5 n.y)`, is added to the indirect light as a `lightMapNode`, which three keeps when it converts a plain material.
* River ribbons lift with distance (3 mm per meter, at most 10 m, `positionNode`) so coarse terrain can't bite into them.

* First use happens behind the loading screen: `prewarm(camera)` draws the scene once with everything visible, because three compiles a shader the first time something is drawn with it, 70–110 ms in the middle of a fight. Call it last, whether or not `whenReady()` came in time, with everything a flight draws already in `scene`, and give an effect that appears later (a decal, a pooled mesh) a hidden stand-in from the start.
* Scenery layers look at the world again only when the camera has moved (5 m for terrain, 20–40 m for ribbons, trees and towns) or a build has landed. Scanning every frame made 40 MB of garbage a second, and collecting it cost a 10 ms pause every 15–20 s. For the same reason the terrain keeps its quadtree between rescans, and a rescan that finds every chunk loaded allocates next to nothing.
* Two traps that make three re-derive a material's shader for every draw: a transparent `DoubleSide` material without `forceSinglePass`, and one material shared by instanced meshes with and without instance colours.
* Scenery that doesn't move sits in a `StillGroup` (`stillGroup.ts`): rivers, roads, towns, terrain chunks, aerodromes and tree batches. three otherwise works out every object's world matrix again in every frame. A still group does it once, when an object is added, and freezes its position, rotation and scale, so that moving it throws. A part that moves by itself (the windsock) is marked with `movesByItself`, and its layer calls `moved(part)` after moving it.
* Anything placed in large numbers goes through `SceneryBatches` (`sceneryBatches.ts`): the layer hands over a cell of packed instance matrices and colours once, and each kind in each cell becomes an `InstancedMesh` drawn from the cell's own arrays, uploaded once and culled by three in every view, shadow maps included. The cell's distance chooses a near or a far shape. Far cells are drawn together, in squares of 2 km for trees, one mesh for each far shape, made again from copies of their arrays when one of their cells comes, goes or changes shape: a mesh for every far cell and kind cost the main thread more than it saved in the fight at 1,500 m, where every tree is far. Trees and hedgerows use it; towns can join.

### Components
Sky (`sky.ts`, Preetham with a CPU port for matching haze), terrain (`terrain/`: quadtree LOD built in a worker pool, land-use shader, feature mask for water/roads), sea, river & road ribbons (near camera), towns/farms/ruins (`towns.ts`, instanced per 8 km tile, released two tiles beyond building distance), trees (`trees.ts`, streamed 500 m cells, one batch per cell and kind: detailed trees within 1.3 km, counting height above 50 m as distance, and one simple crown beyond; stumps keep their shape; roadside poplars stop 1.2 radii from a place and where its ground is painted, where its houses and gardens stand), aerodromes, clouds (ray-marched on High and Ultra on a computer, billboard cumulus and two overcast sheets on Low, Medium and phones, the sheet on the camera's side drawn last, in-cloud whiteout; [Clouds, haze and high cloud](#clouds-haze-and-high-cloud)), effects (`effects/`: particles, fire lights, tracers, event handling, bombs).

### Clouds, haze and high cloud

Step 4 of the [visuals plan](visuals.md). On High and Ultra on a computer (`volumetricClouds` in `quality.ts`, `presetFor`) the
cumulus and the overcast are ray-marched; Low, Medium and phones keep the billboard puffs and decks (D-155), the puffs rounding the
same domes, so what hides a pilot is what the player sees on every preset (`clouds.test.ts`). `?clouds=volumetric` draws the
ray-marched clouds whatever the device and preset, to measure them on a phone; `?clouds=billboard` the billboards. Without them
no shader a renderer builds reads anything of them, and its sky and haze are a425434's: the veil, the haze's shafts, thinning and glow, its display mix and the high thin cloud are left out when that renderer builds a material (`volumetricShaders.ts`, `byClouds`), so Low, Medium and phones change only in the clouds' shapes. The puffs (`puffsOf`): as many as the old heap had, shared among the domes by their side view, each dome covered where the AI's sight through it is blocked (stacked up a tall turret, a ring on a wide one), the lowest row the darker base. Along sight lines between clear points that graze and cross heaps, in the Quick Mission's range of layers, the puffs and the AI agree on whether an aircraft is hidden 82 % of the time (64 % in the live game before D-154), and 10 % of the lines the AI finds opaque show the aircraft at more than half its contrast (24 %), mostly at the rims of small and flat clouds, where a round soft puff can't follow the dome; they draw 1.7 times fewer puffs than that game and about half its quad area (`clouds.test.ts`). No puff hides what is above its dome's crown or below the base beyond its soft rim (`PUFF_FIT.rim`, half its radius), so a puff on a low dome is smaller than the dome's width would make it: sized by the width alone, the puffs of a thin layer hid an aircraft flying above every cloud. Of level 4 km lines in clear air for the AI just above the layer or just below a base, the puffs hide 2.8 % (22 % before), and 0.6 % over the campaign's thin layers of 90–400 m (34 %), where they agree with the AI on 81 % of the grazing lines and show 10 % of the opaque ones (82 % and 0.4 % before, when they hid everything near the layer). `CloudLayer` (`clouds.ts`) keeps its interface for both, and
`worldRenderer.ts` calls `clouds.prepare(renderer, camera)` before the scene pass. The parts, each in its own file under
`src/render/volumetric/`:

* **The cloud the AI sees** (`world/clouds.ts`, shared by every preset). Each cumulus body is a heap of domes (`CloudBody.domes`)
  standing on one flat base (`floor`, 5 to 35 m below the weather's cloud base, so the whole sky condenses at one level). A dome is
  a turret: density `1.65 (1 - ρ²/r² - s⁴/h⁴)`, clamped to 0..1, with s the height above the base; below the base the column
  keeps its value at the base, faded out over 30 m (`BASE_RAMP_M`), so a base is flat and dark. A small body is one puff; a
  larger one has a wide, low core dome (0.8 of the old ellipse's radius, 0.55 of the old ellipsoid's height) under up to 23
  crowns spread over the ellipse like a sunflower (`DOMES`), each about as tall as it is wide where the layer is thick
  enough, the tallest near the middle (up to 1.18 times the old height, `crown`: in a layer of 200 m or more up to 60 m over its top, and never more than 100 m over it, `CROWN_OVER_TOP_M`, where the AI stops reading cloud), lower and more
  ragged toward the edge, with a few left out of the middle ring of a big heap. `densityAt` is the greatest of the bodies' densest domes, each with its own base faded in (faded after the greatest was taken, a climb of 20 cm where two bases overlapped once swapped a density of 0.84 for 0.003); a body's
  domes are read only inside its `reach` and below its `crown`. `nearestCloud` points at the core dome (a third of the way up
  it, radius at most the core's), because a pilot circling among the crowns was seen between them. Measured against the
  ellipsoids it replaced (a scratch survey of 6,000 vertical columns and 3 km slant and level sight lines per weather, cover
  0.35, 0.5 and 0.6 in an 800 m layer and 0.45 in a 350 m one): sky columns that hide an aircraft 0.121, 0.204, 0.263, 0.118
  against 0.117, 0.200, 0.261, 0.105; slant lines blocked 0.195, 0.303, 0.372, 0.232 against 0.192, 0.301, 0.374, 0.230;
  level lines 1–4 % more; the hiding places at hiding height as large (median within 4 %) with 10–20 % more volume above
  density 0.3; `densityAt` 1.24–1.32 times the cost, a line of sight about 1.25 times.
* **The shape** (`cloudShape.ts`). `CloudMap` writes the AI's domes (`CloudField.bodiesInCell`) into a 512² half-float map
  in the drifting frame, rebuilt when the camera has moved 3 km, over the frames that follow: about 1.5 ms a frame (the budget is
  checked after each piece of work, and a step took up to 1.6 ms; 13 steps, 19 ms in all on the M3 Max, into buffers made once;
  what a move makes is the AI's body lists of the cells the map newly covers, about 30 lists of 120–170 domes for 3 km), the old map in use until the new one is complete, on the same grid of texels, so
  nothing moves at the change; all at once only for the first map, a weather change or a jump of over 6 km (a cut, a seek). Its
  outermost ring of texels is empty, as the march reads it clamped to its edge. For each texel, the dome whose surface reaches highest there (outside every
  surface, the nearest; chosen by its whole column, a tall dome too thin at a texel to reach the surface left a slit between
  domes), as its `q = 1 - ρ²/r²` (written out to q = -3 so the linear filter sees the true quadratic), the flat base,
  the dome's height and the heap's tallest crown; a second map (`aux`) holds the distance to the nearest cloud, the one
  number a ray reads in empty air before it jumps, how far downwind in its body the texel is, and the dome's radius.
  `envelopeCpu` and `cloudDensity` then compute the AI's own dome density e from those, so what hides an aircraft is the
  AI's shape, and turn it into an approximate signed distance in metres (positive inside): e above `SURFACE.e0` over the
  length of its gradient, which has a closed form for `DOME_GAIN (q - s⁴/h⁴)` given the radius. The surface is then moved by
  metres, not by shares of the envelope (which on a 400 m dome was a swell of some tens of metres): three octaves of a
  rounded cellular volume (`BULGES`, bulges about 320, 117 and 42 m across, 28, 12 and 5 m per spread), centred so the mean
  push is zero, round outward with sharp creases between them, as cauliflower; a quarter of that at the base, growing over
  160 m up the side. The largest octave is in the coarse density too, so bulges shade each other in the light toward the
  sun and a cloud at any distance keeps its outline; the second is in the fine density (within 8 km on High), the third
  within 1.8–3 km. The flat base is a second distance, 15 m below the floor, lifted ±10 m over kilometres and frayed by the
  middle octave; side and base meet in a smooth minimum over 0.6 of the dome's height (at most 240 m), so the sides curve in
  toward the base instead of standing like a drum's. The density rises from 0 to 1 over 18 m across the surface: a crisp
  edge. Downwind the surface sinks 25 m and its edge is four times as soft (`WISP`). Heavy overcast adds the AI's
  stratus slab, its base and top rolling gently over kilometres (220 and 380 m per unit of the centred roll noise, about 29 and 51 m a spread of it, `SLAB_ROLL`; at 900 and 1,200 m they rolled ±450 m on slopes up to 55°, which from below read as folds of draped cloth, and the march's band clipped them into flat sheets), its dense cells hanging up to 110 m lower than the thin places and its base torn by a finer noise, and its water gathered into cells (`SLAB`): the AI's density d covers
  1.25·d of the sky with cells and leaves gaps between, so at cover 0.62 the slab is scattered cells among the cumulus and at
  0.9 a deck with rolls and thin places. The march's band holds the whole deck (`slabExtent`). `densityCpu` is the CPU twin.
* **The noise** (`cloudNoise.ts`): a 96³ Perlin–Worley volume (the overcast's cells and rolls, and a slow swell of the
  base) and a 32³ volume of three octaves of rounded cellular noise (1 - d², the bulges), bytes built in a worker
  (`cloudNoise.worker.ts`, about 0.7 s) while the loading screen waits (`whenReady`, `CloudLayer.pendingCount`). A worker
  that fails (its error kept from the fatal-error card) or hasn't answered in 4 s is stopped and the noise built on the main
  thread, behind the loading card: 4 s is shorter than every loading wait that waits for the clouds (a recovered flight's 6 s,
  a flight's or replay's 12 s; `flightSession.recovery.test.ts`). A world disposed first stops it and builds nothing.
  `NOISE_STATS` holds their mean and spread (tested), so a push can be centred and given in metres.
* **The march** (`cloudMarch.ts`): one ray per pixel of a target at 0.35 (High) or 0.4 (Ultra) of the canvas's
  resolution, 72 steps, then, on a ray with band left and still more than 0.05 of the light, 32 coarse samples over the
  rest, crowded toward where the steps ended (`TAIL_STEPS`; the first with cloud takes its light toward the sun for the
  rest, and the cloud it finds begins a quarter of the sample's length in front of it: half put cloud over aircraft in clear
  air, and halving back to where it begins did as well for 0.4 ms more in the overcast): a level
  ray through broken cloud spends its steps in the empty air inside the heaps' footprints, above and between the domes,
  and read as clear past the opaque cloud beyond, whole distant clouds missing whose shadows lay on the ground (of 2,700
  level rays in the band at cover 0.55 on High, 19 % did without a tail). Over 2,400 sight lines of 1 to 8 km at each cover
  (CPU twin of the march as it ships, targets at every kilometre, generated weather), the share of targets behind opaque
  cloud (by the render's own density in 5 m steps) shown at over half their contrast is 0, 0.19, 0.32, 0.37 and 0.30 % at
  covers 0.35, 0.55, 0.65, 0.75 and 0.9 (0.17, 0.41, 1.3, 1.1 and 1.0 % with 24 samples), and no target in
  clear air loses a tenth (0.01–0.02 % did). 48 samples missed at most 0.02 % but cost 0.4 ms more in the overcast; 32 cost
  0.06 ms. Crowding the samples more or less changed nothing that more samples didn't. Not counting empty steps, up to
  twice the budget, cost 2.8 ms more in the overcast; even samples, 0.5 ms and stepped over the cloud just beyond. Fine detail out to 8 or 12 km (D-155; half the resolution and 96 or 128 steps cost up to 7.5 and
  10.7 ms in the overcast, and Ultra took 96 until its overcast cost more than the billboards it replaces). In the dev build `?cloudScale=&cloudSteps=&cloudDetail=&deckLight=` change them, to measure variants. The ray ignores the scene's depth: it runs from the camera
  through the cloud band to the clouds' far edge. Each sample is lit by the sun through the cloud toward it (six growing
  steps of the coarse density, which has the largest bulges but not the finer ones, the first 16 m so a bulge's flank sees
  the bulge; beyond the fine detail and in the overcast deck four steps over the same 0.9 km; behind nearly opaque cloud, where less than a fifth of
  the light still reaches the eye, the last sample's), each read at a point jittered per pixel and frame (a fixed one drew vertical streaks at a high sun), with 1.7
  times the view's extinction, since the view's, the AI's one optical depth in 80 m, lit a flank nearly as well as its top;
  three octaves of multiple scattering, each with half the extinction of the last, a silver lining
  toward the sun, dark cores with bright edges except where the view faces the sun, and there, weighted by (c⁺)⁴ with c the
  cosine to the sun, the sunlight diffused through the heap, 0.22 / (1 + 0.11 τ) of it (`cloudLight.ts`, which has the
  constants, the light inputs and a CPU twin): a heap against a low sun has a silver rim and a body about half as bright as
  the sky beside it, where before it was nearly black), by the sky from above dimmed by the cloud over it (half the column's own dome and half the heap's tallest crown, so a crease between crowns is in blue-grey shade; the heap's top comes from
  the maps, so this needs no samples of its own), by sunlight diffused down through the cloud above (about
  1 / (1 + 0.11 τ) of it, brighter toward the sun's place; in a heap only where there is cloud above, as under a base: on a top
  or a side facing away from the sun it made the shade nearly as bright as the light; in the overcast the sample's own cell, half and half with the slab's mean, stands for the cloud above,
  so dense cells have dark bellies and thin places glow, and the deck's light is `DECK_LIGHT` (2.2) times the model's, which left it a
  dark, stormy grey beside the live game's pale deck; a heap under an overcast takes the deck's light by the deck's density,
  `heapLightShareCpu`, as the deck over it has already spread the light: lit as lone heaps, over half the map at cover 0.9, they kept the
  underside dark), and by grey bounce light from the ground. **Inside a cloud** the light comes from all sides: the samples within about
  120 to 400 m of a camera that stands in cloud (by the AI's density there, once a frame, `insideWeightCpu`) take at least the sun's and sky's light at
  the cloud's top (the sun's share 0.16, saturating above 17 degrees) diffused down through the cloud above, 1 / (1 + 0.11 τ) of
  it over a floor of 0.35 scattered back up (`insideLightCpu`), so the view in the deck is a pale white-out, brighter toward
  the top than at the base and in proportion to the day's light at dawn and dusk; from outside nothing changes. In a crease between
  bulges (where they push the surface in, fully at 30 m) the sky and bounce light drop to 45 %, so the creases are soft
  grey-blue between bright bulges. Sky and bounce light count 0.75 (`AMBIENT`), the sun 4.2 times the phase. In linear high dynamic
  range. The sun's light is the light above the clouds (the overcast's dimming of the ground's sun is the clouds' own doing);
  its colour and the sky's give the time of day. It writes premultiplied radiance and opacity, the opacity-weighted mean of the distance
  along the ray, where the ray first met cloud and where the cloud ends. It also works out the shafts (below). Empty air costs one read of the second map, and a jump to the nearest
  cloud; under or over the overcast deck also no farther than where the ray could first meet the deck's lowest belly or
  highest roll, whose slope the gentle relief bounds (`SLAB_SLOPE`). Behind nearly opaque cloud the steps grow 1.5 times.
* **The accumulation** (`cloudAccumulation.ts`). Each frame's march, jittered along the ray, is blended with the last frame's
  result (90 %) read where that cloud was on screen (reprojected by its mean distance and the wind's drift since) and clamped to
  this frame's 3×3 neighbourhood, so a cloud that moved or appeared leaves no ghost; a camera jump of 300 m or a turn of 37°
  in one frame, a weather change or a jump of the clouds' own time by a second or more (a replay seek, either way; a pause
  or photo mode holds it) starts afresh; clear weather also puts the veil and the shafts back to "no cloud". The result goes to a target whose texture never changes (it is copied back
  as next frame's history, not ping-ponged: the settled ground samples the shafts, and a swapped texture would refresh it in
  full every frame); its distances are kept multiplied by the opacity, so the linear filter across a cloud's soft edge keeps
  the cloud's distance instead of pushing the sheets far behind it. It is drawn in the scene pass as three full-screen sheets,
  each a third of what is shown of the cloud, from where the ray first met cloud back over the opacity's mean depth past it (0.25,
  0.8 and 1.7 times it, `SHEET_AT`; nearest at least 24 m away), and none past where the cloud ends: the far side of the sample
  through which the light fell below 0.05, or of the last with cloud (the moments' second channel, which held the spread
  when it was read). From the mean and spread alone the nearest sheet could stand hundreds of metres in front of the cloud,
  over an aircraft in clear air; a third of the optical depth each left an aircraft part-way in nearly hidden; and the last
  sheet could stand behind an aircraft just past an opaque cloud (0.36 of its contrast shown, the second review). Measured
  through the real shaders (`cloudDepth.dom.test.ts`, 38 lines, all three depth modes): in clear air in front of a cloud
  every target shows whole, behind an opaque one none shows more than 0.1, and part-way in a target shows within 0.11 on
  average of the render's own cloud, 0.18 of the AI's, whose shape differs. Over the CPU twin's sight lines above,
  |contrast - the render's own transmittance| is 0 in front of the cloud; part-way in, 0.10–0.15 on average, 0.43–0.58 at the
  95th percentile and 0.70–0.93 at the 99th (0.11–0.16, 0.44–0.61 and 0.66–0.97 before); behind opaque cloud at most 0.011,
  0.04 and 0.33 (0.032, 0.33 and 0.67), the 0.33 at cover 0.65 and at most 0.22 at the others. Three equal sheets bound nothing part-way in: a target just inside a dense face is
  shown whole until the first sheet, which stands a quarter of the mean depth in. A fourth sheet (a fourth full-screen
  pass) was not measured. The
  clear air in front fades the cloud once for the sight line, at its mean distance, in the measure the owner approved
  (`shownOpacity`: as when each of three sheets was faded by it; `cloudLook.test.ts` uses the same). Depth-tested
  against the opaque scene at full resolution, hazed at their own distance and faded by the clear air in front of them
  (`airTransmittanceAlong`, below), so the sky behind shows through a distant cloud.
* **How see-through things meet clouds.** Because the march never sees the scene's depth, no scene edge enters the cloud
  picture: wires, struts and distant aircraft are cut out by the depth test at full resolution and pick up no cloud colour,
  and reprojection never has to guess what was behind an aircraft. An aircraft inside a cloud is covered by the sheets in front
  of it. Smoke, fire and tracers (`renderOrder` 20–22) are drawn after the sheets and dim themselves by `cloudVeil(distance)`,
  the cloud's transmittance up to their own distance (its opacity spread evenly over twice the mean depth past its beginning, all of it by where the cloud ends), so smoke in front of a cloud is drawn over it and
  smoke behind fades by the cloud between. The spotting dot is drawn after the sheets too (`renderOrder` 19 while the volumetric
  clouds draw, `cloudVeilState`; 3 with Low's sprites, which cover it; set when the dot is made as well as before each draw, since three sorts before any `onBeforeRender`, and then by the drawing renderer's own mark; only the world whose cloud the veil reads clears the state, so disposing another world leaves it) and its opacity is multiplied by `cloudVeil` at its
  distance, so a dot in front of a cloud stays whole and one behind or inside fades as the aircraft does.
* **Parity with the AI** (`cloudShape.test.ts`): on the maps High and Ultra build (76 and 90 km), in the Quick Mission generator's
  weather and wind (three seeds), along 1,442–4,511 sight lines per cover that graze and cross bodies, the two agree on whether an
  aircraft is hidden (transmittance below `SIGHT_MIN_TRANSMITTANCE`) on 93.6/93.1 % (High/Ultra) at cover 0.35, 95.4/95.1 % at 0.55,
  91.1/91.0 % at 0.65, 96.9/96.8 % at 0.7, 98.3 % at 0.8 and 98.7 % at 0.9. Where they differ, the AI is the more often blinded: 71 lines
  against 21 at 0.35, 283 against 31 at 0.65, on High. At 0.65 the deck is cells with gaps, and the AI's slab is even, so a long line that
  the slab blocks finds a gap. What sets it: `SLAB`'s thresholds, `SURFACE.e0` (at 0.46 the thin edge of tall heaps, where the AI is already
  blind, was clear air in the picture: 94.5 % at 0.55), and that in the AI's slab the denser of slab and heap counts. Until D-154 the slab
  replaced the heaps there, in the live game too: at cover 0.61 the AI saw through solid cumulus and the two agreed on 61 %.
  The bulges are most of what is left: a grazing line through a bulge or a crease disagrees with the AI's smooth
  dome, so their size is held. An earlier test on a 40 km map in still air read 95.4, 95.5 and 98.3 %, which no player ever saw.
  `EXTINCTION_GAIN` is 1.0: the crisp surface is solid where the AI's edge is still thin.
* **Cost**, measured 2027-01-01 on the M3 Max in headless Chrome, High at 2268×1290 and Medium at 1890×1075: median ms a
  drawing over seven bursts of 24, with the port's sprite clouds (`12e3373`) as "before", one run each. High, WebGPU: among
  cumulus 3.8 → 5.4, overcast at 500 m 6.5 → 6.5, above broken cloud at 3,300 m 3.9 → 5.4. High, WebGL 2 fallback: 4.9 → 7.0,
  7.2 → 8.0, 5.4 → 6.9. Medium, WebGPU: 2.4 → 3.1, 4.1 → 3.9, 2.5 → 3.3. What brought it down from the first version's
  (up to 3.1 ms more than the sprites): the sky light reads the heap's top from the map instead of two density samples, the
  light toward the sun uses one shape octave, a density sample reads one map texel, and empty air only the distance.
  The bulges (measured 2027-01-01 the same way, nine bursts of 24, against `5affa2e`, one run each on a shared machine, at
  `bf07dc7`, before the stronger light extinction, the jittered light and the skip far outside every dome): High, WebGPU among cumulus
  4.9 → 5.8, above broken cloud 4.5 → 4.7, over cumulus tops at 2,800 m 4.35 → 4.7, overcast at 500 m 5.7 → 6.7; WebGL 2
  fallback 5.5 → 6.3, 5.2 → 5.5, 5.3 → 5.6, 6.1 → 6.6. The coarse density now reads the second map and one bulge octave,
  and the light toward the sun has the coarse density six times a sample.
  The fade into the sky, the light through a heap and the gentler deck (measured 2027-01-01 the same way, against `5affa2e`
  run before and after, two runs on a shared machine, at `6f5e32b` and `9206c68`; High, WebGPU): among cumulus 4.9 → 5.2
  and 5.4, above broken cloud 4.5 → 4.4 and 4.5, over cumulus tops 4.4 → 4.35 and 4.4, overcast at 500 m 5.8 → 6.8 and 6.8 (it was 7.96 with the bulges and 8.3 with the
  new deck before its light left out the fine cells). What paid for it: beyond the fine detail the light takes four steps
  instead of six, behind nearly opaque cloud a sample reuses the last light and the steps grow, the ray skips the air under
  and over the deck, and the light through the deck reads only the roll and the coarse cells.
* **Haze** (`haze.ts`; with the volumetric clouds; Low, Medium and phones keep a425434's flat haze and its mix): density falls by e every 1,100 m of height, and the amount is today's squared
  exponential over the distance times the mean density along the ray (`heightFactor`), so along the ground at sea level visibility means
  what the weather says (`hazeGround` is 0: over high ground the haze is thinner), a level view at 2,000 m sees about six times as far (e^(2000/1100) = 6.2) and a view up clears. The white-out inside a cloud
  (`hazeLocalDensity`) doesn't thin, and applies only with the billboard clouds (`inCloudWhiteOut`): with the volumetric
  clouds the march draws the cloud round the camera, and the fog painted what the cloud hides a pale colour it did not have,
  in hard-edged patches where the march's cloud was thinner than the AI's. Under a volumetric overcast its colour loses up to 28 % of its brightness, being in the deck's shade
  (the sky's horizon colour made a bright band under the deck); under the billboards it stays as the live game had it (`atmosphereFor` `deckShade`). The haze is brighter toward the sun (`hazeSunGlow`), and the sky dome's horizon fades
  into the same colour. **Shafts** (with the volumetric clouds): twelve samples along each marched ray, out to the cloud or the ground,
  look up the ground shadow map under them along the sun, and the share in sunlight (`hazeShafts`) darkens the haze's light
  where cloud shades the air, more at low sun (`hazeShaftDepth`). **Clear air** (the volumetric clouds): the weather's haze
  is the low, thick layer, and thins so fast with height that a cumulus at 25 km at dawn kept most of its contrast and
  stood as a dark lump in the bright sky. The sky dome's own air (Preetham's Rayleigh and Mie extinction at sea level for
  the day's parameters, green channel, thinning by e every 8.4 and 1.25 km as the model's air does, 2.4 times as thick,
  `AIR_GAIN`, tuned by eye: `atmosphere.ts`) gives the share of a cloud's light that crosses the air between; the rest is
  the sky's light scattered in front of it, which is the sky behind the cloud as far as the eye can tell, so the sheets'
  opacity is multiplied by it. From 800 m, of a cloud 700 m higher, the clear air passes 0.84 at 3 km and 0.24 at 25 km at dawn
  (0.89 and 0.39 at noon), and the weather's haze takes 1 % and 30 % more: at 25 km a pale shape in the horizon's light, brighter and warmer toward the sun because that sky is (`cloudLook.test.ts`).
* **High thin cloud** (`cirrus.ts`, with the volumetric clouds; each layer fades out over the last 400 m below it and is not drawn from above it): soft cirrus streaks at 9 km, whose fine fibres fade out beyond 6 to 22 km
  (farther, they aliased into dotted lines fanning out from the horizon), and, on some days, a faint altocumulus field at 5.2 km,
  drawn in the sky dome from the shared value-noise fbm, drifting at 18 m/s, lit by the sun's colour and the sky's. Which a day
  has comes from a hash of the date (`cirrusFor`), less under a heavy overcast.

**Builds in workers** (`workerPool.ts`). Terrain chunks (up to four workers, two requests
each), crater grids (one worker), tree cells (one, six requests), hedgerow cells (one, three
requests) and town tiles (one, two requests) come from pure builders. Each has a worker script that hands its builder to
`serve`, and a `WorkerPool` in the layer that wants the results. The layer keeps the list of
what is missing and offers it on each rescan, most urgent first; the pool takes what it has
room for, and every job it takes ends exactly once.

* A worker that fails is reported in the console and left out for the rest of the flight, and
  its jobs are offered again. With none left, or in Node, the pool builds on the main thread:
  6 ms of terrain and 4 ms of trees a frame, one town tile a frame, and crater grids on the
  first query.
* A build that throws is reported once and skipped: no trees or houses there. For a terrain
  chunk, the selection falls back as while it loads, which can draw the 65 km chunk in place
  of all the detail around it.
* A change of date or season abandons what is in flight, but it keeps its place until the
  worker has answered, so the first new requests wait for the last old ones.

**Villages and towns** (`townTiles.ts`, drawn by `towns.ts`). A place is laid out as the villages of
Artois, Picardy and Flanders stood in 1917. The roads of `roadNetwork` that meet there are its
streets, and where fewer than three do, lanes are added. The church stands beside a small square where
they meet, nave east to west. Houses stand in rows along both sides of every street, fronting it behind
a small setback with the ridge mostly along it: shoulder to shoulder at the centre, with gaps farther
out. Brick walls are commoner to the north and limewash and thatch to the south. Side lanes branch off
the streets. Behind the houses lie gardens with low hedges and fruit trees. Courtyard farms (house
at the back, a plain-walled barn on the street, stables at the sides, or an L with the barn apart)
stand at the ends of the streets and on the old 1.4 km grid in the fields, each linked to the nearest
road by a track. Towns and cities get an old town of blocks (`townBlocks`, `buildBlocks`): houses on all four sides of each
block around a small courtyard, the corners closed, out to about half the place's radius, between
paved streets 5 to 8 m wide that run both ways and bend (the grid bends over 130–150 m and each crossing
is moved a few metres). Blocks are smallest by the square (about 40 by 30 m) and grow outward, and a
row is never deeper than half its block, so the two rows of a small block meet back to back; back
wings fill part of the courtyards near the middle. Roofs cover about a third to a half of the ground
inside a quarter of the radius (Arras 34%, Lille 46%, Amiens 48%; streets, the square and the roads of
the network take much of the rest), falling off outward. A side stops short of a cross street that
meets it at a slant, so that its corner house clears it. The edge of the old town is ragged, and its
outer blocks are lower, with gaps. The centre block is the market square, larger than the rest, with
the town hall on one side; faubourgs line the roads beyond. The rest of a place's painted ground,
courtyards included, is filled (`fillGround`) as it looks from the air: 34–44 m patches on a grid
turned with the square, each cut into long strips 5–10 m wide at right angles to the nearest street
(`Ground.streetNear`), mostly sharing one use and tone over a few patches so that they merge into larger
areas: kitchen gardens, orchard meadows with their trees in a row down the strip, grass, with a hedge
along a strip or across a patch's end, a path now and then and a shed at the end of some gardens.
A strip that doesn't fit whole is halved, and narrow ones quartered, by the walls and roads. Toward the
edge, patches are cut into two or three wide strips with ragged ends, and more and more of them are
left out, so the place fades into the fields without an outline (`plots`: flat quads just above the
ground, each a plane through the heights at its corners and cut in halves where the ground curves, so
of 122,300 quads in all town tiles two stand over 0.3 m above the ground and one over 0.2 m in it, by
0.01 m (before: 6,378 and 4,470, up to 1.7 m); strips and garden hedges are kept out of the water at their
corners and ends as well as their centres; in tones chosen by comparing pictures with the terrain's pasture in the same light; lit quads
take on more green and blue than the terrain's shading, so the tones are warmer than the pasture's).
None are laid on cratered ground. Fruit trees are
the tree layer's orchard tree in its material (`treeShapes.ts`), bare in winter. Roofs are dull
orange-red pantiles and dark slate, walls weathered brick or limewash, in a narrow range. Nothing of a place stands on
the landing ground, camp or approaches of an aerodrome in use on the date (`airfieldKeepOut`: the 620 m field and
300 m wide strips 450 m beyond its ends); a street or lane keeps its longest run off it. Houses, gardens and hedges keep out of woods (`inWood`), and a lane ends at the trees. Every building is checked
against the others, the streets and the water before it is placed (`Ground`), and one that doesn't fit
is left out; it stands sunk to its lowest corner, and none where the ground drops more than 2.5 m across it.
Garden hedges run along the ground, their foot from one end's height to the other's, in pieces where it curves; `townTiles.test.ts` checks the result independently. Ruins follow the shelling history
as before, and gardens by ruined houses are left out. Lanes, town streets and squares are flat quads
laid on the ground in the tile (`lanes`), darkened toward the town's ground. The network's roads stay
with `roadRibbons.ts`, but through a place they are laid over: at most 6 m wide and in the streets'
cobble in the middle, the ribbon's edges covered with the town's ground, both turning back into the
ribbon's own colour and width by the edge of the place. Lanes,
plots, garden hedges and fruit trees are drawn only near a tile and below 2,500 m
(`townDetailDistance`: Low 1.5 km, Medium 2.2 km, High and Ultra 3 km). Barns share the ruins' plain wall material. Buildings in a tile: about 140 in a
village's, 1,780 in Arras's (1,952 before the villages), 1,860 in Poperinghe's (1,900), 9,100 in
Lille's (10,100). Garden plots: about 850 in Arras's tile, 4,000 in Lille's (5,700 and 21,100 when they
were squares), with 800 and 3,800 fruit trees (1,300 and 5,100).

Town tile build times, one worker, M3 Max, Node 26 under Vitest, first build of each tile:

| Tile | before ms | after ms |
|---|---|---|
| Arras | ~16 | ~35 |
| Poperinghe | ~4 | ~35 |
| Lille | ~16 | ~105 |
| a village (Beaumetz, Corbie) | ~1–3 | ~5–9 |

The strips and the denser old town build faster than the squares did: on a busy M3 Max, second
build of each tile in the same run, Arras ~55 ms (~71 with the squares), Poperinghe ~28 (~51), Lille
~110 (~160), a village ~4 (~5).

**Hedgerows** (`hedgerows.ts`, placed by `hedgeCells.ts`). The field edges the terrain shader paints
with a hedge get real ones: stretches 5.2–6.6 m long laid about 3–4 m apart, so that they overlap
into one continuous hedge (`hedgeShapes.ts`: a 96-triangle body of clumps and hollows with
drawn-in ends, dark at the foot and light on top, near the camera; a 14-triangle mound beyond 450 m).
Height and thickness vary smoothly along the line, taller in Flanders, with gaps and gates. Now and
then a tree stands in the hedge, at least 28 m from the next: mostly pollards, some tall oaks, the tree
layer's shapes in its material, bare in winter (`treeShapes.ts`; a `SceneryBatches` shape may bring its
own material). The layout is the shader's own (`fieldLayout` in `terrain/groundPattern.ts`), ported to the processor
in `world/fields.ts`. Everything that decides a furlong or a field (angle, strip width, kind, pasture,
hedge) comes from 32-bit integer hashes, which every card computes bit for bit, and strips turn about
their furlong's own corner rather than the world origin, so a card that rounds differently moves a
line by millimeters (a simulation of two such cards kept 99.1–100% of the painted hedge band in five
regions; the float hashes before kept 0–99%). A 500 m cell is sampled on a 4 m grid;
where neighbouring samples lie in different fields and either is hedged, the edge is found by halving
and the stretch is moved along the gradient of the shader's distance to the edge into the middle of the
painted band, turned along it. None stand near towns and lone farms, on aerodromes, within 700 m
of the line, on churned ground, by the sea, on roads, lone farms' tracks (`farmTracks`, whether or not the
farm is built; a track stays in its farm's tile) and rivers, or in woods; a stretch is kept off roads and tracks along its whole length. Seasons come through the
instance colours (bare brown-grey in winter). At most 4,000 stretches and 150 trees a cell. Drawn to
`hedgeRadius` (Low none, Medium 900 m, High 1,400 m, Ultra 2,000 m), counting height above 50 m as
distance, and not at all above 1,800 m, where the painted lines carry the pattern. `pnpm test`
draws `fieldLayout` in headless Chrome and fails if it and `fields.ts` disagree
(`fieldLayout.dom.test.ts`).

Hedgerow cell build times (same machine, four cells each): Flanders 23–39 ms, with 800–900
stretches; Artois and the Somme 12–23 ms, with 60–230. One worker builds them, nearest first.

What villages and hedgerows add on High (`perf:layers`, 2027-01-01, against `6d9ee9d` in the same job,
2268×1290 pixels, headless Chrome on the dev Mac): fight 4.23 → 4.28 ms a drawing, low 4.28 → 4.33,
woods 3.28 → 3.38, and the `hedges` camera (60 m over the hedged fields west of Poperinghe) 3.31 →
3.39; 19 to 29 draw calls a view more (fight 503 → 522, low 288 → 309, woods 295 → 320, hedges 195 →
224) and 13–21% more triangles (fight 0.90 M → 1.09 M, woods 1.64 M → 1.99 M, hedges 2.14 M → 2.41 M),
from the barns, the garden and lane batches of near town tiles and the hedgerow cells. Towns are 0.19 ms
of the fight's drawing. `hedgeRadius` and `townDetailDistance` on High stay as they were: both are well
inside the 0.3 ms allowed.

**Field materials** (`terrain/terrainMaterial.ts`). Neighboring crop colours are
pulled toward the seasonal local average to reduce the quilt effect. Broad soil
moisture variation crosses parcel boundaries, with stronger patchy growth inside
each field. This reuses the existing noise samples and distance fades; parcel
layout, regional field shapes, crop rows and land-use data are unchanged.

**Crops, snow and wet ground** (visuals plan step 6; `fieldsRich` and `seasonGround` in `terrain/groundPattern.ts`,
`groundState.ts`). Medium and up (`quality.ts` `richGround`, fixed when the shader is built); Low keeps the plainer
pattern (`fields`) and its cost. The field layout is the same `fieldLayout`, which now also says how far a point is
from the ends of its rows (`ends`), so hedges still stand on the painted edges.
* Each of a season's six crop colors has a kind (`TerrainPalette.kinds`): grain (faint pairs of lines every 14–22 m
  where the drill and the binder's wheels ran, and close up a sheen of bands across the westerly wind
  bent by gusts), roots (green rows 0.55–0.72 m apart over dark soil), hay (mown and raked into swaths 3.6–5 m apart,
  or built into haycocks every 9 m that stand up in the relief), plow (lands of 9–16 m between
  dead furrows, clods close up, and in Artois faint warm streaks of chalk along the crowns of the lands) and stubble
  (the reaper's passes). Pasture is grazed unevenly. Every field has a headland 5–8 m wide where the rows turn and a
  ragged verge where the crop thins; damp hollows darken only when the ground is wet. Each feature is box-filtered
  (`stripes`, `ridges`) or faded by the footprint, so it turns into its mean instead of shimmering from above, and
  each varies around the plain field color of `fields` with a mean of nothing: a feature that covers part of a field,
  such as a soil row, is weighed against its mean coverage. So from above the land has the same color on every
  preset (`cropMean.dom.test.ts`: every kind, averaged over many fields, within 3% of it, and so are the three plowed
  fields of Artois it samples, whose chalk streaks are weighed against their mean too; before, roots were 19% less green
  and hay 45% bluer). A single narrow plowed field there holds only a few streaks and can be up to 5% off in red and 8% in
  blue.
  Past a 20 m footprint the crop textures are skipped (`coarseKind`).
* The day's ground (`groundStateFor(date, timeOfDay, weather)`, pure, tested): snow lies on the war's known cold spells
  (12 February to 6 March 1916, the Ancre's first snow of 17–21 November 1916, the great frost of 19 January to
  15 February 1917, the Arras snowstorms of 8–11 April 1917, 12 December 1917 to 14 January 1918). Counting every day
  with any snow, thaws included, from July to June, the war's three winters have 31, 58 and 41 snowy days (1915–16,
  1916–17 and 1917–18; 1916–17 includes 11 in April 1917), and 30, 51 and 39 with more than a fifth of a full cover
  (`snow > 0.2`). A winter outside the war gets two short spells from an integer hash of its year: 14 to 36 days with
  snow, November to March, over the winters of 1850 to 2100. After a spell it thaws over a week, grey and wet,
  thinning everywhere until the ground shows through (`melt`: a little sooner on dark plowed soil than on pasture).
  Hoar frost whitens clear winter mornings without snow. Wetness comes from the month (dry summers, sodden autumns)
  and the overcast (heavy, low, murky cloud counts as rain); `sodden` is how full the shell holes and trenches are.
  The world renderer passes it with the sun's direction in `setEnvironment`; a change repaints the painted levels.
* Snow leaves dark what shows through it: the plow's ridges (the lands read as stripes), stubble, a little of the
  foot of hedged edges, the trench cuts, rivers and woods (about 40% cover). It thins on slopes toward the sun, more in a thaw, is
  trodden and dirty on roads, in towns, on aerodromes and in the churned belt, and fresh shelling leaves mud. Roofs
  take snow too (`roofSnow` in `facades.ts`, 0 on Low), and so do churches, the hangars, huts and tents of aerodromes,
  hedges, streets and roads (`SnowTopMaterial` in `snowTop.ts`, on upward faces, so not on walls and next to nothing on
  the steep spires, and thinner where it is trodden). Trees don't yet.
* Wet ground: bare soil (plow, roads, churned ground) darkens by up to 18% and grass by about a tenth once the month
  or the rain makes it wetter than a dry month's damp, a damp hollow in a field by up to 14% more, and puddles lie on
  roads (the painted ones; the road ribbons near the camera have none). Water stands only in the bottoms of shell holes, darker and glossier
  (through `tWater`, so it shows the sky at a shallow angle) as the ground is sodden, and in the trench cuts; fields,
  furrows and hollows hold none. A dry summer leaves shell holes emptier than before.
* Only the renderer reads any of it: the AI, spotting and the sim are unchanged. So on Medium and up a player sees
  dark aircraft and ground targets more easily over snow, while the AI sees them as it does over bare ground, and Low
  shows no snow. The Weber contrast of the targets' paints (`objects/groundTargets.ts`) against the winter fields'
  mean luminance and against snow: grey German −0.16 and −0.81, khaki −0.09 and −0.79, dark canvas +0.25 and −0.71.
  Accepted: the original's snow did the same.
* `pnpm compare:builds --scenes ground` pictures fields in summer from 60, 300 and 1,000 m, autumn plow, snow, thaw,
  frost, rain over the trench belt and wet ground at a low sun (those scenes are left out of the default set).

**Painted ground** (`terrain/paintedGround.ts`, `terrain/paintedGroundPlan.ts`; visuals plan step 3). The ground
pattern (`groundPattern.ts`, still its only home) is painted once into nested square levels around the camera, and the
terrain material (`terrainNodeMaterial.ts`, `ground: 'painted'`) reads it and lights it. Lighting, shadows, cloud
shadows, ripples on water and the tiling grain stay live. The game paints on every preset; `?ground=computed` in the
URL draws the computed pattern for every pixel instead, for comparison (`requestedGround` in `quality.ts`; the perf
checks take `--ground`, compare:builds `--before-ground` and `--after-ground`).
* Levels: `size` × `size` texels each, a 2D array render target; level k's texel is 0.25 m · 2^k, so each covers twice
  the ground of the one inside it. `quality.ts` `paintedSize`: 2048 on Ultra, 1536 on High and Medium, 1024 on Low and
  on phones (a coarse main pointer with touch), with as many levels as reach 60 km (`paintedGroundFor`): 9 levels of
  2048 (226 MB), 10 of 1536 (142 MB), 10 of 1024 (63 MB). A texel holds the colour (square root, 8 bits a channel) with
  the wetness in alpha, and the relief (16-bit float) in a second attachment: 6 bytes.
  World texel (i, j) lives at texture texel (i mod size, j mod size), so a level that follows the camera keeps what it
  has and paints only the new strips. It moves in steps of size/128 texels, whole texels, so nothing swims; when several levels would move in one frame,
  the coarser wait a frame or two, up to twice the step, so a frame paints at most about two levels' strips.
* Painting: the visible terrain chunks (their `aLand`, `aFront`) are drawn again from straight above, orthographic and
  scissored, into the texels due, with the pattern's footprint set to the level's texel. Each tile is a draw of the
  chunks under it, so the count of tiles a frame matters as much as the texels. New strips are painted at once, one tile
  per piece the wrap-around cuts (about 30,000 texels a frame in fast flight). After a jump (a cut, a teleport) a
  level whose new strips exceed a quarter of it, or would take a frame past 180 k texels of strips (`stripCap`, half
  the recovery budget: a fly-by cut of 260 m once painted 1.17 million at once), stops being read and is repainted in rows,
  coarsest first, with the stale land it kept, within 360 k texels a frame (`recoveryBudget`, about 1 ms on an M3 Max). Until then a pixel that wants a level not yet
  painted reads the next coarser one that is, so the ground close by is soft for a moment after a cut.
* Stale land use, while the old picture stays readable: a chunk that appears marks its square stale in blocks of
  size/16 texels, only in the levels it can be read in (the finest from the camera's pixel angle and its distance, the
  coarsest from the grazing footprint at its far corner and the camera's height, two levels more for a camera that comes
  lower or goes farther) and only in those whose texels are finer than the coarser chunk's vertex spacing (a swap shows
  nowhere else). Stale blocks are
  repainted finest level first and nearest the camera first, neighbours in a row merged into one tile, within 96 k
  texels (`budget`, about 0.3 ms) and four tiles a frame. `invalidateAll()` (a new palette, only when it changes)
  marks every block stale; `reset()` and `setMask()` (a new date) forget everything.
* Reading: the level of the pixel's footprint (the same `px` as the computed pattern) less half a level, so that thin
  lines at shallow angles stay as crisp as computed, but never finer than a level covers, blended with the next level
  so no edge shows. Beyond the coarsest level, deep in the haze, its edge goes on. The pattern is never in this
  material's shader, not even in a branch: a phone pays for all of a shader's code (D-145), and a test guards it.
* Relief lighting (H-32, Medium and up): where a pixel's footprint is under 0.4 m and it reads level 0, the slope of
  the painted relief comes from four reads of level 0 one texel either side (`reliefGrad`); over bilinear texels that
  slope is continuous, so crater walls and furrows no longer light in 2×2 pixel steps as they did from the screen
  derivatives of `tBump`. Its share (`reliefSlopeWeight`) fades from 0.2 to 0.4 m of footprint and with level 0's
  share of what is read, and it weights the relief's screen derivative, not its height: weighting the height, and by
  the finer of any two levels read, left rows of dark dots where one level gave way to the next
  (`reliefSlope.dom.test.ts`). The grain's relief, farther pixels, Low and the computed ground keep the derivatives.
* In the game (`worldRenderer.ts`): `render()` calls `painted.update(renderer, camera, terrain.group)` before drawing
  (its main-thread time is `stats().cpu.paint`), `whenReady()` paints the levels whole around the last updated
  camera behind the loading screen, so the paint pipeline is built there, and `dispose()` frees the levels. A new world
  renderer after a lost device builds its own. Airfield Defense draws through the same world renderer. The terrain
  group must sit at the origin.
* On the trial page: `ground=painted`, `pg=<size>,<levels>` and `debug=levels` to draw which pixels read a level
  coarser than their footprint asks for (red: beyond a finer level's reach; green: the finer level isn't painted yet). `__trial.step` returns the painting's GPU-inclusive and main-thread time of one frame.

**Canopy lighting** (`trees.ts`). Detailed tree crowns retain their smooth radial
normals when their silhouette vertices are jittered. Recomputing normals on the
non-indexed crown would give each triangle flat lighting. This approximation
keeps foliage masses softly lit without adding triangles, textures or draw calls;
the simpler distant crowns retain their original faceted normals.

**Tree shapes** (`treeShapes.ts`, D-151). On Low and Medium trees keep their simple solid
crowns: a broadleaf is a jittered ball or two on a trunk, a poplar a jittered cone. On High and
Ultra (`leafyTrees` in `quality.ts`; phones keep the simple crowns unless the URL has
`?trees=leafy`, see `presetFor`) each kind has its own leafy shape (`leafyTreeGeometry`):
an oak or elm of the woods and hedges (four masses of leaves on three limbs, 350 triangles), a
Lombardy poplar (one tall mass of tall, narrow, upright cards drawn in as a flame, widest low
down and narrowing to a point, from 1.5 m to the tip, 320), a hedge's pollard willow (a thick bole with a head of upright shoots, 212) and an
apple tree (two low, wide masses on two limbs, 180). A mass of leaves is a dark core, a
twenty-sided ball (0.62 of its size; a poplar's an eighty-sided one of 0.88), inside a cluster of leaf clumps spread
over its surface, most a little inside it, a few deeper. A clump is three quads crossed at 60°,
1.35 to 2.4 m across on an oak and 0.8 to 1.3 m on a pollard or an apple tree, cut out by `leafMask` in the material: a ragged round clump eaten at its
edge by two scales of noise, with single leaves of about 15 cm inside it (LEAVES_ACROSS, 11 to a
card) and sky between them; the second, leaf-sized noise also makes the holes and lightens and
darkens single leaves, so the cutout reads two noises a pixel. Each edge is a
pixel wide, and alpha-to-coverage turns it into partly covered samples (no discard where there
are samples; a discard on a target without them). Where a leaf shrinks under about a pixel the
leaves give way to their mean cover (LEAF_COVER, 0.67, the share of a clump the leaves cover
where the leaf noise is above LEAF_HOLE, measured in `treeShapes.test.ts`), so a far card keeps
its share of sky and doesn't sparkle. A card fades out as it turns edge-on to the eye, from its own face in screen
space (CARD_FADE), so no flat plate is seen from its side, and within 2 to 6 m of the eye, so none fills the view.

Cards are drawn from both sides and lit by the crown's normal, half from the whole crown's
ellipsoid and half from the card's mass, on both sides (the material's `normalNode` is the
geometry normal, which three would otherwise turn over for back faces), so a crown is lit as one
rounded body with a few bulges. Leaves keep their 4% reflection but not its rise toward white at
a grazing angle (`LeafyTreeMaterial`). Vertex colors darken toward the inside and the underside
(CROWN_SHADE). Leaves glow where the eye looks toward the sun through them (`LEAF_GLOW`, from
`setTreeSun`, which the world renderer calls with the sun's direction and light), most at the
crown's outline, where its normal turns from the eye (GLOW_EDGE), so a crown against a low sun is
dark with a thin, warm rim; in the leaf's own color with most of its blue gone, so never pale. Each tree is bent its own way in
the vertex shader, seeded by its place in the world (to the metre, from its instance matrix), so
it keeps its shape in any batch, near or far, and in the shadow maps: a lean, a height change of
up to a tenth of its own and bulges of its crown out from its trunk (TREE_VARIETY: two crossed
waves its seed shifts, less within 2.2 m of the trunk, so a poplar stays narrow; level and out
from the axis, so a flat-faced far or shadow shape doesn't crack), all in the tree's own size. The
shapes' bounding spheres hold the bend. Solid parts have uv (0.5, 0.5), where the mask is 1
(`treeVariety.dom.test.ts`). The shapes are made once at start-up, in about 10 ms for all of them.

Every crown fills the box of the simpler shape it replaces, which the far trees and the shadow
stand-ins were made for: the world gives a tree only its place, turn and scale, and the sim
collides with none (`treeShapes.test.ts`). A broadleaf's mean light and hue at midday from 60
and 300 m match the round crown's within 7%, and the far shapes of High are lighter than Low's
(FAR_LEAFY_SHADE) to match the leafy crowns at the switch, as `treeShapes.dom.test.ts` measures
in headless Chrome. On High poplars get their own tall, narrow far shape (`farPoplarGeometry`),
so a row along a road doesn't swell into round trees at 1.3 km.

**Cumulus appearance** (`clouds.ts`). Puffs use a dense core and a narrower,
noise-shaped soft rim rather than a squared full-radius fade. The same three
noise samples add subtle body shading; no extra geometry, textures or noise
octaves are needed. Sun-facing highlights and shaded bases retain the existing
weather/time-of-day colours. Placement, wind drift, near-camera fading,
in-cloud whiteout and the shared AI cloud-density field are unchanged.
Check below-cloud and cloud-level views as well as dawn and overcast: denser
billboards must not acquire hard circular edges or visible quad boundaries.

**Exhaust** (`effects/effectsSystem.ts` `exhaust`). Running engines within 450 m of the camera leave a faint haze, emitted by distance flown: rotaries a bluish castor-oil trail even at low throttle, inlines a thin grey wisp that grows with throttle². Twins emit at their nacelles and single-engine pushers behind the crew (`exhaustPoint`). Damaged aircraft show their damage trail instead.

**Fire and smoke** (`effects/particles.ts`, `effects/fireLights.ts`, step 7 of the [visuals plan](visuals.md)). Two instanced billboard pools: an alpha-blended one for smoke and flames (sorted back to front together in every frame: each key packs the depth along the camera's view in centimeters (not the distance: billboards lie parallel to the picture) above the particle's index, so the typed array's own numeric sort orders them, with one view object of the live keys a sorted frame as all it makes; sorting every third frame, and not at all while the count changed, made flame and smoke pop), and an additive one for flashes and sparks. A particle fades in over the first twelfth of its life, or over its own `fadeIn` seconds. A smoke billow is shaded as a lumpy ball: a normal from the quad's sphere bent by the slope of the noise that shapes its edge, lit by the sun from its real direction (wrapped for thin smoke, steep for dense smoke, so black smoke gets bright sunward edges and dark cores), forward scattering at its thin edges when seen against the sun, the sky from above and the ground from below (`EffectsSystem.setLighting`, from the environment), the fire lights nearby, and its own glow (`heat`, falling by e every `heatTau` seconds), so a fireball cools into smoke. Its noise is advected with age and eats the edges as it ages; `hard` gives fresh flak a crisp, lumpy rim that softens; `dens` sets how dark the core is (0.95 black oil, 0.4 steam). Smoke colors are linear albedos (`SMOKE`); the added flashes' colors are linear radiance well above 1, so the glow on High and Ultra catches them. Low uses a simpler shader: one noise octave, no relief, no firelight on smoke.

* **Fire lights:** a fixed pool of point lights (`fireLights` in the preset: none on Low, 2 on Medium, 4 on High and Ultra), in the scene from the start and outside the effects group, since adding or hiding a light rebuilds every lit material's shader. Each frame the fires that matter most from the camera get them, by power over distance² plus radius²: burning aircraft, wrecks and balloons (flickering), explosions, flak and muzzle flashes (fading). The first four also light the smoke, with a softer falloff of their own, (1 − d²/r²)/(d² + 9), which stays finite up close; three's point lights fall off as (1 − (d/r)⁴)²/max(0.01, d²). Cloud shadows dim only the sun, so firelight shows under cloud.
* **Trails:** damage trails are emitted by distance flown: every 2.4 m on fire (billows born in the flame, glowing dull red there and thickening over `SMOKE_TAKEOVER` (20 m) of flight into black oily smoke, so there is no gap between flame and smoke; sparks), every 2.25 m smoking (pale grey, or dark oily grey with a dead engine). Puffs follow a slow helix round the flight path, so the trail reads as one twisting rope. A step farther than the fastest aircraft flies in the frame (112 m/s, the highest never-exceed speed, with half again to spare, times the flight's time compression, which the flight passes in with `setTimeScale`) is a jump, not flight: nothing is laid over it. What covers a damaged aircraft seen from a chase camera stays within 15% of what it was before step 7 (`smokeCover.test.ts`), since the AI doesn't see smoke: the burning trail's smoke is a little thinner, to pay for the smoke that now starts right behind the flame (4% above before).
* **Flames** (`FLAME_SHAPE` in `particles.ts`; burning aircraft, wrecks, debris and balloons): puffs in the alpha pool, drawn "over" the picture, never added. Added strokes overlapped on the scene pass's stored curve (`post/sceneEncoding.ts`) and summed every channel to white. A flame puff is stretched along its motion, narrows toward its tail and has its edge torn by noise that flows toward the tail and churns with age. Its color comes from a temperature (`heat`, `FLAME_HOT` = 1 at the yellow-white heart, falling by e every `heatTau`), hottest in its core and cooler at its ragged edge, through `flameRamp`: yellow-white above 0.9, saturated orange about 0.45, dark red below 0.28; the coolest wisps fade into the smoke. The ramp is in what the pass stores, close to display values, so a flame looks the same at noon and dusk and its hot parts pass the glow's threshold; the glow is the bloom's. A burning aircraft (`flameSheet`) lays a puff every 0.6 to 1.4 times `FLAME_GAP` (1.3 m), keeping a third of its speed and losing it to drag, along the flight path: it leaves nearly level (0 to 0.8 m/s of rise) and climbs as it ages (`lift`), past the tail, since a flame rising from its birth lay over the airframe seen from below, where a pursuer sits; each lives about `FLAME_LENGTH` (17 m) of the aircraft's flight and fades as it cools before it dies, so at 45 m/s the typical puff ends 8 to 15 m behind (`flames.test.ts`). It lives at least 0.36 s, so faster the flame is longer: at 80 m/s, seen from 400 m, its hot, opaque puffs reach some 26 m back. Each puff trails back from its head (a negative `stretch`), so none reaches forward over the airframe, which hid the target from a pursuer behind and above; `burningTarget.dom.test.ts` holds what a pursuer sees of it, from above and from below, to within 10 points of the old added flames. From beyond 60 m it is drawn larger, up to 1.7 times as wide and about a third longer at 400 m (`FLAME_FAR_GROWTH`), so a burning target still reads as burning there. One in five is a cooler tongue that licks out sideways and up and tears off. On the ground the flames stand up from the wreck. The aircraft's fire light sits in the flame, 7 m behind the aircraft's center and 0.3 m below it, at power 50, and warms its fuselage and wings; closer (5 m back and 0.8 m up at power 100) its 1/d² falloff put a white hot spot on the upper wing. About 35 puffs a second at 45 m/s, some 12 alive. The sparks a burning aircraft sheds are orange embers: they are added, and brighter ones summed to white specks. Flames are left out of the smoke-cover measure, a sum of opacities; `burningTarget.dom.test.ts` measures them in the picture. A flame fades out before the rim of its quad, which cut a hard edge where the torn edge reached it. Burning debris lays puffs of uneven size and stretch, thrown a little sideways and licking up, each cooling to dark red, with a short trail of black smoke (about a second). A burning balloon's flames are round puffs (no stretch), spun and thrown outward as they rise, so the fire rolls up the envelope; its fire light is 2,500 at full burn, down from 4,000, though its smoke still shows tan (H-54).
* **Explosions** come in stages, sized by what blew up: a flash, a fireball of glowing billows rolling up into black smoke, burning debris thrown out and trailing smoke, and a lingering cloud; on the ground, a wreck fire with a column of smoke that rises a few hundred meters and drifts with the wind. Flak: a star of fast streaks and a crisp ball that softens and lingers for half a minute. Bombs add a ring of dust along dry ground. A balloon: a great ball of fire, burning fabric and a column of black smoke that stays for a minute; the falling envelope burns on.

**Bombs** (`effects/bombEffects.ts`). The renderer draws the combat system's bombs in flight,
which the game layer passes as `update(dt, camera, world, bullets, combat.bombs)`
(`BombView`), so the drawn bomb is the sim's own, wind drift included. Each is a small finned
mesh from a pool (at most 96 drawn at once), nose along its velocity, sized from `massKg`;
without the `bombs` argument none are drawn. The burst is sized by the charge (`bombBurstSize` = 1.2 · kg^⅓: flash, fireball,
a fountain of earth and clods, a drifting dust column; a white plume on water), and leaves a
crater: a scorched bowl with a pale spoil rim, draped over the ground heights. The decal is
4.4 · 0.9 · kg^⅓ m across (11 m for a P.u.W. 50 kg's 23 kg charge), its dark bowl about 3.5 m. Every crater of the mission is one merged mesh (one draw call; a ring of
128, the oldest reused first).

## QA harness

`pnpm dev`, open `/dev/world.html?town=Arras&alt=800&date=1917-06-01&tod=dawn&cover=0.4` (params: `q, date, tod, cover, base, vis, town|x&z, back, alt, yaw, pitch, demo=1, ds, fx=flak|boom|bombs, hide=layer,...`; `fx=bombs` or `__harness.bombRun(dist, alt, n)` drops a stick of Gotha bombs ahead, flown with the sim's `stepBomb` and passed to `update` as `bombs`). `node src/render/dev/shootWorld.mjs <outDir> [port] [shot...]` screenshots a fixed set of viewpoints; `probe.mjs` evaluates expressions in the page.

`node src/render/dev/frontShots.mjs <outDir> [port] [croisilles|somme|ypres ...]` launches a real flight and parks a spectator camera over the trench line at 300 m, 1,000 m and 2,500 m (oblique) and 2,000 m (straight down), for judging the front at the distances players see it. `UNCAPPED=1 NOSHOT=1` prints a frame-interval p50 per view instead (use it for shader A/B timing).

### Front line and woods from altitude
The target is a period reconnaissance photograph, not a map (DECISIONS "Trenches drawn as energy-conserving lines").
* Trench cuts, spoil banks and wire belts use box-filtered coverage (`bandCov`/`ringCov` in `terrainMaterial.ts`): a feature narrower than a pixel gets fainter, never wider. From 2 km the network is thin pale chalk lines with a faint dark core, not a black ribbon.
* Fire and support trenches are crenellated (bays and traverses, `crenelDist`) with irregular bay lengths; the reserve line zig-zags. The pattern fades to a straight line once a bay is a few pixels long, and the cut widens by the path-length ratio so its tone is conserved.
* Communication trenches wander (sine wiggle on a signed lane distance) and about a third of lanes have none.
* No-man's-land is a ragged-edged, mottled brown-grey tint over the crater shading, so the pocking stays visible.
* Woods: canopy tone varies at stand (~200 m), clump (~15 m) and crown (~5 m) scales, each fading to its mean when sub-pixel, over lighter seasonal palettes. Thresholded patches (chalk splashes, Flanders wet ground) use `tblob`, rotated noise octaves, so they are ragged rather than lattice-aligned squares.

## Historical performance (`370b6cb`, wave-6 era; M3 Max/1280×720/high/headless Chrome)

Recorded scenery/furball samples below predate later atmosphere and cockpit work.
Preserve their cohorts; they are not current-main or cross-hardware guarantees.

~2–3 ms/frame uncapped for typical views (arras 800 m, Somme battlefield 150 m, aerodrome 250 m), 250–450 draw calls, 0.8–1.5 M triangles. Streaming (tree cells, town tiles) is time-sliced; first seconds after a teleport show brief hitches while a city tile builds (~10 ms).

**In-game, 16-aircraft furball** (`playShots.mjs big16`, `UNCAPPED=1`, frame interval ms over 75 s of combat):

| Preset | p50 | p95 | max* |
|---|---|---|---|
| low | 1.6–2.5 | 2.3–3.7 | ~20 |
| high | 3.0–4.0 | 4.3–5.2 | ~23 |
| ultra | 3.4–4.6 | 4.4–6.4 | ~40 |

*Uncapped maxima:* in those sampled runs these were GPU-queue pacing stalls (renderer CPU was 2 ms, with no new shader programs). With vsync, the sampled presets held 16.7 ms with no frames over 25 ms; this is historical evidence, not a present performance promise.

The wave-6 front-line shader measured +0.16 ms p50 on 'high' in big16 (A/B, 3.64 against 3.48 ms mean of five samples) and +0.0–0.3 ms in the `frontShots` views.

The QA rig logs per-subsystem CPU (`WorldRendererImpl.lastCpu`) and the program count on every frame over 25 ms, which separates CPU, shader-compile and GPU stalls.

## Known gaps
* Front-line trench network is drawn in the shader around the *current* line only; abandoned trench systems appear as craters.
* Rivers narrower than the mask texel are drawn as partial-coverage water beyond ribbon range (~2.6 km), so they read slightly wide but no longer bead.
* Trees carry no snow, and water at the wet front has no muddy rim (H-75).
