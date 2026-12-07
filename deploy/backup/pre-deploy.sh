#!/usr/bin/env bash
# Pre-deploy dump (P11-S9, called by deploy/deploy.sh step 5 before any migration):
#   pre-deploy.sh --project ggpin|ggpin-staging --reason "<text>"
# Runs on the host as root. Runs pg-dump.sh synchronously inside the running `backup` container
# (snapshot-consistent dump + manifest + SHA256SUMS, encrypted into restic with the tags
# dump,pre-deploy,<reason cleaned to [A-Za-z0-9._-]>) and exits 0 only when that dump is stored.
# The compose file set is the deploy's own (setup_paths in deploy/release-lib.sh).
# ggpin-staging without a backup service: WARN and exit 0 (staging is dry-run, no real money).
# Nothing secret is on any command line or in the log: the container reads its own secret files.
# Exit: 0 dump stored (or staging without backups), 1 failure (the deploy stops), 2 usage.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../release-lib.sh
. "$HERE/../release-lib.sh"

usage() { echo "usage: pre-deploy.sh --project ggpin|ggpin-staging --reason <text>" >&2; exit 2; }
project='' reason=''
while [ $# -gt 0 ]; do
  case $1 in
    --project) [ $# -ge 2 ] || usage; project=$2; shift 2 ;;
    --reason) [ $# -ge 2 ] || usage; reason=$2; shift 2 ;;
    *) usage ;;
  esac
done
case $project in ggpin | ggpin-staging) ;; *) usage ;; esac
[ -n "$reason" ] || usage

setup_paths "$project" 0 || exit 1

# The reason as a restic tag: allowed characters only, at most 64 of them.
tag=$(printf '%s' "$reason" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-64)
log "pre-deploy dump: project $PROJECT, reason '$tag'"

services=$("${C[@]}" config --services) || { fail "docker compose config failed for $PROJECT"; exit 1; }
if ! printf '%s\n' "$services" | grep -qx backup; then
  if [ "$PROJECT" = ggpin-staging ]; then
    warn "no backup service in the $PROJECT compose files: no pre-deploy dump (staging, dry-run)"
    exit 0
  fi
  fail "no backup service in the $PROJECT compose files (COMPOSE_FILE must include backup/compose.backup.yml)"
  exit 1
fi
if [ -z "$("${C[@]}" ps --status running -q backup)" ]; then
  fail "the backup container of $PROJECT is not running: no dump, the deploy stops"
  exit 1
fi

started=$(date -u +%s)
# stdout of pg-dump.sh is exactly one line "snapshot=<id>"; its log goes to stderr (passed through).
if ! out=$("${C[@]}" exec -T -e "DUMP_EXTRA_TAGS=pre-deploy,$tag" backup /opt/backup/bin/pg-dump.sh); then
  fail "pg-dump.sh failed in the backup container (see the lines above; the deploy stops)"
  exit 1
fi
snap=$(printf '%s\n' "$out" | sed -n 's/^snapshot=\([0-9a-f]\{8,64\}\)$/\1/p' | tail -n 1)
if [ -z "$snap" ]; then
  fail "pg-dump.sh reported success without a snapshot id (the deploy stops)"
  exit 1
fi
log "pre-deploy dump ok in $(($(date -u +%s) - started))s: restic snapshot ${snap:0:8} (tags dump,pre-deploy,$tag)"
