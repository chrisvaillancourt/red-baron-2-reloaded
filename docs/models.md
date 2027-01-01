# Aircraft models, liveries and key art

All aircraft geometry and menu art are generated — no third-party assets
(DECISIONS.md D-003). Blender runs headless; nothing needs a GUI.

## Blender version

`tools/blender/VERSION` pins the exact version, and the build scripts stop on any other. Install it with
`brew install --cask blender@lts`, which stays on long-term support releases, or from
[Blender's downloads](https://download.blender.org/release/). The game doesn't need Blender: the finished models and art
are in git.

To move to a new version, which the monthly dependency issue lists:

1. Install it, and change `tools/blender/VERSION`.
2. Rebuild every model (below), which takes a few seconds, and look at `git diff --stat`. Every file changes, because each
   holds the exporter's version. 5.2.3, 5.2.6 and 5.3.1 changed nothing else. If the size of a model changes, or
   `pnpm test` fails, compare it in `dev/hangar.html`.
3. Commit the version and the models together. After that, a rebuild leaves `git status` clean.

The key art is not reproducible to the byte, and has not been compared between versions.

## Regenerating

```sh
pnpm exec node --experimental-strip-types tools/export-aircraft-json.ts  # src/data -> tools/blender/out/*.json
blender --background --factory-startup --python-exit-code 1 \
  --python tools/blender/build_models.py -- [--only camel_id,...] [--preview]
pnpm exec node tools/blender/quantize-normals.mjs public/models/*.glb     # normals as bytes: always run it
zsh tools/blender/contact_sheet.sh                                      # previews -> out/sheet_N.png
zsh tools/blender/render_art.sh [samples] [title aerodrome desk debrief] # public/art/*.jpg (Cycles, Metal)
```

For crew-placement diagnostics without rewriting public GLBs, run the JSON exporter
above, then build with `--only bristol_f2b,be2c,fe2b,gotha_gv --no-export`.
This builds the existing geometry and prints station layouts; omit `--preview` to
avoid generating preview images as well.

* `tools/blender/aircraft_gen.py` — the parametric generator (one `Aircraft` class, driven by
  `AircraftGeometry` + a few per-type detail tables at the top of the file: tip shapes, spinners,
  radiators, axle wings, bay counts, the Camel hump, the Bristol's low-slung lower wing...).
* **Crew layouts** follow `spec.guns`: a flexible gun with body z < 0 puts the observer *ahead*
  of the pilot (B.E.2c front seat under the upper wing; F.E.2b/Farman F.40 nose). Two-seat
  pushers get a longer nacelle (nose 2.4 m ahead of the upper LE), an inline engine block at the
  back (`Engine`, not a spinning `RotaryEngine`), and tail booms rooted outside the propeller disc
  (`prop_R() + 0.5`) with `BOOM_TAIL_X` setting where they meet the tail. `NOSE_WHEEL` adds the
  F.E.2b's anti-noseover wheel; `EXHAUST_STACKS` the RAF V-8's stacks over the upper wing.
* **Crew stations and bombers** (docs/bombers.md, D-086). `plan_stations()` lays out every
  station's flexible guns from `crewStations(spec)` (exported with the specs): a **ring**
  (Scarff ring and post, fuselage opening), a **pillar** (a tube over the coaming, or the
  Voisin's tripod) or a **ventral** hatch (the Gotha tunnel, the O/400 floor hatch). Guns
  closer than 0.3 m share one pivot (twin Lewis). The older two-seaters keep their first
  flexible gun on the cockpit-relative ring (`gunY`): 1.05 m behind the pilot, or
  1.1 m ahead for a front observer. This preserves the established cockpit/opening layout
  rather than moving the first ring to the ballistic `GunMount.position`; those data mounts
  and the legacy visual cockpit therefore need not coincide. Every flexible gun of the
  twins and the Voisin, and every later gun elsewhere (the F.E.2b's pillar Lewis,
  the D.H.9's and Breguet's second Lewis), uses data-driven placement. A data-driven ring
  takes its longitudinal/lateral position from the mounts but its height from the fuselage
  top; its gun height still comes from `GunMount.position`.
  The build log prints every flexible station, including legacy one-gun two-seaters,
  with `placement data-driven` or `placement cockpit-derived` and each actual laid-out
  pivot's `ring centre body x … y … z … m` (or `mount pivot` for pillars/ventral mounts).
  It also prints gun height and fuselage top/bottom as body Y in metres. Body X is right,
  Y is up and −Z is forward; the conversion from Blender is `(x, z, -y)`.
  **`gunY` is a Blender longitudinal coordinate, not body height**:
  +Blender Y = −body Z, while Blender Z = body Y. Use the logged ring centre rather than
  assuming a data gun position is the visual ring position when tuning mounts against the
  fuselage (a ring gun sits about 0.32 m over its ring centre).
  This diagnostic does not move geometry, nodes or transforms or require regenerated GLBs.
  Floor-hatch stations explicitly carry `posture: 'prone'`; the exporter supplies it to the
  generator and hitboxes instead of inferring body posture from an eye height or station ID.
* **Twins** (`engineCount` 2): `build_nacelles()` reads `geometry.nacelle` (body-frame Y/Z
  centre, length, radius and pusher orientation), with X at `±nacelleOffsetX`. The simulator
  uses the same cowling geometry for engine damage. `geometry.pusher` still describes the
  fuselage-and-booms layout, not the nacelle propellers. `build_twin_gear()` reads the shared
  `geometry.gearContacts` support points for its paired wheels and tailskid; wheel radii and
  decorative details remain generator-owned. These fields preserve the shipped twin models.
  The nose ends 0.45 m ahead of the nose
  gunner's ring. Big spans take strut stations in metres (`BAYS_M`), and the O/400's upper-wing
  overhang gets its raked struts (`OVERHANG_STRUTS`). `PILOT_Y` places the pilot where the data
  can't say (Gotha, AEG, O/400, Voisin).
* **Bombs** hang as `Bombs` > `Bomb_<store>_<k>` on beam racks (`BOMB_RACKS`: under the
  fuselage or the lower wings), sized from the store's `lengthM` and `diameterM` in the export
  (`bombDimensions()` in `src/data/aircraft.ts`, the table the falling bombs use too). The
  O/400 carries its sixteen 112 lb bombs inside (`INTERNAL_BOMBS`), so it has no bomb nodes.
* `tools/blender/build_models.py` — builds and exports every type to `public/models/<id>.glb`
  and optionally renders EEVEE previews. `--stats` prints the largest parts by
  triangle count. The ceiling is 24,000 triangles per model, about three times the models of
  2026 (Camel 7,832); with the close-up detail below the largest is the Gotha, at 16,096.
  Historical bomber-wave inventory at `ba65d43`: 33 types, 9.0 MB total;
  single-seaters 4.9–6.7k triangles (195–255 KB), two-seaters 6.9–7.7k (260–305 KB),
  Voisin/D.H.9/Breguet 7.5–9.3k, twins 10.3–10.8k (≈420–460 KB), about 1.45× the
  then-7.3k Bristol. Preserve those figures as a dated snapshot, not today's sizes.
* `tools/blender/art.py` — Cycles key-art scenes; reuses the generator and paints liveries with
  a NumPy port of the runtime painter.
* `dev/hangar.html` — in-engine inspection (any type × livery, turntable, cockpit view, RPM,
  control wiggle, firing, damage, wing break). `pnpm exec node tools/hangar-shots.mjs <url> <outDir> '<json>'`
  screenshots it with Playwright (uses the installed Chrome channel).
* `tools/blender/quantize-normals.mjs` stores every normal as three signed bytes
  (`KHR_mesh_quantization`, which three's GLTFLoader reads without a decoder) instead of three floats:
  8 bytes less per vertex, a fifth of the download. `dequantizeNormals()` in `modelLoader.ts` turns them back
  into floats as a model loads, so merging, damage and the distant version see what they did before.
  `quantized.test.ts` fails on a model built without it. A second run changes nothing.
* `src/render/aircraft/models.test.ts` parses every GLB in Node and checks the contract below.

## Joints

Parts must meet the surface that was built, not the profile's bounding box: on a round or oval
body the box corner at 0.8 of the half-width hangs 10 cm or more in the air, and from the
cockpit that gap is plain. Place anything that touches the fuselage with `skin_z(y, x)` or
`skin_x(y, z)` (the ring polygon, nose blends included), and anything that touches a wing with
`wing_surface_z()`, whose heights sit about a centimetre inside the wing. Wing panels start at
`wing_root_x()`, just inside the skin along the whole chord. A triplane's middle wing sits at
the upper longerons, and the instrument panel and floor are cut to the cross-section.
`src/render/aircraft/modelConnections.test.ts` checks every shipped GLB: no strut or wire end,
gear leg, gun or cockpit part more than 12 mm from its neighbour, and no wing root outside the skin.

## Frame

Blender: nose +Y, top +Z, right wing +X. The glTF exporter's Y-up conversion yields the body frame
directly (forward −Z, up +Y, right +X; DECISIONS.md D-004). Origin = centre of gravity (≈30% of
the mean chord behind the wing leading edge). No node has a rotation; control-surface pivots are
translations only.

## Node contract (names in the GLB)

| Node | Purpose |
|---|---|
| `Aircraft_<id>` | Root. glTF extras (→ `userData`) carry the UV metadata below and `aircraft_id`. |
| `Exterior` | All external parts. |
| `Fuselage`, `Coaming`, `Wing_{Upper,Middle,Lower,Main}_{L,R}`, `Struts`, `Wires`, `Stabilizer_{L,R}`, `Fin`, `Cowling`, `Engine`, `Firewall`, `Undercarriage`, `Wheels`, `Guns` | Static parts (damage zones are inferred from these names). |
| `Aileron_L`, `Aileron_R`, `Elevator` | Rotate about local X (hinge line). E.III has no ailerons (wing warping). |
| `Rudder` | Rotates about local Y. |
| `Propeller` | Hub pivot; spin about local Z. Children `PropBlades` (+ `RotaryEngine` on rotaries — the cylinders turn with the prop). |
| `Propeller_L`, `Propeller_R` (`PropBlades_L/_R`), `Engine_L`, `Engine_R` | Twins, instead of `Propeller`/`Engine`: engine 0 is the left (`DamageState.engines[0]`), engine 1 the right. Four-bladed on the O/400 and Gotha. |
| `Gun_<station>` (`Gun_<station>_2`…) | Pivot of a crew station's flexible guns (`CrewStation.id`: `observer`, `nose`, `dorsal`, `ventral`); separate mounts of one station get `_2`, `_3`. At rest every gun points forward (+Y); the runtime swings it (`setStationAim`) and stows the aft-facing ones. Older GLBs' `Gun_Flexible` is still read as the first station's pivot. |
| `EyePoint_<station>` | A crew station's eye: over the ring centre (0.58 m above the coaming), or `CrewStation.eye` when the data gives one. Read into `stationEyes`. |
| `Bombs` > `Bomb_<store>_<k>` | The bomb load: bomb `k` of `spec.bombs[store]`. The runtime merges each store into one mesh and draws as many as are left. |
| `Pilot` (`Pilot_Figure`), `Gunner`, `Gunner_2`, `Gunner_3` | Crew: `Gunner` is crew member 1, `Gunner_2` crew 2, `Gunner_3` crew 3 (`CrewStation.crewIndex`). `Pilot` is hidden in cockpit view, and the figure of the station the camera is at by `setStationView`. |
| `Cockpit` | `CockpitInterior`, `Gauge_RPM`, `Gauge_Alt`, `Gauge_Speed`, `Gauge_Compass`, `Gauge_Fuel` (+ `_Bezel`). Gauge discs face the pilot with UV 0..1, canvas-top = gauge-top. |
| `EyePoint` | Pilot eye (cockpit camera): over the seat (cockpit centre − 0.2 m), 0.2 m above the coaming (kept under an overhead wing), so the gauges — just under the coaming — sit in the forward view. |
| `Contact_WheelL`, `Contact_WheelR`, `Contact_Skid` | Ground contact points (wheel bottoms, skid tip). Twins use `geometry.gearContacts`; other types derive a roughly 11° tail-down ground angle. |
| `Muzzle_<i>` | Muzzle of `spec.guns[i]` (child of its station's `Gun_<station>` pivot for flexible guns). Visual positions can differ slightly from `GunMount.position`, which the sim uses for ballistics. |

Materials: `Livery_Fuselage`, `Livery_WingTop`, `Livery_WingBottom`, `Livery_Tail`, `Livery_Cowling`,
`Livery_Accent` (wheel covers, spinner) plus `Metal`, `Wood`, `Rubber`, `Pilot`, `Skin`, `Leather`,
`Glass`, `Gauge`, `Cloth`, `Fittings`, `Bomb` and `BombRacks`. The runtime replaces all of them.

**Fixed parts** (`parts.ts`): when a model loads, the parts that never move, break off or get
hidden on their own (fuselage, engine, guns, struts, wires, undercarriage, wheels, cockpit) are
baked into one mesh per material, named `Fixed_*`. That takes most single-seat biplanes from
46–49 draw calls to 30–32, and again in the shadow map. The parts themselves stay in the tree
with no render layer: bullet holes hang on them and they are still found by name. Live gauges get
their own faces back.
A new part is only baked once its name is on the list in `parts.ts`.

**Surface finishes** (`aircraftVisual.ts`): wood has a repeating grain colour map,
subtle relief and a light varnish clearcoat; leather has fine relief; fabric uses
a small repeating weave; metal uses roughness variation without added relief.
Four deterministic 128×128 linear-data textures pack relief in red and roughness
in green. They are shared across aircraft, mipmapped and anisotropically filtered.
Livery colours/insignia remain on their existing atlases; the detail maps modulate
roughness and normals rather than repainting markings. Surface work follows the
session graphics preset without changing livery colours or instrument readability:

| Preset | Surface finish |
|---|---|
| Low | Base/livery maps and wood grain; no detail roughness/bump maps or clearcoat |
| Medium | Roughness detail only; no bump maps or clearcoat |
| High / ultra | Full relief, roughness detail and wood varnish, as before; the wings' rib relief (below) |

Materials are cached by finish, never mutated when another quality loads. High/ultra
share the full finish; wood colour and detail textures are generated lazily once.
`AircraftVisualFactory` accepts an additive optional third `GraphicsQuality` argument;
the renderer defaults it to high, while flight sessions and the hangar pass it explicitly.

In a pinned Camel hangar view on Chrome/Metal/M3 Max (2400×1904 capture), 108-sample
GPU medians on the original geometry were 6.30/6.39/7.65/7.65 ms for low/medium/high/ultra.
With the refined geometry they were 6.41/6.49/7.76/7.77 ms. This isolates the surface
policy at fixed hangar resolution/lighting; it is not a whole-game preset benchmark.
Short-run p95 values ranged 10.77–15.91 ms across these samples and were variable;
no universal 60-FPS or cross-hardware guarantee is implied.

**Instruments** (`gauges.ts`): unit captions sit inside the scale, with a separate
multiplier line for RPM (`×100`) and altitude (`×1000`). Keep captions clear of
the lower endpoint numerals when checking both imperial/metric and rotary/inline
dials. The textures remain 192×192 and update at 10 Hz; ranges, conversions and
needle angles are unchanged. These are shared period-styled faces, not reproductions
of each aircraft's historical instrument panel.

The generated gauge discs and bezels share a 32-segment outline; bezel tubes retain
their four-sided cross-section. This adds 700 triangles per aircraft over the former
20-segment discs and 16×4 bezels, with no new meshes/materials/draw calls and within
the existing 12,000-triangle model budget. Inspect the real cockpit at close range
and in subdued flight lighting after regenerating the GLBs.

**Close cockpit geometry.** Pilot coamings use rounded opening turns and a stable
upright padded section (10 sides, 8 on twins); observer coamings retain 6 sides.
Shared panels gain shaped shoulders, bevelled thickness, a lower bearer and fasteners.
Fixed Vickers/Spandau guns gain stepped jackets, chamfered receivers and compact sights.
These are refinements of the existing period-styled models, not newly researched
historical panels. All 33 GLBs are regenerated without new mesh/material primitives
or changes to gauge, eye, crew or muzzle transforms. Camel: 6,988 → 7,708 triangles;
Gotha: 11,516 → 11,844, the largest model, below the unchanged 12,000 ceiling.

**Close-up detail** (2027-01-01, visuals plan step 8). Shared builders add the small parts a
player sees from the cockpit and from a few metres, to all 33 models:

| Mesh | What | Where in the generator |
|---|---|---|
| `CockpitDetail` (under `Cockpit`) | a flange round each dial's case with four round brass screw heads, an engraved name plate under the revolution counter, air speed indicator and altimeter (by nation: `FITTINGS_PLATES`), a magneto switch, fuel and pressure taps with T handles, a pulsometer on rotaries; the stick's grip (two-handed bar on German types, spade grip on British, a knob on French and American); a throttle quadrant on the left wall (two levers on rotaries: throttle and fine adjustment); pedals with toe straps; cables from pedals and column aft; shoulder and lap belts with a buckle; longerons, posts and cross-bracing wires inside the cockpit; thongs laid over the padded coaming every 8.5 cm, on the roll's own section; a framed windscreen on Allied tractor types | `build_cockpit_detail()` |
| `Guns` | Vickers: long cooling louvres; Spandau (LMG 08/15): rows of short slots; both: feed block (left), cocking handle (right); on British types an open Aldis tube 1.5 degrees under the line of aim (on the line, as pilots had it, it hid 60% of the sky round an enemy); on the others a ring on the line and a bead just under it; each on posts to the decking | `gun_mesh()`, `gun_sight()` |
| `Wires` | flying wires doubled (3 cm apart), a turnbuckle near each wire's lower end, steel sockets where interplane struts meet the spars | `wire()`, `build_struts()` |
| `RotaryDetail` (under `Propeller`, spins) | three cooling fins per cylinder, pushrods, induction pipes | `build_engine()` |
| `EngineDetail` | on the exposed Mercedes-style heads (`EXPOSED_HEADS`): valve springs, rockers, the overhead camshaft housing and its drive, plug leads | `build_engine()` |
| `GearDetail` | shock cord bound round axle at each vee, axle nuts, the skid's steel shoe | `build_gear()` |
| `PropBlades` | hub plates and six hub bolts | `_propeller()` |

`CockpitDetail`, `EngineDetail` and `GearDetail` are fixed parts (`FIXED` in `parts.ts`) and use only
materials the fixed parts already had, except `Fittings` and `Glass` (the windscreen): one or two draw
calls more per pass. `Fittings` is a small atlas the runtime paints (`fittingsMaterial()` in
`aircraftVisual.ts`, `FIT_*` in the generator): name plates in rows by nation and columns by dial (brass
with black letters; German plates black with the letters cut to the brass), over a strip of plain brass
(screw heads, the belt buckle) and plain webbing (belts, shock cord), which those faces sample from one
texel (`MB.fill`). It replaced `Cloth` in the fixed parts, so the draw calls stay as they were; the crew
figures keep `Cloth`.

**The line of aim.** The HUD puts the guns' convergence 150 m ahead of the centre of gravity and draws no
reticle in the cockpit view, so the pilot aims along the line from `EyePoint` to that point. Nothing
opaque may cross it: `aim_z(y)` gives its height, the sights are built on it, the windscreen's top stays
3 cm under it, and the Mercedes rockers are left off where it passes lower over the heads (Albatros
C.III). `aimLine.test.ts` casts a 0.15° cone of rays along it in every type whose pilot has a fixed gun,
passing only the propeller, glass and crew (the B.E.2c's and the twins' front gunners do sit in the
way, but their pilots have no fixed gun). `RotaryDetail` spins with the propeller, so it is a draw call of its own. Every mesh whose
name ends in `Detail` is left out of the distant version (`LEFT_OUT` in `distant.ts`, which
`testing/coverage.ts` shares), so its triangles don't change; `distant.test.ts` checks that. `Glass` is drawn at
opacity 0.3, so the windscreen doesn't tint the view ahead. New parts must touch what holds them (the
joints test) and stay inside what the distant version covers from outside, or the openings test fails.

**Wing fabric** (`wingRelief()` in `livery.ts`). On High and Ultra both wing materials get a
`normalMap`, a plain property of the standard material, so it needs no shader code and no triangles: the
fabric sags between the ribs (every `RIB_SPACING_M`, 0.3 m, where the painter draws the rib tapes), most
toward the trailing edge, and each rib tape stands a little proud. It is flat over the plywood leading
edge. One 1024×256 texture per type, in the wing atlas's layout, shared by its liveries; the colour map
adds a faint shade mid-bay. It takes the place of the weave's bump on the wings (the weave's roughness
stays). The tails keep the weave.

Not yet done: scalloped trailing edges in the silhouette (the relief only shades them), ribs on the tail,
inspection rings, aileron horns and cables, spoked wheels, propeller laminations, inline engines'
manifolds and radiator cores.

**Smoother where the pilot looks.** The pilot's coaming roll follows its opening after one round of
corner cutting and has 12 sides (10 before; twins keep 8); the rotary cowling's lip rolls round a quarter
circle with 40 segments (24 before); the spinner has 20 sides and rings spaced round its curve. The
instrument board and other unatlased wood use a mahogany-faced plywood (`woodTexture()`): grain along u in
slow waves, darker figure lines, pores, a change of veneer and lighter worn patches, whose mean colour the
distant version's `WOOD` follows. `Metal` is worn steel rather than flat black (a little lighter and
smoother), with filed streaks in its roughness map.

Download: all 33 GLBs were 11.3 MB on main; 18.4 MB after the first round of close-up detail; now 16.9 MB
with the second round and the normals stored as bytes (`quantize-normals.mjs`, above). Largest: the Gotha, 16,096 triangles.
Camel 7,832 → 14,140 triangles.

**Matched captures.** In `dev/hangar.html`, use
`await window.__hangar.show('sopwith_camel', 'Default', {quality: 'high',
animationTime: 0, cockpit: true, turntable: false, lookDown: 0.43})`.
Wait for gauge refresh frames before capturing. `animationTime: null` resumes the
normal animation; RPM/firing remain separate controls. `await window.__hangar.set({
quality: 'low'})` reloads the finish without losing cockpit visibility.
`materials()` reports actual assigned shader features, and `stats()` reports the
loaded quality/time. See [cockpit before/after](screenshots/cockpit-quality/camel.png)
and [low/medium surface comparison](screenshots/cockpit-quality/materials.png).


## UV atlas / canvas conventions

Canvas coordinates: u → right, v → **down** (v = 0 is the top row; textures use `flipY = false`).
Metadata keys (root `userData`) give the metres each atlas spans so insignia stay round.

* **Fuselage** (1024×512). u = 0 at the nose → 1 at the sternpost over `uv_fuselage_len` m.
  v is arc length over `uv_fuselage_perim` m: right side centred on v = 0.25, left side on 0.75
  (top seam at v ≈ 0 / 1, bottom at 0.5). The right side appears mirrored horizontally and the left
  side flipped vertically when viewed from outside — draw text with the matching flip.
* **WingTop / WingBottom** (1024×512). u = 0.5 + x / `uv_span_ref`. Two regions of chord
  `uv_chord_ref` m each: v ∈ [0, 0.5] is the *primary* surface (top of the top-most wing / bottom
  of the bottom-most wing — where national insignia go), v ∈ [0.5, 1] all other wing surfaces.
  v = region + 0.5 · (distance aft of the leading edge / chord_ref).
  `uv_top_wing_chord`, `uv_bottom_wing_chord`, `uv_bottom_wing_span` size the insignia.
* **Tail** (512×512). Top half: vertical tail, fin u ∈ [0, 0.4], rudder u ∈ [0.4, 1] (each normalised
  to its own chord, `uv_fin_chord`, `uv_rudder_chord`), v over `uv_vtail_height`. Bottom half:
  horizontal tail, u = 0.5 + x / `uv_tail_span`, v = 0.5 + 0.5 · (aft of stab LE / `uv_tail_chord`).
* **Cowling** (256×128). u around, v front → back.
* **Unatlased surfaces:** `Wood`, `Leather`, `Metal` and `Cloth` faces without
  explicit UVs use dominant-plane projection in Blender model coordinates,
  one UV unit per metre. This replaces collapsed `(0, 0)` coordinates that sampled
  only one texel. Explicit atlas/gauge UVs are preserved. Regenerate all GLBs after
  changing this generator rule; the cockpit UV regression checks nonzero mapped area.

## Runtime (`src/render/aircraft`)

```ts
import { createAircraftVisual, preloadAircraftModels, defaultLivery } from './render/aircraft';
await preloadAircraftModels(['sopwith_camel', 'fokker_dri']);
const v = await createAircraftVisual(spec, livery);   // AircraftVisualFactory + extras
scene.add(v.object);
v.update(entity, dt);            // transform, prop, surfaces, flashes, damage, gauges (10 Hz)
v.setCockpitView(true);          // hide pilot, live gauges, fainter prop disc
v.eyePoint;                      // body-frame eye for the cockpit camera
v.contactPoints;                 // {wheelL, wheelR, skid} body-frame, for ground alignment
v.aimFlexibleGun(worldPos|null); // optional: point the observer's gun
v.stationEyes;                   // Map<CrewStationId, Vector3>: body-frame eye per gun station
v.setStationAim('dorsal', dir);  // swing that station's guns along a body-frame unit vector
v.setStationView('dorsal');      // camera at that station: hide its gunner (null: none)
v.dispose();
```

* **Twins** spin both propellers from `state.engineRpm`; an engine whose
  `damage.engines[i]` reaches 1 windmills at `min(rpm, airspeed × 9)`.
* **Bombs** on the racks follow `AircraftEntity.bombs` (per store); without it, as outside a
  bombing sortie, none are drawn. Each store is one merged mesh (`setDrawRange`), so a load
  costs one draw call per store.
* Gun pitch is bounded by the station's own arcs (`gunPitchLimits`): the elevation span of
  the arcs covering the aim's azimuth, or of all of them between arcs; −0.6 … 1.45 rad for a
  station without arcs. A bomber's nose gun reaches 60° down, a ventral gun can't point up.
  Guns that face aft at rest (rear rings, the tunnel) are stowed pointing aft.
* **Gun rings follow the sim:** every update the visual reads `getStationAim(ac, station)`
  (src/sim), the direction the AI gunner or the player at that station has laid the guns,
  and swings them there. An idle station returns to its rest pose. `aimFlexibleGun` and
  `setStationAim` only apply while the sim has no aim for that station.

* Liveries are painted once per (type, livery) and cached; insignia follow `Livery.insignia`
  (iron cross patée with white border, Balkenkreuz, RFC/French/US roundels with period rudder
  stripes — blue at the post for Britain/France, red for the US), squadron band, `marking` letters,
  `pattern` (`lozenge`, `streaked`, `stripes`, `disruptive`: the French five-colour
  camouflage of 1917–18 in irregular blotches), rib tapes, grain, exhaust/castor-oil staining.
* Damage: per-zone charring, bullet-hole decals parented to the hit part, and on
  `structuralFailure` the weakest wing (or the tail) detaches and tumbles away (it's re-parented to
  the visual's parent, so add the visual to the scene, not to a transient group).
* **Distant version** (`distant.ts`): while the wingspan covers under 14 device pixels (about 600 m
  for a scout at 70° on a 1290 px tall picture), the aircraft is drawn as one mesh with a color per
  triangle, plus its propeller discs and the spotting dot, instead of about thirty meshes. It comes
  back above 16 px. The visual's root is marked `isLOD`, so three calls its `update(camera)` while it
  collects what to draw, with that frame's camera; zoom and field of view count, the picture's height
  is the one the spotting dot last saw, and the aircraft the camera sits in stays detailed. Toward the
  edge of the picture, perspective stretches what is drawn there: the size counted is the most a
  wingspan can cover at that place, `span × focal × r / z²` (`r` the distance, `z` the depth along the
  view), so an aircraft near the edge of a wide view stays detailed much farther out. Out of view it
  keeps what it has. The model
  lives under a `Detailed` group beside `DistantVersion`; a hidden group skips its matrix updates,
  and is brought up to date the moment it is shown. The shape is built once per type from the
  template, leaving out the gauges, wires, guns, crew, bombs and blades. Its material is single-sided
  (a wing's pale underside would otherwise fight its top for the same pixels), so what the detailed
  model draws on both sides (the fuselage, tail and cowling liveries, leather) goes in twice, facing
  both ways, and the coaming and cockpit tub stay to close the opening: seen from any direction, no
  sky shows where the detailed model has none (`testing/coverage.ts`). Each
  aircraft samples its colors from small copies of its livery canvases. Charring recolors a zone in
  steps of 1/16, and a lost wing or tail leaves the index as `breakApart` takes it from the model.
  `drawEverythingOnce` turns the choice off, so both versions are compiled behind the loading screen.
* Muzzle flashes fire whenever a gun's `roundsLeft` drops — no dependency on control state.
* If a GLB fails to load, `buildFallbackModel(spec)` provides a boxy stand-in with the same names.

## Bomber specifications and sources

Figures for the bombers wave (D-093, "Bomber specifications"). The mass and performance are
**loaded, with the historical bomb load aboard**; `massLoaded` includes the bombs. Where the
sources disagree the table says which one it follows.

| Type | Loaded / empty kg | Wing m² | Power | Speed | Ceiling | Climb to 3000 m | Bombs (charge) |
|---|---|---|---|---|---|---|---|
| AEG G.IV | 3630 / 2400 | 67 | 2 × 260 hp Mercedes D.IVa | 165 km/h at 1000 m | 4500 m | 27 min | 8 × P.u.W. 50 kg (23 kg) |
| Gotha G.V | 3975 / 2740 | 89.5 | 2 × 260 hp Mercedes D.IVa | 140 km/h at sea level | 4650 m | 28 min | 6 × P.u.W. 50 kg (23 kg), 4 × P.u.W. 12.5 kg (1.5 kg) |
| Handley Page O/400 | 6060 / 3856 | 153.1 | 2 × 360 hp Rolls-Royce Eagle VIII | 157 km/h at sea level | 3960 m | 40 min | 16 × 112 lb R.L. HE (16 kg), internal |
| Voisin III | 1350 / 950 | 49.7 | 130 hp Salmson M.9 | 105 km/h at sea level | 3500 m | 45 min | 1 × Obus de 155 (7 kg), 4 × Obus de 90 (1 kg) |
| Breguet 14 B2 | 1769 / 1017 | 50.2 | 300 hp Renault 12Fcx | 175 km/h at 2000 m | 5550 m | 18 min | 32 × Michelin 115 mm 8 kg (2.5 kg, estimate) |
| Airco D.H.9 | 1719 / 1070 | 40.3 | 230 hp Siddeley Puma | 182 km/h at 3000 m | 4700 m | 18.5 min | 2 × 230 lb R.A.F. HE (50 kg) |
| Airco D.H.4 (charge fixed) | as before | | | | | | 4 × 112 lb R.L. HE (16 kg, was 20) |

Sources:
* Dimensions, masses and powers: the Wikipedia articles on each type (Gotha G.V, Handley Page
  Type O, AEG G.IV, Airco DH.9, Breguet 14, Voisin III), checked against the next sources.
* **Gotha G.V:** P. M. Grosz's figures via the "aergistal" IL-2 reference pages (with Gray &
  Thetford): 3000 m in 27 min 51 s with 350 kg of bombs, ceiling 4650 m with bombs. We use
  these loaded figures; Wikipedia's 6500 m ceiling doesn't state the load.
* **AEG G.IV:** an Allied test of a captured aircraft (Skytamer): 9,000 ft in 23.4 min.
* **O/400:** ceiling 13,000 ft from C. H. Barnes, *Handley Page Aircraft since 1907*; 10,000 ft
  in 40 min (aeropedia.com.au). Lists disagree on the ceiling; we follow Barnes.
* **Breguet 14 B2:** S.T.Aé. figures via the aergistal pages and *Windsock*: ceiling 5550 m with
  256 kg of bombs; 3000 m in 12 min without bombs. The 18 min loaded climb is our estimate.
* **Voisin III:** no loaded climb figure found. 3000 m is near its ceiling; the 45 min is an
  estimate. 52 min (our first guess) fails calibration: matching both it and the 3500 m
  ceiling needs a power lapse beyond the calibrator's 0.55 bound (D-093, "Bomber specifications").
* **Bombs:** Imperial War Museum descriptions of the P.u.W. bombs (the 50 kg is 46% explosive,
  1.70 × 0.18 m; the 12.5 kg 12%, 0.75 × 0.09 m); the Great War Aviation Society bomb table and
  the RFC/RAF "Details of Aerial Bombs" manual (the 112 lb R.L. carries 35 lb of amatol, the
  230 lb 110 lb); the Pages 14-18 forum for the French shell-bombs (Obus de 90 11.2 kg, Obus de
  155 40 kg with a 7.12 kg charge).

## Gotchas (Blender 5.2 headless, learned building this pipeline)

* **Long renders:** run `render_art.sh` / `build_models.py --preview` as a background job and wait
  for its completion notification — never `sleep`-poll. Finals (1920×1080, 160 samples) take
  ~5–15 min per scene on an M3 Max; iterate at `--res 960 --samples 48` (~1 min).
* **Mix node sockets:** `ShaderNodeMix` has float, vector and colour sockets that share names, so
  `inputs['A']` is the *float* A. For `data_type = 'RGBA'` use `inputs[0]` (factor), `inputs[6]`/`[7]`
  (A/B colour) and `outputs[2]` (result colour).
* **Physical sky** (`MULTIPLE_SCATTERING`): at background strength 1 the sun is ~4 stops too hot;
  use ≈0.07. It renders black below the horizon — `sky_world(ground_color=…)` fades to haze there.
  `sun_rotation` ≈ azimuth measured from +Y (camera-forward in these scenes), positive toward +X;
  `sun_direction` does not update in background mode, so render a quick equirectangular pano to
  check sun placement.
* **View transform:** AgX Punchy pushes saturated reds to orange at golden hour; outdoor scenes use
  `Khronos PBR Neutral`.
* **EEVEE engine id** is `BLENDER_EEVEE`. `World.use_nodes` is deprecated (still works).
* **Normals:** loft code must end with `bmesh.ops.recalc_face_normals` for closed parts; Blender
  previews hide inverted normals because they draw back faces.
* **Keyframes for prop motion blur:** set `preferences.edit.keyframe_new_interpolation_type =
  'LINEAR'` before `keyframe_insert` (5.x layered actions make editing fcurves awkward).
* **ImageMagick:** `montage`/`-annotate` need an explicit `-font` path on this Mac; contact sheets
  use `+append`/`-append` with `/System/Library/Fonts/Supplemental/Arial.ttf`.
