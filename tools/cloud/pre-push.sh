#!/bin/bash
# Git pre-push hook, installed only in cloud sessions by session-start.sh.
# stdin: <local ref> <local sha> <remote ref> <remote sha>, one line per ref.
while read -r _ _ remote_ref _; do
  if [ "$remote_ref" = "refs/heads/main" ]; then
    echo "Blocked: cloud sessions don't push main (it deploys the site). Push a task branch and open a pull request." >&2
    exit 1
  fi
done
exit 0
