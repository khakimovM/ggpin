#!/bin/sh
# Entry point of the backup container (P11-S9). A plain loop instead of cron: one process, its
# schedule visible here, logs on stdout (Docker local driver).
#   every minute         wal-ship.sh   (RPO), in its own background cycle: it keeps running while
#                        the daily jobs take their minutes (code review #3, D-73 RPO <= 5 min)
#   daily at DAILY_AT    pg-basebackup.sh, pg-dump.sh, redis-copy.sh, then the dead-man ping
#   Sundays after daily  restic forget/prune (retention) and restic check (5% of the data)
# A failed job writes <kind>.err.json (the host monitor alerts) and the loop goes on; the daily
# dead-man ping then goes to /fail, so the external service alerts too.
set -eu
# shellcheck source=backup-lib.sh
. /opt/backup/bin/backup-lib.sh

DAILY_AT=${BACKUP_DAILY_AT:-21:30}   # UTC (02:30 Tashkent): the quietest hour
WAL_EVERY=${BACKUP_WAL_EVERY_SEC:-60}
case $DAILY_AT in [0-2][0-9]:[0-5][0-9]) ;; *) die "BACKUP_DAILY_AT must be HH:MM (UTC)" ;; esac
# HH:MM -> minutes since midnight (leading zeros stripped: 08 is not octal here).
minutes() {
  h=$(printf '%s' "${1%:*}" | sed 's/^0//')
  m=$(printf '%s' "${1#*:}" | sed 's/^0//')
  echo $((h * 60 + m))
}
DAILY_MIN=$(minutes "$DAILY_AT")

check_repo
mkdir -p "$BACKUP_STATE_DIR" "$BACKUP_SCRATCH_DIR"
stop=0
trap 'stop=1' TERM INT

# Fail closed on a wrong password, an uninitialised repository, or one whose config/keys were
# deleted or hidden (security audit H-1); never create a repository implicitly (the owner runs
# `restic init` once, RESTORE.md). The failure is loud on both channels: repo.err.json (the host
# monitor alerts at once, crit) and the dead-man /fail (Healthchecks.io alerts even without the
# monitor). Then 5 min of (interruptible) wait before the exit, so the restart policy retries
# every ~5 min instead of hammering the repository and the dead-man.
if ! restic cat config >/dev/null; then
  mark_err repo 'repository-open-failed'
  deadman_ping /fail
  i=0
  while [ "$stop" = 0 ] && [ "$i" -lt 300 ]; do sleep 1; i=$((i + 1)); done
  die 'restic repository not reachable, not initialised or its keys are gone'
fi
# Open again: clear only that error (a failed Sunday forget/check stays until the next good one).
if grep -q '"detail":"repository-open-failed"' "$BACKUP_STATE_DIR/repo.err.json" 2>/dev/null; then
  rm -f "$BACKUP_STATE_DIR/repo.err.json"
fi
log "backup loop started: daily at $DAILY_AT UTC, WAL every ${WAL_EVERY}s"

run_daily() {
  ok=1
  /opt/backup/bin/pg-basebackup.sh || ok=0
  /opt/backup/bin/pg-dump.sh || ok=0
  /opt/backup/bin/redis-copy.sh || ok=0
  if [ "$(date -u +%u)" = 7 ] || [ "${BACKUP_FORGET_DAILY:-0}" = 1 ]; then
    if repo_forget && restic check --retry-lock 10m --quiet --read-data-subset=5%; then
      mark_ok repo 'forget prune check'
    else
      mark_err repo 'forget-or-check-failed'
      ok=0
    fi
  fi
  if [ "$ok" = 1 ]; then deadman_ping ''; else deadman_ping /fail; fi
  date -u +%Y-%m-%d >"$BACKUP_STATE_DIR/daily.last_date"
}

# The WAL cycle: a child that finishes its current wal-ship run before it stops (TERM sets wstop;
# the trap runs after the foreground command), then exits. The parent forwards TERM/INT to it.
wal_cycle() {
  wstop=0
  trap 'wstop=1' TERM INT
  while [ "$wstop" = 0 ]; do
    /opt/backup/bin/wal-ship.sh || true
    i=0
    while [ "$wstop" = 0 ] && [ "$i" -lt "$WAL_EVERY" ]; do sleep 1; i=$((i + 1)); done
  done
}
wal_cycle &
wal_pid=$!
trap 'stop=1; kill -TERM "$wal_pid" 2>/dev/null || true' TERM INT

while [ "$stop" = 0 ]; do
  # The WAL child died (it never should): the container exits, the restart policy starts it again.
  kill -0 "$wal_pid" 2>/dev/null || die 'wal cycle ended unexpectedly'
  today=$(date -u +%Y-%m-%d)
  last=$(cat "$BACKUP_STATE_DIR/daily.last_date" 2>/dev/null || echo none)
  if [ "$last" != "$today" ] && [ "$(minutes "$(date -u +%H:%M)")" -ge "$DAILY_MIN" ]; then
    run_daily
  fi
  # Sleep in short steps so `docker stop` (SIGTERM) ends the loop within a second.
  i=0
  while [ "$stop" = 0 ] && [ "$i" -lt 60 ]; do sleep 1; i=$((i + 1)); done
done
kill -TERM "$wal_pid" 2>/dev/null || true
wait "$wal_pid" 2>/dev/null || true
log 'backup loop stopped'
