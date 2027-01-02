# Red Baron II: Reloaded — agent instructions

Modern browser rebuild of Dynamix's Red Baron II (1997). **Orient before planning
or continuing work:** run `git fetch` and `git status -sb`, read `docs/STATUS.md` (Now and
Next), then `docs/ARCHITECTURE.md`, your module's doc and the relevant `DECISIONS.md`
entries. STATUS is a plan, not proof: confirm a claim in git or CI before relying on it.

Shared project policy lives here. `CLAUDE.md` contains only an import of this file.

## Harness reference (read on demand)
- Before background jobs/services, browser QA or isolated-agent work, read only the active
  harness's section in `docs/HARNESSES.md`.
- When changing or diagnosing instruction discovery/imports, read Context discovery in
  `docs/HARNESSES.md` and verify fresh-session loading as described there.

## Shared rules
- TypeScript strict. Three.js r188. No new runtime dependencies without a DECISIONS.md entry.
  Install deps with `sfw pnpm install` / `sfw pnpm add` (Socket Firewall).
- Contracts in `src/core/` are shared. Don't change them casually; if you must, keep changes
  additive (new optional fields / new union members) and note it in your final report.
- Stay inside the directories your task owns. Coordinate missing dependencies through the
  integration owner using `src/core/interfaces.ts`. Temporary scaffolding may support
  development, but a task delivering behaviour is not complete while that behaviour depends
  on an unfinished stub. Name outstanding dependencies at handoff; the integration owner
  must replace scaffolding and verify the integrated path. Isolated test doubles are different.
- Pure-logic modules (`sim`, `ai`, `world`, `campaign`) must not import `three` scene/renderer
  code — only `three` math classes (Vector3, Quaternion, Matrix4, Euler, MathUtils). `pnpm lint`
  checks this, and that they import nothing from `render`, `audio`, `ui` or `game`.
- Tests: Vitest, co-located as `*.test.ts`. `pnpm test`, `pnpm typecheck`, `pnpm lint` and
  `pnpm format:check` must pass before commit. `pnpm format` fixes the layout.
  While editing, run `pnpm test:fast` (seconds: no simulated flights or tool tests); save the full `pnpm test` for each commit.
  DOM behaviour in `src/ui` (focus, Tab order, layout-based visibility, keyboard events) goes in
  `*.dom.test.ts`, which runs in headless installed Chrome (Vitest browser mode, D-120). It is
  not GPU work. GitHub draws them in software, without WebGPU: after changing a test that draws,
  run `pnpm test:software [paths]` too. Failure screenshots land in the ignored `.vitest/`.
  This pnpm rejects `-s`: use the plain forms (`pnpm typecheck`, `pnpm test`,
  `pnpm exec vitest run <paths>`).
- **Commit before you call work done.** Run `git status` before reporting a task complete,
  finished or ready to merge, and commit your task's changes on its branch. Stage only your
  changes; leave unrelated work untouched. Name anything intentionally uncommitted and why.
  A committed branch is a handoff, not a claim that the change is merged or deployed.
