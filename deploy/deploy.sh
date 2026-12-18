#!/usr/bin/env bash
# ggpin deploy of ONE release (P11-S14, D-73 (5), D-76 (6)). Owner runbook: deploy/RELEASE.md.
#
# Usage:  sudo bash /opt/ggpin/deploy.sh --project ggpin|ggpin-staging \
#              --manifest /etc/<project>/releases-incoming.env
#         bash deploy/deploy.sh --rehearsal --project ggpin-rehearsal --manifest <file>   (local only)
#
# The manifest is the one the Release workflow printed (.github/workflows/release.yml): the commit,
# the environment, six images pinned by digest and an optional BACKUP_IMAGE (pulled and checked in
# step 2, never written to compose.env: deploy/vps/README-5.md). Order (docs/05 runbook 13, p11-plan S14):
#   1. private copy of the manifest, then its check (format, registry, digests, environment)
#   2. pull by digest; every image's revision label = the release commit (web/admin: environment)
#   3. pending.env written (an earlier one kept as pending.prev), then compose.env: the six
#      *_IMAGE lines replaced, `compose config -q`, swapped in atomically
#   4. preflight: deploy/vps/preflight.sh (production) or release-staging.sh (staging)
#   5. pre-deploy backup (P11-S9 script) — a failed backup stops the deploy
#   6. `--profile migrate run --rm -T migrate` (migrate deploy + grants.sql)
#   7. api -> web + admin -> proxy, each healthy before the next
#   8. worker, then bankfeed LAST: stop (SIGTERM, exit 143 is normal), start, healthy
#   9. smoke: /health/live via the proxy, /health/ready closed outside and ok inside, getWebhookInfo
#  10. the release is recorded (current/previous), pending.env removed
# Any failure or TERM/HUP/INT in steps 3-6 puts compose.env AND pending.env back: no container
# changed. From step 7 on the release is half deployed; pending.env stays, and deploy/rollback.sh
# then takes the last FINISHED release (current.env) by default. A kill -9 in steps 3-6 leaves
# pending.env on the new release with nothing switched: rollback.sh then repairs (RELEASE.md §3a).
# Migrations are never reversed.
#
# Rehearsal (--rehearsal, project ggpin-rehearsal*): local images are accepted without digests and
# labels (WARN), nothing is pulled, getWebhookInfo is skipped, the proxy's certificate is not
# verified, preflight is GGPIN_PREFLIGHT (a stub) or skipped, the GGPIN_* path overrides are
# allowed. Never usable on production or staging.
# Exit: 0 = deployed, 2 = deployed with warnings (read them), 1 = failed (see the FAIL line).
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

PROJECT_ARG=""
MANIFEST=""
REHEARSAL_ARG=0
while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT_ARG=${2:-}; shift 2 || exit 1 ;;
    --manifest) MANIFEST=${2:-}; shift 2 || exit 1 ;;
    --rehearsal) REHEARSAL_ARG=1; shift ;;
    -h|--help) sed -n '2,32p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 1 ;;
  esac
done
if [ -z "$PROJECT_ARG" ] || [ -z "$MANIFEST" ]; then echo "--project and --manifest are required" >&2; exit 1; fi

setup_paths "$PROJECT_ARG" "$REHEARSAL_ARG" || exit 1
# Restore quarantine (P11-S9, owner decision 2026-12-04; backup/DISASTER.md "Before up"): after a
# database restore the worker and bankfeed stay down until the owner has decided every open order;
# this script would start them, so it refuses while the marker exists.
if [ -e "$ENV_DIR/restore-quarantine" ] || [ -L "$ENV_DIR/restore-quarantine" ]; then
  fail "$ENV_DIR/restore-quarantine exists: restore quarantine; finish backup/RESTORE-GATE.md \"Before up\" first (no deploy or rollback until then)"; exit 1
fi
take_lock || exit 1
WORK_MANIFEST="$STATE_DIR/incoming.$$.env"
STAGE=1
# Before step 7 nothing has switched: any exit (failure or signal) puts compose.env and
# pending.env back. From step 7 on they stay (half deployed, rollback.sh knows the way back).
# shellcheck disable=SC2317 # called by the EXIT trap
on_exit() {
  if [ "$STAGE" -ge 3 ] && [ "$STAGE" -lt 7 ]; then restore_compose_env; marker_undo pending; fi
  rm -f "$WORK_MANIFEST" "$WORK_MANIFEST.tmp"
  release_lock
}
trap on_exit EXIT
# A signal in step 6 may have cut a migration (read _prisma_migrations); in steps 7-9 it leaves a
# half-deployed release: say so and print the way back (CR #10, CR round 3 #4).
# shellcheck disable=SC2317 # called by the signal traps
on_signal() {
  log "FAIL signal received at step $STAGE"
  [ "$STAGE" = 6 ] && migrate_failed "signal received during migrate"
  if [ "$STAGE" -ge 7 ] && [ "$STAGE" -lt 10 ]; then half_deployed "signal received at step $STAGE"; fi
  exit 1
}
# migrate_failed <what>: step 6 stopped; no container changed, the schema may have.
# shellcheck disable=SC2317
migrate_failed() {
  running_report "$WORK_MANIFEST" "${KNOWN[@]}"
  fail "$1: no container changed ($RUNNING). Read \`_prisma_migrations\` before anything
else: a failed row blocks every later migrate and every rollback (deploy/RELEASE.md §5)."
}
trap on_signal TERM HUP INT
# Copy first, then check and use only the copy: the file passed in may change while this runs.
[ -r "$MANIFEST" ] || { fail "manifest not readable: $MANIFEST"; exit 1; }
copy_manifest "$MANIFEST" "$WORK_MANIFEST" || exit 1
check_manifest "$WORK_MANIFEST" || exit 1
RELEASE=$(manifest_get "$WORK_MANIFEST" GGPIN_RELEASE)
log "deploy of $RELEASE ($(manifest_get "$WORK_MANIFEST" GGPIN_RELEASE_ENV)) to project $PROJECT"
# The way back: the target of an unfinished rollback (rollback.env, the release the owner was
# escaping to; CR #2), else the last finished release.
LAST=""
LAST_WHAT="the last finished release"
if [ -f "$STATE_DIR/rollback.env" ]; then
  LAST=$(manifest_get "$STATE_DIR/rollback.env" GGPIN_RELEASE)
  LAST_WHAT="the target of the unfinished rollback"
  warn "a rollback to $LAST did not finish; if this deploy fails half way, rollback.sh goes to $LAST"
