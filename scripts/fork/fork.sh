#!/bin/bash
# Fork release gate (vladknysh/t3code). Nothing reaches a machine until a build is approved.
#
#   fork.sh verify [--upstream]              build fork main (+ newest official nightly) and check it
#   fork.sh approve <sha> [--override why]   move fork `approved` to a verified sha
#   fork.sh sync                             install the approved build on remotes, then here
#
# The server's ForkGate service reads what this writes in $FORK_HOME (default ~/.t3-fork/fork, the fork app's own home):
# config.json, run.json, verify/<sha>.json, installed.json. See scripts/fork/README.md.
set -uo pipefail

FORK_HOME="${FORK_HOME:-$HOME/.t3-fork/fork}"
APP_NAME="T3 Code Fork.app"
HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$FORK_HOME/config.json"
SRC="$FORK_HOME/src"
DEFAULT_CHECKS='[{"name":"Lint and typecheck","run":"pnpm run check"},{"name":"Tests","run":"pnpm run test"}]'
# Upstream's lockfile passed its own CI: hold it to pnpm's default one-day release age,
# not a stricter personal default. `pnpm run` re-checks the lockfile too.
export pnpm_config_minimum_release_age=1440
export ASDF_RUST_VERSION="${ASDF_RUST_VERSION:-1.95.0}"
# The app starts this script with a GUI PATH: add a rustup install the desktop build needs.
[[ -d "$HOME/.cargo/bin" ]] && export PATH="$HOME/.cargo/bin:$PATH"