- **Use logically grouped [Conventional Commits](https://www.conventionalcommits.org).**
  Format: `type(scope): summary`, imperative mood, under about 72 characters, and a body
  when the reason isn't obvious.
  - Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`.
  - Scope: the module (`ai`, `sim`, `world`, `render`, `audio`, `campaign`, `ui`, `game`,
    `data`, `core`, `tools`), omitted for changes that span modules.
  - Examples: `fix(ai): pursuer loses sight inside dense cloud`,
    `docs(status): wave 9 dispositions`.
  - One logical change per commit: code, its tests and its docs go together, and unrelated
    changes go in separate commits. Don't mix a refactor with a behaviour change.
  - Never force-push; never rewrite others' commits.
  - Lead merge commits keep the `Merge <branch>: <summary>` form. History before wave 9
    predates this rule.
- Record significant decisions in `DECISIONS.md`. Agents append `D-XXX` entries and never
  renumber, even after merging main; only the integration owner assigns the next free
  number when merging to main (FRICTION F-59).
- End every final report with a **Friction** section: what slowed you down, including
  missing tools, wrong or missing instructions, confusing structure, and flaky commands.
  Give each item a suggested fix. Write "none" if there was none. The lead logs each item
  in `docs/FRICTION.md` with a disposition. Before starting, skim its Open table for items
  touching your module.
- Run Python via `uv run python`, never bare `python3`. Use `trash` instead of `rm` for
  user-authored files.

## Work in progress
- **Own one branch and worktree per editing session** (Claude Code, omp or a subagent),
  outside the main checkout, which belongs to the human and the integration owner.
  Modify only your own workspace.
- **Only the integration owner merges or pushes `main`,** within the user's authorization:
  a push to `main` that can change the game deploys the public site. Without a named owner, finish on your branch.
  GitHub refuses a change to `main` until the `build` check has passed on it, so use a pull request (D-134).
  A merge of only docs, tests or `tools/` normally publishes nothing (D-140); the deploy job's summary says which, and
  without a deploy there is nothing to check live. So correct a wrong doc now rather than leaving it for the next change.
- **Keep work in progress small:** at most one candidate per track waiting for integration;
  integrate it before starting the next on that track.
- **Prove before review:** workers run focused tests in their own worktree; review a frozen,
  exercised commit, at most three rounds. The integration owner runs the full gate once after
  merging, and schedules GPU/e2e work one job at a time.
- **Hand off** the branch and commit, changed scope, verification and open dependencies.
  The parent integrates and verifies a child's commits; a child's report is not proof.
- **Record evidence once,** in the merge commit or PR body. STATUS holds only Now and Next.
- **Checkpoint** every 20–30 minutes of autonomous work: what landed, what was proved, the
  blocker, the next action. If nothing landed or was proved, change the approach.
- **Preserve worktrees.** Before removing one, check its uncommitted work, merge status and
  unpushed commits, and get the user's approval.
  `pnpm exec node tools/dev/worktrees.mjs` (`--json`) lists every worktree's state and the
  ones that look safe to remove; it never removes anything.

## Shared execution and browser QA
- **Managed jobs:** start long finite commands as harness-tracked background jobs. Do other
  work meanwhile; use the harness's blocking wait when the result is needed and nothing else
  is actionable. Observe completion before reporting results. Do not poll with `sleep`.
  Stop temporary services you started before handoff, or explicitly hand over their ownership.
- **Dedicated tools:** use the harness's file/edit/search tools rather than shell equivalents
  for source changes. Prefer one plain command per shell call and an explicit working directory.
- **Server isolation:** human play keeps port 5173; automation uses an explicit strict port.
  From the owning worktree, run `RB2R_REPORTS_DIR=tools/dev/scratch/<task>/flight-reports pnpm dev --port <port> --strictPort`.
  Pass the same port to replay/screenshot tools instead of relying on their 5173 default.
  Vite refuses a second dev server in one checkout, whatever its port, unless it gets `--bypass-lock`.
  For e2e, choose a free `E2E_PORT`; retain `--strictPort` and `reuseExistingServer: false`
  in `playwright.config.ts`. Never silently reuse a server from another checkout.
- **Output isolation:** keep scratch/output within the owning workspace and task subdirectory.
  Set `RB2R_REPORTS_DIR` for agent dev servers so scripted flights cannot enter the human's
  `playtests/inbox/`. Playwright already directs its reports into `test-results/flight-reports`.
- **GPU scheduling:** coordinate full e2e runs and GPU-heavy browser/render jobs through the
  integration owner; run them one at a time on the machine. Without an owner, arrange an
  exclusive slot before starting. Different ports do not isolate the GPU or a real gamepad.
- **Headless by default:** routine browser QA uses a dedicated automation browser/profile,
  leaving the user's browser and desktop input untouched. Keep screenshot-based visual proof.
  A visible-browser exception needs advance notice and an agreed hands-off window; close it
  afterward. Headless shares the GPU, so the GPU scheduling rule still applies.
- **Browser evidence:** exercise the actual game from the owning server and inspect screenshots,
  not just DOM assertions. Respect the active harness's browser policy and linked reference.
  Check the actual browser/GPU configuration before interpreting visual or performance results;
  the existing Playwright configuration records the Chrome/Metal setup and software fallback.
  Existing Playwright suites remain the reproducible regression checks.
- **Wait for the game, not the clock.** A fixed wait fails on a slow machine. Use the helpers in
  `tools/playtest/browser-automation.mjs`: `waitFrames` after input (it is read once a frame),
  `waitFlightTime` or `waitDefenseTime` for something the sim does, and `waitAnimations` before a
  screenshot. Specs also have `tapPad` and `focusOn` (`tests/e2e/fixtures.ts`), and tool tests have
  `tools/dev/eventually.mjs`. Use real time only for sound or for measuring speed.
- Stub `navigator.getGamepads` before the app starts in automated flights so a connected
  controller cannot drive the run (see `tests/e2e/crew.spec.ts`).
- Playwright wipes `test-results/` on every run. Copy screenshots worth keeping to your
  `tools/dev/scratch/<task>/` before another run (F-62).
- **Don't edit `src/` while an e2e run uses that workspace.** Vite hot-reloads the page under
  test and produces false failures (F-40).
- **A red full e2e run under load isn't proof of a bug.** Stop competing GPU work, run the
  failing specs alone, then compare with a baseline worktree at the previous commit before
  blaming your change (F-20). Do not run paired GPU-heavy baselines concurrently.

## Shared workflow lessons
- **New worktrees have no `node_modules`.** Run `sfw pnpm install` before tests, the
  typecheck or the dev server.
- **Node is pinned to the current LTS** by `package.json` `devEngines.runtime`, and CI uses
  the same version. pnpm scripts and `pnpm exec node …` run it; a bare `node` may differ, and
  V8 releases can shift deterministic sim results by an ulp (D-117). Run repo tools as
  `pnpm exec node tools/dev/<tool>.mjs`. Move to each new LTS in its own commit.
- **Prove each commit of a series on its own** with
  `pnpm exec node tools/dev/checkcommits.mjs main..HEAD` (install, typecheck, `pnpm test`
  per commit in a scratch worktree; exit 0 only if all pass). Don't hand-roll the loop.
- **Prove a new test fails first** with
  `pnpm exec node tools/dev/prefix-check.mjs <test…> -- <source…>`: your test files run
  against HEAD's sources in a scratch worktree. Exit 0 = red at HEAD, 1 = passes there,
  2 = inconclusive (a test file failed to load) or setup error. Don't swap files by hand.
  A test of a brand-new module always reports 2, because HEAD has nothing to import; prove
  it red by reverting the call site in a scratch copy, or with a failing spec.
- **A/B with `pnpm exec node tools/dev/ab.mjs`** (career, quick, fairness; `--flag`, `--base <ref>`).
  For file-based readiness, `pnpm exec node tools/dev/waitfor.mjs <file> <regex> …` is the portable
  blocking helper. Don't hand-launch paired soaks or write sleep loops. Quote a difference
  only when the tool says "differs" (docs/ai.md "Tests").
- **Don't pin exact sim figures in tests.** A merge elsewhere (placement, weather,
  perception) shifts them. Compare with an independent count, or assert a range, unless the
  test is about determinism. Read aircraft and bomb figures from the spec rather than
  copying them into a test: a data change then can't leave a stale copy that still passes
  (F-77).
- **Scratch scripts that import project packages** (Playwright, three) go in the git-ignored
  `tools/dev/scratch/<task>/`, not the session scratchpad: Node resolves packages only from
  inside the repo (F-48). Vitest collects only `src/**/*.test.ts`, so a scratch test needs
  its own config (`pnpm exec vitest run --config tools/dev/scratch/<task>/vitest.config.ts`).
- **Doc links are tested.** `pnpm test` fails on a broken relative Markdown link or anchor
  (`tools/dev/mdlinks.mjs`, F-124). After moving or renaming a doc section, run
  `pnpm exec node tools/dev/mdlinks.mjs` and fix what it lists.
- **Back up a branch before a rebase with a tag,** not another branch: `rebase.updateRefs`
  moves branches along with the rewrite (F-50).
- **Playtest reports:** human flights are saved to `playtests/inbox/`, which is git-ignored,
  so fresh worktrees do not contain them. Read a cited human report through the main checkout's
  absolute path. Move it to tracked `playtests/reports/` only when your change cites it (D-084).
- **Test helpers:** never import from a `*.test.ts` file, because Vitest registers its tests
  again in the importing file. Shared fixtures go in a `testing/` module, like
  `src/game/testing/`. Vitest can swallow `console.log` in tests, so print soak output
  with `process.stdout.write`.
  In `*.dom.test.ts` nothing printed reaches the terminal: show a figure with a failing
  `expect.soft` while you work. Put `-u` after the test paths, since `vitest run -u <path>` takes
  the path as the option's value and runs every test.
- **After `git mv`, stage only the new path.** A `git add` that names a path already moved
  can fail the whole call and stage nothing. Check `git show --stat HEAD` after committing.
- **No `@types/node`:** Node-only tests declare what they need locally (e.g.
  `src/render/aircraft/node-shim.d.ts`); `node --experimental-strip-types` runs `tools/*.ts`
  but can't resolve extensionless relative imports, so exporters only import leaf data files.
- **three r188:** `PCFSoftShadowMap` is gone (use `PCFShadowMap`); buffer usage constant is
  `DynamicDrawUsage`; avoid `InstancedMesh` with a growing `count` for decals (WebGL draw errors) —
  merged per-part geometry with `setDrawRange` works.
- **Verify visuals in-engine, not only in Blender.** EEVEE previews render back faces, so inverted
  normals looked fine there but made wings see-through in three.js. Screenshot the real runtime.
- Blender/Cycles specifics live in `docs/models.md` → "Gotchas".