elif [ -f "$STATE_DIR/current.env" ]; then
  LAST=$(manifest_get "$STATE_DIR/current.env" GGPIN_RELEASE)
fi
[ -n "$LAST" ] && log "way back if this fails half way: $LAST_WHAT $LAST"
[ -f "$STATE_DIR/pending.env" ] && warn "an earlier deploy did not finish ($(manifest_get "$STATE_DIR/pending.env" GGPIN_RELEASE)); this one replaces it if it passes step 6"
KNOWN=("$STATE_DIR/current.env" "$STATE_DIR/rollback.env" "$STATE_DIR/pending.prev" "$STATE_DIR/pending.env" "$STATE_DIR/previous.env")

# half_deployed <what>: the exact way back after a failure in steps 7-9.
half_deployed() {
  running_report "$WORK_MANIFEST" "${KNOWN[@]}"
  if [ -n "$LAST" ]; then
    fail "$1. The release is half deployed ($RUNNING). Back to $LAST_WHAT $LAST:
  sudo bash $HERE/rollback.sh --project $PROJECT
(or fix forward with a new release; deploy/RELEASE.md §3a)"
  else
    fail "$1 ($RUNNING). First deploy of $PROJECT: no earlier release to roll back to; fix forward (deploy/RELEASE.md §3a)"
  fi
}

STAGE=2
log "step 2: images"
PULL=1
[ "$REHEARSAL" = 1 ] && PULL=0
images_present "$WORK_MANIFEST" "$PULL" || exit 1
backup_image_check "$WORK_MANIFEST" "$PULL" || exit 1

STAGE=3
log "step 3: pending.env + compose.env"
marker_begin pending "$WORK_MANIFEST" || exit 1
install_compose_env "$WORK_MANIFEST" || exit 1

STAGE=4
log "step 4: preflight"
run_preflight "$WORK_MANIFEST" || exit 1

STAGE=5
log "step 5: pre-deploy backup"
BACKUP_CMD=${GGPIN_BACKUP_CMD:-$DEPLOY_DIR/backup/pre-deploy.sh}
[ -x "$BACKUP_CMD" ] || { fail "pre-deploy backup script missing or not executable: $BACKUP_CMD (P11-S9; nothing changed)"; exit 1; }
"$BACKUP_CMD" --project "$PROJECT" --reason "pre-deploy $RELEASE" || { fail "pre-deploy backup failed (nothing changed)"; exit 1; }

STAGE=6
log "step 6: migrate (forward only)"
# -T: no TTY, so a lost ssh session does not hang it; run deploy.sh inside tmux/screen (RELEASE.md §3).
if ! "${C[@]}" --profile migrate run --rm -T migrate; then
  migrate_failed "migrate failed"
  exit 1
fi
marker_commit pending

STAGE=7
log "step 7: api, web, admin, proxy"
switch_apps || { half_deployed "app switch failed"; exit 1; }
API_UP_AT=$(date +%s)
export API_UP_AT

STAGE=8
log "step 8: worker and bankfeed last"
# Again right before the workers: the marker may have appeared during this run (restore quarantine).
if [ -e "$ENV_DIR/restore-quarantine" ] || [ -L "$ENV_DIR/restore-quarantine" ]; then { half_deployed "restore quarantine marker appeared: worker and bankfeed not started"; exit 1; }; fi
switch_workers || { half_deployed "worker switch failed"; exit 1; }

STAGE=9
log "step 9: smoke"
smoke || { half_deployed "smoke failed: the new release runs but is not healthy"; exit 1; }

STAGE=10
if ! record_release "$WORK_MANIFEST" deploy; then
  fail "the release runs but is not recorded in $STATE_DIR. Fix the cause above, then record it
without restarting anything (rollback.sh repairs: every service already runs it):
  sudo bash $HERE/rollback.sh --project $PROJECT --to $STATE_DIR/pending.env"
  exit 1
fi
rm -f "$COMPOSE_ENV.before-deploy"
"${C[@]}" ps --format 'table {{.Service}}\t{{.Status}}'
if [ "$WARNINGS" -gt 0 ]; then
  log "deployed $RELEASE with $WARNINGS warning(s): read the WARN lines above"
  exit 2
fi
log "deployed $RELEASE"
exit 0
