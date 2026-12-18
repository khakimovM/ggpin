#!/usr/bin/env bash
# ggpin rollback to an earlier release (P11-S14). Owner runbook: deploy/RELEASE.md §3a, §4.
#
# Usage:  sudo bash /opt/ggpin/rollback.sh --project ggpin|ggpin-staging [--to <release.env>]
#                                          [--accept-newer-schema=<migration>[,<migration>...]]
#         bash deploy/rollback.sh --rehearsal --project ggpin-rehearsal [...]           (local only)
#
# Code only. Migrations go forward only (expand/contract, docs/05 runbook 13): a rollback never runs
# `migrate`, never reverses a migration and never restores a backup. `_prisma_migrations` is
# compared with the migrations inside the target's own migrate image: a failed migration row always
# stops the rollback (RELEASE.md §5); migrations the target does not know stop it unless
# --accept-newer-schema names exactly those (the owner checked they are additive, RELEASE.md §4).
#
# Target: --to <manifest>; else an unfinished rollback is continued (<state>/rollback.env); else
# the last FINISHED release (current.env) when a deploy did not finish (pending.env); else the
# release before it (previous.env) — but never right after a rollback: a rollback does not move
# previous.env, so it is the release before the last deploy, which may be the one now running or
# the one just escaped from; --to is required (CR #1). What runs is read from the containers.
# Every service already healthy on the target: REPAIR (no failed migration row, no migrate
# container running) — compose.env -> target, smoke, record; nothing restarts. All on the target
# and recorded: nothing to do (exit 1). Otherwise rollback.env is written, then compose.env ->
# target -> preflight -> schema check (a refusal or TERM/HUP/INT here puts both back) -> api ->
# web + admin -> proxy -> worker and bankfeed LAST -> smoke -> record. A rollback that fails from
# the switch on is run again with the same command: it continues to the same target.
# Exit: 0 = rolled back / repaired, 2 = with warnings, 1 = failed (see the FAIL line).
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source-path=SCRIPTDIR source=release-lib.sh
. "$HERE/release-lib.sh"
# shellcheck source-path=SCRIPTDIR source=release-state.sh
. "$HERE/release-state.sh"
# shellcheck source-path=SCRIPTDIR source=release-smoke.sh
. "$HERE/release-smoke.sh"
# shellcheck source-path=SCRIPTDIR source=release-staging.sh
. "$HERE/release-staging.sh"
# shellcheck source-path=SCRIPTDIR source=rollback-schema.sh
. "$HERE/rollback-schema.sh"

PROJECT_ARG=""
TARGET=""
REHEARSAL_ARG=0
ACCEPT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT_ARG=${2:-}; shift 2 || exit 1 ;;
    --to) TARGET=${2:-}; shift 2 || exit 1 ;;
    --accept-newer-schema=?*) ACCEPT=${1#*=}; shift ;;
    --accept-newer-schema*) echo "--accept-newer-schema=<name,...> needs the exact migration names" >&2; exit 1 ;;
    --rehearsal) REHEARSAL_ARG=1; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 1 ;;
  esac
done
[ -n "$PROJECT_ARG" ] || { echo "--project is required" >&2; exit 1; }

setup_paths "$PROJECT_ARG" "$REHEARSAL_ARG" || exit 1
# Restore quarantine (P11-S9, owner decision 2026-12-04; backup/DISASTER.md "Before up"): after a
# database restore the worker and bankfeed stay down until the owner has decided every open order;
# this script would start them, so it refuses while the marker exists.
if [ -e "$ENV_DIR/restore-quarantine" ] || [ -L "$ENV_DIR/restore-quarantine" ]; then
  fail "$ENV_DIR/restore-quarantine exists: restore quarantine; finish backup/RESTORE-GATE.md \"Before up\" first (no deploy or rollback until then)"; exit 1
fi
take_lock || exit 1
WORK_MANIFEST="$STATE_DIR/rollback.$$.env"
STAGE=1
KNOWN=("$STATE_DIR/current.env" "$STATE_DIR/rollback.env" "$STATE_DIR/pending.env" "$STATE_DIR/previous.env")
# Steps 2-3 change only compose.env and rollback.env: any exit there puts both back (CR #2).
# shellcheck disable=SC2317 # called by the traps
on_exit() {
  if [ "$STAGE" -ge 2 ] && [ "$STAGE" -lt 4 ]; then restore_compose_env; marker_undo rollback; fi
  rm -f "$WORK_MANIFEST" "$WORK_MANIFEST.tmp"
  release_lock
}
# shellcheck disable=SC2317
on_signal() {
  log "FAIL signal received at step $STAGE"
  [ "$STAGE" -ge 4 ] && [ "$STAGE" -lt 7 ] && mixed "signal received"
  exit 1
}
trap on_exit EXIT
trap on_signal TERM HUP INT

if [ -n "$TARGET" ]; then :
elif [ -f "$STATE_DIR/rollback.env" ]; then
  TARGET=$STATE_DIR/rollback.env
  log "a rollback to $(manifest_get "$TARGET" GGPIN_RELEASE) did not finish: continuing it"
elif [ -f "$STATE_DIR/pending.env" ]; then
  TARGET=$STATE_DIR/current.env
  log "a deploy did not finish ($(manifest_get "$STATE_DIR/pending.env" GGPIN_RELEASE)): target = the last finished release"
  [ -f "$TARGET" ] || { fail "no finished release recorded ($TARGET): first deploy, fix forward"; exit 1; }
