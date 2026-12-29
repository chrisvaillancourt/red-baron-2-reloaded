# Cloud sessions

Rules for Claude Code cloud sessions (`claude --cloud`, claude.ai/code).
`tools/cloud/session-start.sh` prepares the VM and prints this file into the session. It does
nothing on a local machine. `AGENTS.md` still applies; where the two differ, this file wins.

## Delivery
- Work on a task branch and open a pull request against `main`. Never push or merge `main`:
  every push deploys the public site. A pre-push hook refuses it; don't bypass the hook.
- `gh pr` and `gh issue` fail here because the proxy blocks GraphQL. Use the built-in GitHub
  tools or `gh api repos/{owner}/{repo}/pulls`.
- No AI attribution in commits or PR text: no `Co-Authored-By`, "Generated with" or session link.
- Never change Git auth, remotes or signing. If a push fails, stop and report it.
- For substantive code, get one review from a fresh subagent before opening the PR. Fix the
  blockers and list the rest in the PR. Two fix rounds at most.

## Environment
- Dependencies are installed with `pnpm install --frozen-lockfile`, as in CI. `sfw` is not set
  up here, so don't add or upgrade dependencies; name what you need in the PR.
- There is no GPU, gamepad or `playtests/inbox/`. `E2E_SWIFTSHADER=1` is set, so Playwright
  renders in software. Measured 2026-12-29 at 1280×720: menus and briefing work normally; a
  flight takes 18–25 s to load and runs at about 1 fps on High and 2 fps on Low.
- So check menus and still pictures of a flight here. Leave the full e2e suite, frame times,
  stutter and control feel to the Mac, and list them in the PR.

## Working
- Verify before claiming done, and report what you ran. Reproduce a bug before fixing it.
- New behavior starts with a test that fails for the intended reason.
- Never print environment variables or secrets.
- Write the final message for someone who hasn't read the transcript: what this was for, where
  it stands, and what is needed from them.
