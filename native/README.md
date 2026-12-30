# Red Baron II in Blood

Start here to continue the Blood port. The plan, its phases and the owner's open decisions are in
[docs/BLOOD-REWRITE.md](../docs/BLOOD-REWRITE.md); this file covers how to run what exists, what
to do next, and what the trial taught us.

**State:** a trial, not the port. The flight model runs in Blood and matches the TypeScript to
the last bit. A second program loads the game's aircraft models and draws them. Nothing opens a
window yet, nothing has run on a Mac, and the web game doesn't use any of this.

| Path | What it is |
|---|---|
| `workspace.blood` | The members and the pinned Blood version |
| `trial/flight/` | `atmosphere`, `coefficients` and `flightModel` from `src/sim`, plus a `main` that reads cases as JSON and writes raw `f64` traces |
| `trial/math/` | Blood's math functions as a WebAssembly module, so the TypeScript can use the same ones |
| `trial/compare.mjs` | Flies 198 flights in both versions and compares every sampled value |
| `trial/gpu/` | Reads a GLB and draws it off screen through `wgpu-native` |

## Set up

You need Node and `pnpm install` as usual, Clang 16 or newer, and `wasm-ld` (`lld` on Linux,
`brew install lld` on a Mac). A cloud session already has them.

Install Blood on a Mac with the command in
[its README](https://github.com/anomalyco/blood#get-started). Cloud sessions can't reach that
site, so download the release from GitHub instead:

```sh
v=0.0.27; a=blood-$v-linux-x86_64.tar.gz
mkdir -p ~/.local/blood && cd ~/.local/blood
curl -fsSLO https://github.com/anomalyco/blood/releases/download/v$v/$a
curl -fsSLO https://github.com/anomalyco/blood/releases/download/v$v/SHA256SUMS.txt
grep "  $a\$" SHA256SUMS.txt | sha256sum -c - && tar -xzf $a && rm $a
export PATH=$HOME/.local/blood:$PATH
```

If you have another version, run `blood toolchain install 0.0.27`. Commands inside `native/` then
switch to it by themselves.

**Read Blood's own instructions for the pinned version before writing any:** `share/skill/SKILL.md`
in the installed folder, then `blood guide`. The language is newer than any model's training data
and changes weekly, so don't write it from memory.

## Check it works

From the repository root:

```sh
pnpm exec node native/trial/compare.mjs --builds        # about 25 s
pnpm exec node native/trial/compare.mjs --plant-error   # about 20 s
```

The first must print `Blood's math: 0 values differ` and `PASS`, and on Linux the trace hash must
be the recorded one. The second breaks a copy of the port by one part in a million and must
report that it noticed. Exit codes: 0 passed, 1 differs, 2 couldn't run.

To draw an aircraft on Linux:

```sh
cd native && blood build gfx.main -o ../tools/dev/scratch/blood-trial/gfx   # fetches wgpu-native
export LD_LIBRARY_PATH=$(ls -d ~/.cache/blood/v1/pkgs/native/95a4d90c*/lib)
# Cloud only, no GPU there: use the software one that comes with Playwright's Chromium.
export VK_ICD_FILENAMES=$(ls /opt/pw-browsers/chromium_headless_shell-*/*/vk_swiftshader_icd.json)
../tools/dev/scratch/blood-trial/gfx ../public/models/fokker_dri.glb ../tools/dev/scratch/blood-trial/dri.png
```

On a Mac the manifest is written but untested. The program expects `libwgpu_native.dylib` in a
`lib/` folder beside it.

## What to do next

Check the owner has approved Phase 0 first: see "Blocked on the owner" in
[STATUS](../docs/STATUS.md).

**Phase 0 needs the owner's Mac,** so run it in a local session there, in this order:

1. `compare.mjs --builds` on Apple Silicon. The same trace hash as on Linux is the first go or
   no-go. If it differs, stop and find the first differing value before anything else.
2. `gpu/` on the real GPU.
3. A new package, `trial/window/`: an SDL3 window with a `wgpu-native` surface, then mouse
   capture, the stick, the pad and a sound stream. On macOS, SDL's Metal view gives the layer that
   `WGPUSurfaceSourceMetalLayer` wants. SDL publishes its Mac build as a `.dmg`, which Blood's
   `archives` can't fetch, so use Homebrew's SDL3 for the proof and settle packaging later.
4. The Options screen through Blood's `ui`. Start from `pkg/ui/web/surface.blood` in the Blood
   repository: it lays out a frame without a window and hands over its shapes and text.
5. Record both C libraries in `DECISIONS.md`, and the results in the plan.

**Phase 1 needs no Mac.** Once Phase 0 passes, a cloud session can turn `compare.mjs` into the
general exporter and comparer, and add the CI job.

Before starting `campaign` in Phase 2, check that open changes to mission generation have merged
(#21 when this was written). Porting a moving target costs the work twice.

## What the trial taught us

### Matching to the last bit

- **Share the math functions.** V8 and Blood differ in the last bit for 1 in 200 to 1 in 3 calls,
  depending on the function. The TypeScript has to run on Blood's, through `trial/math`.
- **A new Blood version can change them.** 0.0.27 rewrote `tanh`, `sinh` and `cosh`. Rebuild
  `trial/math` together with the port and the match returns, but the recorded hash changes.
- **`**` isn't `Math.pow`.** Replacing `Math.pow` doesn't affect it. Port `x ** 2` as `x * x`.
- **`Math.hypot` with three arguments has no shared definition yet.** `compare.mjs` stops if it
  meets one. `src/world/terrain.ts`, `src/world/clouds.ts` and `src/sim/combat.ts` each have one.
- **Don't use Blood's `math` package in the simulation.** Its vector length scales by the largest
  component first, which gives different last bits. `flight/v3.blood` follows three.js.
- **Watch for state created on first use.** `getSimInternal` reads the throttle the first time it
  is called, so calling it one line later changes a flight.
- **`Math.max` and `Math.min`** are `maximum` and `minimum` in Blood, not `max` and `min`.

### Writing Blood

- `let` is already mutable, and there are no module-level variables. A `WeakMap` cache becomes a
  field.
- A number literal can lack a type: `let cl_max: f64 = …` was needed before `cl_max += 0.12`.
- `catch` must name every failure. `_ =>` compiles, but `blood lint` objects unless it reports.
- `str` can't be passed to C. Pass `[u8]`, for example `std.bytes.of_str(text)`.
- C symbols and `@export` names must be listed under `ffi.symbols` in `package.blood`. Libraries
  for WebAssembly need an `@export` that is also the package's `entry`.
- Find existing functions with `blood map --sig 'std.*name*'` and `blood pkg search word`.
- Finish with `blood check` and `blood lint`. The lint advice about large copied structs in
  `flight/` is known: the real port should hold `Coeff` once per aircraft type instead.

### What the trial leaves out

Flat ground at a fixed height, no water landing cases, one shared engine-damage value for
multi-engine aircraft, and nothing outside the flight model: no guns, collisions, AI or missions.
