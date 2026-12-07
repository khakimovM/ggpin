#!/bin/sh
# Nightly physical base backup (P11-S9, PITR with the WAL archive): pg_basebackup over the
# replication protocol as ggpin_backup (LOGIN REPLICATION, D-77 amendment), tar format with its
# own WAL (-X stream over a TEMPORARY replication slot that ends with the run, so the base
# restores even without the archive), a SHA-256 manifest checked by pg_verifybackup, then stored
# encrypted in restic (tag base). Plain files live in the scratch volume only during this run.
set -eu
# shellcheck source=backup-lib.sh
. /opt/backup/bin/backup-lib.sh

kind=base
fail() { mark_err "$kind" "$1"; die "$1"; }
check_repo
# Never next to a dump (pre-deploy or nightly): connection limit 3, code review D-2.
db_job_lock "$kind" || fail 'db-job-lock-timeout'
ts=$(stamp)
work="$BACKUP_SCRATCH_DIR/base"
rm -rf "$work"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
trap 'fail interrupted' INT TERM

started=$(now_epoch)
# --checkpoint=fast: start now instead of waiting for the next scheduled checkpoint (15 min).
pg_basebackup -D "$work/data" -Ft -X stream --checkpoint=fast --label="ggpin-$ts" \
  --manifest-checksums=SHA256 --no-password || fail 'pg_basebackup-failed'

# pg_verifybackup on PostgreSQL 16 reads plain-format backups only, so the manifest is checked
# after extraction by pitr-prepare.sh (every PITR restore and rehearsal, DISASTER.md "PITR"). Here: the expected files exist, non-empty.
for f in base.tar pg_wal.tar backup_manifest; do
  [ -s "$work/data/$f" ] || fail "missing-$f"
done
# The start WAL segment: the WAL shipper keeps local segments from here on (pruning boundary).
start_wal=$(tar -xOf "$work/data/base.tar" backup_label | sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]*\))$/\1/p')
[ -n "$start_wal" ] || fail 'no-start-wal'
printf '%s\n' "$start_wal" >"$work/START_WAL"
size=$(du -sk "$work/data" | cut -f1)

repo_put_dir "$kind" "$work" || fail 'restic-backup-failed'
# Pruning boundary for wal-ship.sh: local segments before the PREVIOUS base's start may go.
if [ -f "$BACKUP_STATE_DIR/base.start_wal" ]; then
  cp "$BACKUP_STATE_DIR/base.start_wal" "$BACKUP_STATE_DIR/base.prev_start_wal"
fi
printf '%s\n' "$start_wal" >"$BACKUP_STATE_DIR/base.start_wal"
took=$(($(now_epoch) - started))
mark_ok "$kind" "kib=$size seconds=$took start_wal=$start_wal"
log "base ok: ${size} KiB in ${took}s, start WAL $start_wal"
