#!/bin/bash
# One scheduled run: update the code, check, save what was seen, and open an issue if something changed.
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/bin:/bin"
cd "$(dirname "$0")/.."

lock=".git/unannounced.lock"
if ! mkdir "$lock" 2>/dev/null; then
  # A crash or restart can leave the lock behind. No run lasts an hour.
  [ -n "$(find "$lock" -maxdepth 0 -mmin +60)" ] || { echo "Another run is in progress."; exit 0; }
fi
trap 'rmdir "$lock"' EXIT

echo "== $(date -u +%FT%TZ)"
git pull --rebase --quiet origin main
digest="digests/$(date -u +%Y-%m-%dT%H%M).md"
status=0
bun src/cli.ts check --digest "$digest" || status=$?

git add state
if [ -f "$digest" ]; then git add "$digest"; fi
if ! git diff --cached --quiet; then git commit --quiet -m "Record check"; fi
git push --quiet origin HEAD:main

# The digest is already saved, so a failure from here on loses nothing.
if [ -f "$digest" ]; then
  gh issue create --title "Unannounced features, $(date +%F)" --body-file "$digest"
fi
if [ "$status" -ne 0 ]; then
  title="Some sites cannot be read"
  if [ "$(gh issue list --state open --search "\"$title\" in:title" --json number --jq length)" = 0 ]; then
    gh issue create --title "$title" --body "The last four checks or more failed for at least one company. See \`state/failures.json\` and \`~/Library/Logs/unannounced.log\`."
  fi
fi
exit "$status"