else
  case "$(last_action)" in
    rollback|repair-rollback)
      fail "the last action was a rollback. previous.env is not moved by a rollback: it is the release before
the last deploy, which may be the one now running or the one just escaped from.
Name the target: --to <release.env> (a manifest from an earlier Release run; deploy/RELEASE.md §4)"
      exit 1 ;;
  esac
  TARGET=$STATE_DIR/previous.env
fi
[ -r "$TARGET" ] || { fail "no target release: $TARGET (deploy.sh records it; or pass --to)"; exit 1; }
copy_manifest "$TARGET" "$WORK_MANIFEST" || exit 1
# A target with or without the optional BACKUP_IMAGE line is accepted; a rollback never touches the
# backup image (compose.env keeps it; deploy/vps/README-5.md has its own way back).
check_manifest "$WORK_MANIFEST" || exit 1
RELEASE=$(manifest_get "$WORK_MANIFEST" GGPIN_RELEASE)
log "rollback of project $PROJECT to $RELEASE"

log "step 1: images"
PULL=1
[ "$REHEARSAL" = 1 ] && PULL=0
if [ "$PULL" = 1 ] && images_present "$WORK_MANIFEST" 0 >/dev/null 2>&1; then PULL=0; fi
images_present "$WORK_MANIFEST" "$PULL" || exit 1

all_healthy() {
  local svc cid state
  for svc in $SERVICES; do
    cid=$("${C[@]}" ps -q "$svc" 2>/dev/null | head -n 1)
    [ -n "$cid" ] || return 1
    state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")
    case "$state" in healthy|running) ;; *) return 1 ;; esac
  done
}
finish() { # <action>
  record_release "$WORK_MANIFEST" "$1" || { fail "$1 to $RELEASE ran, but the record in $STATE_DIR failed: fix the cause above and run this again (it repairs)"; exit 1; }
  rm -f "$COMPOSE_ENV.before-deploy"
  "${C[@]}" ps --format 'table {{.Service}}\t{{.Status}}'
  if [ "$WARNINGS" -gt 0 ]; then log "$1 to $RELEASE with $WARNINGS warning(s)"; exit 2; fi
  log "$1 to $RELEASE done"
  exit 0
}
# refuse <message>: steps 2-3, nothing switched; the EXIT trap puts compose.env and rollback.env back.
refuse() { fail "$1 Refused: no container was switched; compose.env and rollback.env go back to their state before this run ($RUNNING)."; exit 1; }
# mixed <what>: the containers are on several releases now; this same command continues.
mixed() {
  running_report "$WORK_MANIFEST" "${KNOWN[@]}"
  fail "$1 during the rollback ($RUNNING). Run this same rollback again: it continues to $RELEASE."
  exit 1
}

if running_report "$WORK_MANIFEST" "${KNOWN[@]}"; then
  log "$RUNNING"
  if all_healthy; then
    if env_holds "$WORK_MANIFEST" && [ ! -f "$STATE_DIR/pending.env" ] && [ ! -f "$STATE_DIR/rollback.env" ] \
      && [ -f "$STATE_DIR/current.env" ] && cmp -s "$STATE_DIR/current.env" "$WORK_MANIFEST"; then
      fail "release $RELEASE already runs everywhere and is recorded: nothing to roll back to"
      exit 1
    fi
    log "repair: every service already runs $RELEASE and is healthy; only compose.env and the record follow"
    repair_guard || exit 1
    env_holds "$WORK_MANIFEST" || install_compose_env "$WORK_MANIFEST" || exit 1
    API_UP_AT=$(date +%s)
    export API_UP_AT
    smoke || { fail "smoke after the repair ($RUNNING)"; exit 1; }
    # A deploy whose record failed (pending.env = this target) is finished as a deploy first, so
    # previous.env moves; only then an unfinished rollback (CR round 3 #6).
    if [ -f "$STATE_DIR/pending.env" ] && cmp -s "$STATE_DIR/pending.env" "$WORK_MANIFEST"; then finish repair-deploy
    elif [ -f "$STATE_DIR/rollback.env" ]; then finish repair-rollback
    else finish repair; fi
  fi
  log "some service is not healthy: full rollback (the workers restart)"
else
  log "$RUNNING"
fi

STAGE=2
log "step 2: rollback.env + compose.env"
marker_begin rollback "$WORK_MANIFEST" || exit 1
install_compose_env "$WORK_MANIFEST" || exit 1

STAGE=3
log "step 3: preflight (as deploy step 4), then the schema"
run_preflight "$WORK_MANIFEST" || refuse "preflight refused the target release."
schema_check

STAGE=4
marker_commit rollback
log "step 4: api, web, admin, proxy"
switch_apps || mixed "app switch failed"
API_UP_AT=$(date +%s)
export API_UP_AT

STAGE=5
log "step 5: worker and bankfeed last"
# Again right before the workers: the marker may have appeared during this run (restore quarantine).
if [ -e "$ENV_DIR/restore-quarantine" ] || [ -L "$ENV_DIR/restore-quarantine" ]; then mixed "restore quarantine marker appeared: worker and bankfeed not started"; fi
switch_workers || mixed "worker switch failed"

STAGE=6
log "step 6: smoke"
smoke || mixed "smoke failed"

STAGE=7
finish rollback
