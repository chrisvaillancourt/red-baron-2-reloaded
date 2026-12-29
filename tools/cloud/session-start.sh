#!/bin/bash
# Prepares a Claude Code cloud session (docs/CLOUD.md). Does nothing on a local machine.
# Whatever this prints to stdout becomes session context, so setup output goes to a log.
[ "$CLAUDE_CODE_REMOTE" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 0
log=/tmp/rb2r-session-start.log
problems=()

# Playwright's "chrome" channel looks only here; the VM's Chrome is at $CHROME_PATH.
chrome=/opt/google/chrome/chrome
if [ ! -x "$chrome" ]; then
  { mkdir -p "$(dirname "$chrome")" && ln -sf "${CHROME_PATH:-/usr/bin/google-chrome}" "$chrome"; } >>"$log" 2>&1
  [ -x "$chrome" ] || problems+=("Chrome is not at $chrome, so *.dom.test.ts and Playwright will fail.")
fi

# No GPU: Playwright tools render in software.
[ -n "$CLAUDE_ENV_FILE" ] && echo 'export E2E_SWIFTSHADER=1' >>"$CLAUDE_ENV_FILE"

# Pushing main deploys the public site. Cloud work goes through a pull request.
hook="$(git rev-parse --git-path hooks)/pre-push"
mkdir -p "$(dirname "$hook")"
cp tools/cloud/pre-push.sh "$hook" && chmod +x "$hook" \
  || problems+=("The pre-push guard is not installed. Do not push main.")

# Plain pnpm with the frozen lockfile, as in CI.
pnpm install --frozen-lockfile >>"$log" 2>&1 \
  || problems+=("pnpm install failed; see $log.")

cat docs/CLOUD.md
if [ ${#problems[@]} -gt 0 ]; then
  printf '\nSession setup problems:\n'
  printf -- '- %s\n' "${problems[@]}"
fi
exit 0
