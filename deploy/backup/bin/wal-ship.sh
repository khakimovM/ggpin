#!/bin/sh
# Ship the WAL archive off-site (P11-S9; RPO <= 5 min with archive_timeout = 60 s and this run every
# minute). Each run stores the whole local archive directory in restic (tag wal): restic uploads
# only new segments, and every snapshot holds every segment since the previous base backup, so
# "latest base + latest wal snapshot" always restores to the newest point.
# Local pruning keeps the segments from the PREVIOUS base backup's start on (two bases of history).
# Files are <name>.gz (archive-wal.sh) or a plain <name> archived before compression; names below are
# compared without the .gz. One run at a time (wal.lock): the loop's own WAL cycle and the PITR
# runbook's final ship may meet; the restic repository lock waits (--retry-lock, backup-lib.sh).
set -eu
# shellcheck source=backup-lib.sh
. /opt/backup/bin/backup-lib.sh

kind=wal
dir=${WAL_ARCHIVE_DIR:-/wal-archive}
check_repo
fail() { mark_err "$kind" "$1"; die "$1"; }
exec 7>"$BACKUP_SCRATCH_DIR/wal.lock"
if ! flock -n 7; then
  log "wal: waiting for the wal lock (another wal-ship run)"
  timeout 600 flock -x 7 || fail 'wal-lock-timeout'
fi

# The server side, in one query (one of ggpin_backup's 3 connections): a failing archive_command
# keeps WAL in pg_wal (disk fills) and stops the RPO clock; the name of the last archived file
# (idle check below); and the permanent replication slots (none is part of the design: a slot whose
# consumer is gone keeps WAL until max_slot_wal_keep_size, security audit M-1). pg_stat_archiver
# and pg_replication_slots are readable by every role. A slot is reported through the archiver
# state (no alert kind of its own): its detail names it.
st=$(q -F '|' -c "SELECT CASE WHEN a.last_failed_time > coalesce(a.last_archived_time, 'epoch') THEN 'failing' ELSE 'ok' END, coalesce(a.last_archived_wal, '-'), (SELECT count(*) FROM pg_replication_slots s WHERE NOT s.temporary) FROM pg_stat_archiver a" 2>/dev/null) || st='unreachable|-|-'
arch=${st%%|*}
rest=${st#*|}
last_archived=${rest%%|*}
slots=${rest#*|}
case $arch in
  ok)
    if [ "$slots" = 0 ]; then mark_ok archiver 'archive_command ok'
    else mark_err archiver "permanent-replication-slot count=$slots"; fi ;;
  *) mark_err archiver "archiver-$arch" ;;
esac

count=$(find "$dir" -maxdepth 1 -type f ! -name '.*' | wc -l | tr -d ' ')
newest=$(find "$dir" -maxdepth 1 -type f -name '[0-9A-F]*' ! -name '*.partial' | sort | tail -n 1)
newest=${newest##*/}
newest=${newest%.gz}
last="$BACKUP_STATE_DIR/wal.last_shipped"
if [ "$count" -eq 0 ]; then
  log 'wal: archive empty (archiving not started yet?)'
  exit 0
fi
if [ -f "$last" ] && [ "$(cat "$last")" = "$newest" ]; then
  # Nothing new since the last upload. An idle server writes no WAL and so switches no segment
  # (archive_timeout forces a switch only after some activity; code review D-4): no new file is
  # normal then. It counts as up to date only when the server says so: the archiver is not failing
  # and its last archived file is exactly the newest one shipped. Otherwise (archiver failing or
  # unreachable, a newer archived name not here yet) wal.ok ages and the monitor alerts at 15 min.
  if [ "$arch" = ok ] && [ "$last_archived" = "$newest" ]; then
    mark_ok "$kind" "up-to-date newest=$newest"
  fi
  exit 0
fi

repo_put_dir "$kind" "$dir" || fail 'restic-backup-failed'
printf '%s\n' "$newest" >"$last"
mark_ok "$kind" "segments=$count newest=$newest"

# Prune: segments older than the previous base's start WAL are in restic already (older wal
# snapshots) and no longer needed locally. Names compare as fixed-width hex (timeline+log+seg).
# pg-basebackup.sh writes base.prev_start_wal when a new base replaces the previous one.
prev="$BACKUP_STATE_DIR/base.prev_start_wal"
if [ -f "$prev" ]; then
  keep_from=$(cat "$prev")
  find "$dir" -maxdepth 1 -type f -name '[0-9A-F]*' | while read -r f; do
    seg=${f##*/}
    seg=${seg%%.*}
    # A string comparison: awk would compare 24-digit names as lossy floats unless forced.
    if [ "${#seg}" -eq 24 ] && awk -v a="$seg" -v b="$keep_from" 'BEGIN { exit !((a "") < (b "")) }'; then
      rm -f "$f"
    fi
  done
fi
