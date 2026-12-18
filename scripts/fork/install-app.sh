#!/bin/bash
# Installs one approved fork build on THIS Mac, or leaves the previous one in place.
# Usage: install-app.sh <path to new .app> <expected version> <sha>
# Run detached (tmux or ssh): it quits T3 Code, which may be the process that started it.
#
# Steps: quit the app (never force), snapshot the database (APFS clone, instant), keep the old app
# in ~/.t3/fork/prev, put the new one in /Applications, relaunch, and wait until the server reports
# the new version. Any failure puts the old app and the snapshot back.
set -uo pipefail

NEW_APP="$1"
VERSION="$2"
SHA="$3"
APP_NAME="T3 Code (Nightly)"
APP="/Applications/$APP_NAME.app"
FORK="$HOME/.t3/fork"
USERDATA="$HOME/.t3/userdata"
PREV="$FORK/prev/$APP_NAME.app"
SNAP="$FORK/snapshots/$(date +%Y%m%d-%H%M%S)"

log() { echo "[install $(date +%H:%M:%S)] $*"; }
fail() { log "FAILED: $*"; exit 1; }

[[ -d "$NEW_APP" ]] || fail "no build at $NEW_APP"

app_running() { pgrep -f "/Applications/$APP_NAME.app/Contents/MacOS/" >/dev/null; }

quit_app() {
  app_running || return 0
  osascript -e "quit app \"$APP_NAME\"" >/dev/null 2>&1
  for _ in $(seq 1 60); do
    app_running || return 0
    sleep 1
  done
  return 1
}

# Server writes its version here on start; a match means the new build is up.
wait_for_version() {
  for _ in $(seq 1 120); do
    if /usr/bin/python3 - "$USERDATA/server-runtime.json" "$1" <<'PY' 2>/dev/null; then return 0; fi
import json, os, sys
d = json.load(open(sys.argv[1]))
os.kill(d["pid"], 0)
sys.exit(0 if d["serverVersion"] == sys.argv[2] else 1)
PY
    sleep 1
  done
  return 1
}

log "installing $VERSION ($SHA)"
quit_app || fail "T3 Code did not quit within 60s; nothing changed"

mkdir -p "$SNAP" "$FORK/prev"
for f in "$USERDATA"/statev2.sqlite*; do cp -c "$f" "$SNAP/" || fail "database snapshot failed; nothing changed"; done
log "database snapshot in $SNAP"
# Keep the three newest snapshots.
ls -1dt "$FORK"/snapshots/*/ 2>/dev/null | tail -n +4 | xargs -I{} rm -rf {}

rm -rf "$PREV"
[[ -d "$APP" ]] && mv "$APP" "$PREV"
ditto "$NEW_APP" "$APP" || { mv "$PREV" "$APP"; fail "copy failed; previous app restored"; }
xattr -dr com.apple.quarantine "$APP" 2>/dev/null

open -a "$APP"
if wait_for_version "$VERSION"; then
  printf '{"sha":"%s","version":"%s","at":"%s"}\n' "$SHA" "$VERSION" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$FORK/installed.json"
  log "ok: $VERSION is running"
  exit 0
fi

log "new build did not report $VERSION within 120s; rolling back"
quit_app
rm -rf "$APP"
mv "$PREV" "$APP"
rm -f "$USERDATA"/statev2.sqlite*
cp -c "$SNAP"/statev2.sqlite* "$USERDATA/"
open -a "$APP"
fail "rolled back to the previous app and database"
