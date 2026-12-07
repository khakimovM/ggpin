#!/bin/sh
# Shared helpers for the ggpin backup container (P11-S9). POSIX sh (busybox ash in postgres:alpine).
# Sourced by the other scripts; never run directly.
#
# Every copy goes through restic: AES-256 encrypted and authenticated, deduplicated, retention by
# tag. Production repository: Backblaze B2 over its S3 API with Object Lock (deploy/backup/RESTORE.md).
# Environment (compose.backup.yml): RESTIC_REPOSITORY, RESTIC_PASSWORD_FILE and
# AWS_SHARED_CREDENTIALS_FILE (both Docker secrets), RESTIC_CACHE_DIR.

BACKUP_STATE_DIR=${BACKUP_STATE_DIR:-/backup-state}
BACKUP_SCRATCH_DIR=${BACKUP_SCRATCH_DIR:-/scratch}
BACKUP_HOST_TAG=${BACKUP_HOST_TAG:-ggpin}
BACKUP_SQL_DIR=${BACKUP_SQL_DIR:-/opt/backup/sql}

log() { printf '%s [backup] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
stamp() { date -u +%Y%m%dT%H%M%SZ; }
now_epoch() { date -u +%s; }

check_repo() {
  command -v restic >/dev/null 2>&1 || die 'restic is not in this image'
  [ -n "${RESTIC_REPOSITORY:-}" ] || die 'RESTIC_REPOSITORY is not set'
  [ -r "${RESTIC_PASSWORD_FILE:-/nonexistent}" ] || die 'RESTIC_PASSWORD_FILE is not readable'
}

# State files read by the host monitor (deploy/monitor): <kind>.ok.json after a success,
# <kind>.err.json after a failure. Written atomically (rename). The detail is a short word list
# without quotes, never a URL, a path with credentials or an error dump.
write_state() { # file json
  tmp="$BACKUP_STATE_DIR/.$1.tmp"
  printf '%s\n' "$2" >"$tmp" && mv -f "$tmp" "$BACKUP_STATE_DIR/$1"
}
mark_ok() { # kind detail
  write_state "$1.ok.json" "{\"kind\":\"$1\",\"at\":$(now_epoch),\"detail\":\"$2\"}"
  rm -f "$BACKUP_STATE_DIR/$1.err.json"
}
mark_err() { # kind detail
  write_state "$1.err.json" "{\"kind\":\"$1\",\"at\":$(now_epoch),\"detail\":\"$2\"}"
}

# Put one directory into the repository under a tag (dump, base, wal, redis). The snapshot paths
# are the directory's own, so restores land in the same layout.
# --retry-lock everywhere: the WAL cycle runs beside the daily jobs and the Sunday prune (an
# exclusive repository lock) now (code review #3); each waits up to 10 min for the other.
# .*.part: a file archive-wal.sh is still writing (renamed to its name only when complete).
repo_put_dir() { # tag dir
  restic backup --retry-lock 10m --quiet --exclude '.*.part' --host "$BACKUP_HOST_TAG" --tag "$1" "$2"
}

# Same, with extra tags (comma list, already [A-Za-z0-9._-]) and the new snapshot id in REPO_SNAPSHOT
# (from the JSON summary line; not a secret). Used by pg-dump.sh (pre-deploy dumps, deploy.sh).
# --retry-lock: a pre-deploy dump that meets the Sunday prune (exclusive repository lock) waits up
# to 10 min for it instead of failing the deploy (code review D-2).
REPO_SNAPSHOT=''
repo_put_dir_id() { # tag dir [extra-tags]
  rp_out=$(restic backup --retry-lock 10m --json --host "$BACKUP_HOST_TAG" --tag "$1${3:+,$3}" "$2") || return 1
  REPO_SNAPSHOT=$(printf '%s\n' "$rp_out" | grep '"message_type":"summary"' \
    | sed -n 's/.*"snapshot_id":"\([0-9a-f]\{8,64\}\)".*/\1/p' | tail -n 1)
  [ -n "$REPO_SNAPSHOT" ]
}

# Retention (D-73 (8)): dumps and Redis 14 daily + 12 monthly (covers the 1-year raw bank text of
# D-37 (10)); base backups and WAL 15 days (the PITR window). Pre-deploy dumps (tag pre-deploy) are
# all kept for 30 days whatever the daily rule says (a release may need the state just before it).
repo_forget() {
  restic forget --retry-lock 10m --quiet --host "$BACKUP_HOST_TAG" --tag dump --keep-daily 14 --keep-monthly 12 \
    --keep-tag pre-deploy
  # Same daily/monthly rule inside the pre-deploy set: a pre-deploy dump that is a day's or month's
  # newest dump overall is that day's/month's newest pre-deploy dump too, so it stays as long.
  restic forget --retry-lock 10m --quiet --host "$BACKUP_HOST_TAG" --tag pre-deploy --keep-within 30d \
    --keep-daily 14 --keep-monthly 12
  restic forget --retry-lock 10m --quiet --host "$BACKUP_HOST_TAG" --tag redis --keep-daily 14 --keep-monthly 12
  restic forget --retry-lock 10m --quiet --host "$BACKUP_HOST_TAG" --tag base --keep-within 15d
  restic forget --retry-lock 10m --quiet --host "$BACKUP_HOST_TAG" --tag wal --keep-within 15d
  restic prune --retry-lock 10m --quiet
}

# One database job at a time (code review D-2): pg-basebackup.sh and pg-dump.sh (nightly or a
# pre-deploy run through docker exec) share this lock, so ggpin_backup never needs more than its
# CONNECTION LIMIT 3 (deploy/postgres/roles.sql) and two jobs never share the scratch volume.
# busybox flock has no -w: timeout bounds the wait. The lock belongs to fd 8's open file, so it
# outlives the flock child and is held until the calling script exits. Returns 1 after 30 min.
db_job_lock() { # job-name
  exec 8>"$BACKUP_SCRATCH_DIR/db-job.lock"
  flock -n 8 && return 0
  log "$1: waiting for the db-job lock (another base backup or dump is running)"
  timeout 1800 flock -x 8
}

# Ping the external dead-man (Healthchecks.io) for a kind; silently skipped when no URL file is
# mounted. The URL is a secret: read from the file, never logged.
deadman_ping() { # suffix ('' = success, /fail)
  f=${DEADMAN_BACKUP_URL_FILE:-/run/secrets/deadman_backup_url}
  [ -r "$f" ] || return 0
  url=$(head -n 1 "$f")
  [ -n "$url" ] || return 0
  # The URL is on wget's argv for up to 10 s: any host user can read it through
  # /proc/<pid>/cmdline (ps) unless the host mounts /proc with hidepid=2 (security audit L-2,
  # backlog); whoever reads it can send a success ping that hides a failed night. stderr is
  # dropped so a failure never prints the URL.
  wget -q -T 10 -O /dev/null "$url$1" 2>/dev/null || log 'dead-man ping failed (network)'
}

# psql as the backup role. PG* variables (PGHOST, PGUSER, PGDATABASE, PGPASSFILE) come from the
# compose file; the password only from the pgpass secret.
q() { psql -X -q -v ON_ERROR_STOP=1 -At "$@"; }
