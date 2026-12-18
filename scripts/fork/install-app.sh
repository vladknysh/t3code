#!/bin/bash
# Installs one approved fork build ("T3 Code Fork") on THIS Mac, beside the stock T3 Code app, or
# leaves the previous fork build in place.
# Usage: install-app.sh <path to new .app> <expected version> <sha>
# Run detached (tmux or ssh): it quits T3 Code Fork, which may be the process that started it.
#
# The fork lives apart from stock: /Applications/T3 Code Fork.app (bundle id
# com.t3tools.t3code.fork) with its home in ~/.t3-fork. This script refuses any other bundle id and
# any path in the stock app's ~/.t3, and never quits, moves or writes the stock app or its data.
#
# Steps: quit the fork (never force), snapshot its database (APFS clone, instant), keep the old
# fork app in ~/.t3-fork/fork/prev, put the new one in /Applications, relaunch, and wait until its
# server reports the new version. Any failure puts the old app and the snapshot back.
# First install: seeds ~/.t3-fork/userdata with a read-only copy of the stock database and settings.
set -uo pipefail

NEW_APP="$1"
VERSION="$2"
SHA="$3"
BUNDLE_ID="com.t3tools.t3code.fork"
APP_NAME="T3 Code Fork"
APP="/Applications/$APP_NAME.app"
T3_HOME="$HOME/.t3-fork"
FORK="$T3_HOME/fork"
USERDATA="$T3_HOME/userdata"
STOCK_USERDATA="$HOME/.t3/userdata"
PREV="$FORK/prev/$APP_NAME.app"
SNAP="$FORK/snapshots/$(date +%Y%m%d-%H%M%S)"

log() { echo "[install $(date +%H:%M:%S)] $*"; }
fail() { log "FAILED: $*"; exit 1; }

# Guards: only ever the fork's bundle, the fork's app path and the fork's home.
[[ -d "$NEW_APP" ]] || fail "no build at $NEW_APP"
new_id=$(/usr/libexec/PlistBuddy -c "Print CFBundleIdentifier" "$NEW_APP/Contents/Info.plist" 2>/dev/null)
[[ "$new_id" == "$BUNDLE_ID" ]] || fail "refusing bundle id '$new_id': only $BUNDLE_ID installs here"
for p in "$APP" "$T3_HOME" "$USERDATA" "$PREV"; do
  case "$p" in "$HOME/.t3" | "$HOME/.t3/"*) fail "refusing a path in the stock ~/.t3: $p" ;; esac
done
if [[ -d "$APP" ]]; then
  cur_id=$(/usr/libexec/PlistBuddy -c "Print CFBundleIdentifier" "$APP/Contents/Info.plist" 2>/dev/null)
  [[ "$cur_id" == "$BUNDLE_ID" ]] || fail "$APP is '$cur_id', not the fork; nothing changed"
fi

app_running() { pgrep -f "/Applications/$APP_NAME.app/Contents/MacOS/" >/dev/null; }

quit_app() {
  app_running || return 0
  osascript -e "quit app id \"$BUNDLE_ID\"" >/dev/null 2>&1
  for _ in $(seq 1 60); do
    app_running || return 0
    sleep 1
  done
  return 1
}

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

# Copies (never links) the stock database and preferences once, read-only on the stock side.
# Machine identity, secrets and sign-in stay behind, so the fork is a new environment.
seed_from_stock() {
  [[ -f "$USERDATA/statev2.sqlite" ]] && return 0
  [[ -f "$STOCK_USERDATA/statev2.sqlite" ]] || { log "no stock database to seed from; starting empty"; return 0; }
  mkdir -p "$USERDATA"
  sqlite3 -readonly "$STOCK_USERDATA/statev2.sqlite" "VACUUM INTO '$USERDATA/statev2.sqlite'" ||
    fail "could not copy the stock database; nothing changed"
  for f in settings.json keybindings.json; do
    [[ -f "$STOCK_USERDATA/$f" ]] && cp "$STOCK_USERDATA/$f" "$USERDATA/$f"
  done
  # The copy holds the stock app's running turns. With restart continuation on, the fork would
  # resume each one on the same provider session, so two agents would act on one thread.
  /usr/bin/python3 - "$USERDATA/settings.json" <<'PY' || fail "could not turn off restart continuation in the copy"
import json, os, sys
p = sys.argv[1]
s = json.load(open(p)) if os.path.exists(p) else {}
s["continueThreadsAfterServerUpdate"] = False
for proj in (s.get("projectSettingsOverrides") or {}).values():
    if isinstance(proj, dict) and "continueThreadsAfterServerUpdate" in proj:
        proj["continueThreadsAfterServerUpdate"] = False
json.dump(s, open(p, "w"), indent=2)
PY
  log "seeded $USERDATA from a read-only copy of the stock database"
}

log "installing $VERSION ($SHA)"
quit_app || fail "T3 Code Fork did not quit within 60s; nothing changed"
seed_from_stock

mkdir -p "$SNAP" "$FORK/prev"
for f in "$USERDATA"/statev2.sqlite*; do
  [[ -e "$f" ]] || continue
  cp -c "$f" "$SNAP/" || fail "database snapshot failed; nothing changed"
done
log "database snapshot in $SNAP"
ls -1dt "$FORK"/snapshots/*/ 2>/dev/null | tail -n +4 | xargs -I{} rm -rf {}

rm -rf "$PREV"
[[ -d "$APP" ]] && mv "$APP" "$PREV"
ditto "$NEW_APP" "$APP" || { [[ -d "$PREV" ]] && mv "$PREV" "$APP"; fail "copy failed; previous app restored"; }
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
[[ -d "$PREV" ]] && mv "$PREV" "$APP"
if compgen -G "$SNAP/statev2.sqlite*" >/dev/null; then
  rm -f "$USERDATA"/statev2.sqlite*
  cp -c "$SNAP"/statev2.sqlite* "$USERDATA/"
fi
[[ -d "$APP" ]] && open -a "$APP"
fail "rolled back to the previous fork app and database"