die() { echo "fork: $*" >&2; exit 1; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
cfg() { jq -r "$1 // empty" "$CONFIG" 2>/dev/null; }
REPO="$(cfg .repo)"

# run.json: what the sidebar button shows while a run is going.
begin_run() {
  if [[ -f "$FORK_HOME/run.json" ]]; then
    local pid; pid=$(jq -r 'select(.finishedAt == null) | .pid' "$FORK_HOME/run.json")
    [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && die "a run is already going (pid $pid)"
  fi
  RUN_ID="$(date -u +%Y%m%dT%H%M%S)-$1"
  LOG="$FORK_HOME/runs/$RUN_ID.log"
  mkdir -p "$FORK_HOME/runs"
  jq -n --arg kind "$1" --argjson pid $$ --arg at "$(now)" \
    '{kind: $kind, pid: $pid, step: "starting", startedAt: $at}' > "$FORK_HOME/run.json"
}
set_run() { local t; t=$(mktemp); jq "$@" "$FORK_HOME/run.json" > "$t" && mv "$t" "$FORK_HOME/run.json"; }
end_run() { set_run --arg o "$1" --arg r "${2:-}" --arg at "$(now)" '. + {finishedAt: $at, outcome: $o} + (if $r == "" then {} else {reason: $r} end)'; }

CHECKS='[]'
# Runs one named step in $SRC, logs it, and appends {name, ok, seconds, tail?} to $CHECKS.
step() {
  local name="$1" cmd="$2" start=$SECONDS code
  set_run --arg s "$name" '.step = $s'
  echo "=== $name: $cmd" >> "$LOG"
  (cd "$SRC" && zsh -c "$cmd") >> "$LOG" 2>&1; code=$?
  local secs=$((SECONDS - start)) tail=""
  [[ $code -ne 0 ]] && tail="$(tail -n 25 "$LOG")"
  echo "=== $name: exit $code in ${secs}s" >> "$LOG"
  CHECKS=$(jq --arg n "$name" --argjson ok "$([[ $code -eq 0 ]] && echo true || echo false)" \
    --argjson s "$secs" --arg t "$tail" \
    '. + [{name: $n, ok: $ok, seconds: $s} + (if $t == "" then {} else {tail: $t} end)]' <<< "$CHECKS")
  return $code
}

# Newest official nightly tag upstream, printed as "<tag> <commit sha>".
newest_nightly() {
  git ls-remote --tags https://github.com/pingdotgg/t3code.git 'refs/tags/v*-nightly.*' |
    awk '{sub("refs/tags/","",$2); peeled=sub(/\^\{\}$/,"",$2); if (peeled || !($2 in s)) s[$2]=$1}
         END {for (t in s) {split(t, p, "."); print p[length(p)-1] * 1000000 + p[length(p)], t, s[t]}}' |
    sort -n | tail -1 | cut -d' ' -f2-
}

verify() {
  [[ -n "$REPO" ]] || die "no repo in $CONFIG: this machine doesn't build"
  begin_run verify
  git -C "$REPO" config rerere.enabled true
  git -C "$REPO" fetch -q fork main || { end_run failed "fetch failed"; die "fetch failed"; }
  [[ -d "$SRC" ]] || git -C "$REPO" worktree add -q --detach "$SRC" fork/main
  git -C "$SRC" reset -q --hard && git -C "$SRC" clean -fdq -e node_modules
  git -C "$SRC" checkout -q --detach fork/main

  local upstream=null
  if [[ "${1:-}" == "--upstream" ]]; then
    read -r tag tag_sha <<< "$(newest_nightly)"
    [[ -n "${tag:-}" ]] || { end_run failed "no nightly tag found"; die "no nightly tag found"; }
    upstream=$(jq -n --arg t "$tag" --arg s "$tag_sha" '{tag: $t, sha: $s}')
    step "Merge official nightly" "git fetch -q origin tag $tag && (git merge -q --no-edit -m 'Merge $tag into fork' $tag_sha || git commit -q --no-edit || (git merge --abort; exit 1))" ||
      { end_run failed "Merge official nightly"; die "conflicts rerere has not seen: resolve them in a PR"; }
  fi

  local sha version base
  sha=$(git -C "$SRC" rev-parse HEAD)
  base=$(jq -r .version "$SRC/apps/desktop/package.json")
  # Sorts above the nightly it contains: next patch, commit date, commit count.
  version="$(awk -F. '{print $1"."$2"."$3+1}' <<< "$base")-nightly.$(git -C "$SRC" log -1 --format=%cd --date=format:%Y%m%d).$(git -C "$SRC" rev-list --count HEAD)"
  local out="$FORK_HOME/builds/${sha:0:12}"
  local checks; checks=$(jq -c ".checks // $DEFAULT_CHECKS" "$CONFIG")

  local ok=true
  step "Install" "pnpm install --frozen-lockfile" || ok=false
  if $ok; then
    while read -r check; do
      step "$(jq -r .name <<< "$check")" "$(jq -r .run <<< "$check")" || { ok=false; break; }
    done < <(jq -c '.[]' <<< "$checks")
  fi
  $ok && { step "Desktop app builds" "set -a; source .env.example; set +a; rm -rf '$out'; T3CODE_FORK_BUILD=1 node scripts/build-desktop-artifact.ts --platform mac --target dir --arch arm64 --build-version $version --output-dir '$out'" || ok=false; }
  # The candidate's migrations on a read-only snapshot (VACUUM INTO) of this machine's database.
  # The check script comes from the gate's own checkout, so it is copied in after lint.
  $ok && { cp "$HERE/../../apps/server/scripts/fork-migrate-check.ts" "$SRC/apps/server/scripts/" &&
    step "Migrates a copy of the real database" "tmp=\$(mktemp -d) && db=\"\$HOME/.t3-fork/userdata/statev2.sqlite\"; [[ -f \"\$db\" ]] || db=\"\$HOME/.t3/userdata/statev2.sqlite\"; sqlite3 -readonly \"\$db\" \"VACUUM INTO '\$tmp/statev2.sqlite'\" && node apps/server/scripts/fork-migrate-check.ts --db \"\$tmp/statev2.sqlite\"; c=\$?; rm -rf \"\$tmp\"; exit \$c" || ok=false; }

  mkdir -p "$FORK_HOME/verify"
  jq -n --arg sha "$sha" --arg v "$version" --argjson up "$upstream" --argjson c "$CHECKS" \
    --argjson ok "$ok" --arg at "$(now)" \
    '{sha: $sha, version: $v, upstream: $up, checks: $c, ok: $ok, at: $at}' > "$FORK_HOME/verify/$sha.json"
  cat "$FORK_HOME/verify/$sha.json"
  if $ok; then end_run ok; else end_run failed "$(jq -r '[.[] | select(.ok | not)][0].name' <<< "$CHECKS")"; exit 1; fi
}

approve() {
  local sha="${1:-}" override=""
  [[ -n "$sha" ]] || die "usage: approve <sha> [--override <reason>]"
  [[ "${2:-}" == "--override" ]] && override="${3:-}"
  local rec="$FORK_HOME/verify/$sha.json"
  [[ -f "$rec" ]] || die "no verify record for $sha: run verify first"
  if [[ "$(jq -r .ok "$rec")" != "true" && -z "$override" ]]; then
    die "${sha:0:12} failed: $(jq -r '[.checks[] | select(.ok | not) | .name] | join(", ")' "$rec"). Pass --override <reason> to approve anyway."
  fi
  # Plain pushes, never forced: main and approved only move forward.
  git -C "$SRC" push -q fork "$sha:refs/heads/main" && git -C "$SRC" push -q fork "$sha:refs/heads/approved" ||
    die "push to fork failed"
  local t; t=$(mktemp)
  jq --arg at "$(now)" --arg o "$override" '.approval = ({at: $at} + (if $o == "" then {} else {override: $o} end))' "$rec" > "$t" && mv "$t" "$rec"
  echo "Approved ${sha:0:12} ($(jq -r .version "$rec"))."
}

sync() {
  local approved
  approved=$(git ls-remote https://github.com/vladknysh/t3code.git refs/heads/approved | cut -f1)
  [[ -n "$approved" ]] || die "nothing is approved yet"
  local rec="$FORK_HOME/verify/$approved.json" build="$FORK_HOME/builds/${approved:0:12}"
  [[ -f "$rec" && -d "$build/mac-arm64/$APP_NAME" ]] || die "no local build of ${approved:0:12}: sync from the machine that verified it"
  local version; version=$(jq -r .version "$rec")
  begin_run sync
  # Remote machines first: this one hosts the caller and goes down when it installs.
  while read -r remote; do
    local name ssh dest
    name=$(jq -r .name <<< "$remote"); ssh=$(jq -r .ssh <<< "$remote")
    dest=".t3-fork/fork/builds/${approved:0:12}"
    set_run --arg s "$name: copy" '.step = $s'
    { ssh "$ssh" mkdir -p "$dest" && rsync -a --delete "$build/" "$ssh:$dest/" &&
      rsync -a "$HERE/install-app.sh" "$ssh:.t3-fork/fork/install-app.sh"; } >> "$LOG" 2>&1 ||
      { end_run failed "$name: copy failed; nothing installed anywhere"; die "copy to $name failed"; }
    set_run --arg s "$name: install" '.step = $s'
    ssh "$ssh" "bash .t3-fork/fork/install-app.sh \"\$HOME/$dest/mac-arm64/$APP_NAME\" $version $approved" >> "$LOG" 2>&1 ||
      { end_run failed "$name kept its previous build; this machine was not touched"; die "$name install failed"; }
  done < <(jq -c '.remotes // [] | .[]' "$CONFIG")
  set_run '.step = "this machine: install"'
  end_run ok
  # Detached: installing quits the app that may have started this run.
  tmux new-window -d -t =t3fork -n install "bash '$HERE/install-app.sh' '$build/mac-arm64/$APP_NAME' $version $approved >> '$LOG' 2>&1" 2>/dev/null ||
    tmux new-session -d -s t3fork -n install "bash '$HERE/install-app.sh' '$build/mac-arm64/$APP_NAME' $version $approved >> '$LOG' 2>&1"
  echo "Remotes done. This machine installs $version in tmux t3fork:install; log $LOG"
}

case "${1:-}" in
  verify) shift; verify "$@" ;;
  approve) shift; approve "$@" ;;
  sync) sync ;;
  *) sed -n '2,9p' "$0"; [[ -z "${1:-}" ]] ;;
esac
