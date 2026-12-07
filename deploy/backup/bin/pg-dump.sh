#!/bin/sh
# Nightly logical dump (P11-S9, D-73 (8)): pg_dump -Fc of the ggpin database plus its manifest
# (deploy/backup/sql/manifest.sql: row counts, ledger sums, balance digests) taken in the SAME
# snapshot, verified with pg_restore --list, then stored encrypted in the restic repository
# (tag dump). The plain dump exists only in the scratch volume for the length of this run.
set -eu
# shellcheck source=backup-lib.sh
. /opt/backup/bin/backup-lib.sh

kind=dump
db=${PGDATABASE:-ggpin}
# Extra restic tags (pre-deploy.sh: "pre-deploy,<reason>"): only [A-Za-z0-9._-] and commas.
extra=${DUMP_EXTRA_TAGS:-}
case $extra in *[!A-Za-z0-9._,-]*) die 'bad DUMP_EXTRA_TAGS' ;; esac
fail() { mark_err "$kind" "$1"; die "$1"; }
check_repo
# One database job at a time (backup-lib.sh db_job_lock): the nightly loop, a pre-deploy run and
# the nightly base backup never overlap (scratch volume, connection limit 3; code review D-2).
db_job_lock "$kind" || fail 'db-job-lock-timeout'
ts=$(stamp)
work="$BACKUP_SCRATCH_DIR/dump"
rm -rf "$work"
mkdir -p "$work/in"
session_pid=''
cleanup() {
  if [ -n "$session_pid" ]; then kill "$session_pid" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'fail interrupted' INT TERM

# 1. A REPEATABLE READ session exports its snapshot and stays open (fifo) while pg_dump and the
#    manifest read exactly that snapshot. A busy production database cannot drift between them.
mkfifo "$work/in/fifo"
q -d "$db" <"$work/in/fifo" >"$work/session.out" 2>"$work/session.err" &
session_pid=$!
exec 3>"$work/in/fifo"
printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&3
i=0
while [ ! -s "$work/session.out" ]; do
  i=$((i + 1))
  [ "$i" -le 300 ] || fail 'snapshot-timeout'
  kill -0 "$session_pid" 2>/dev/null || fail 'snapshot-session-died'
  sleep 0.1
done
snap=$(head -n 1 "$work/session.out")
case $snap in *[!0-9A-F-]*|'') fail 'bad-snapshot-id' ;; esac

# 2. Dump in that snapshot. -Z 0: restic compresses and deduplicates day to day.
out="$work/ggpin-$ts.dump"
started=$(now_epoch)
pg_dump -d "$db" -Fc -Z "${PG_DUMP_COMPRESS:-0}" --snapshot="$snap" -f "$out" || fail 'pg_dump-failed'

# 3. Manifest in the same snapshot (a second session importing it), then close the exporter.
{
  printf 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET TRANSACTION SNAPSHOT %s;\n' "'$snap'"
  printf '\\i %s/manifest.sql\nCOMMIT;\n' "$BACKUP_SQL_DIR"
} | q -d "$db" -F "$(printf '\t')" >"$work/manifest.tsv" || fail 'manifest-failed'
printf '%s\n' 'COMMIT;' '\q' >&3
exec 3>&-
wait "$session_pid" 2>/dev/null || true
session_pid=''

# 4. The archive must be readable end to end before it counts as a backup.
pg_restore --list "$out" >/dev/null || fail 'pg_restore-list-failed'
grep -q '^ledger_total' "$work/manifest.tsv" || fail 'manifest-incomplete'
size=$(wc -c <"$out" | tr -d ' ')
(cd "$work" && sha256sum "${out##*/}" manifest.tsv >SHA256SUMS)
rm -rf "$work/in" "$work/session.out" "$work/session.err"

# 5. Store encrypted.
repo_put_dir_id "$kind" "$work" "$extra" || fail 'restic-backup-failed'
took=$(($(now_epoch) - started))
mark_ok "$kind" "bytes=$size seconds=$took snapshot=$REPO_SNAPSHOT"
log "dump ok: $size bytes in ${took}s"
# The only stdout line: pre-deploy.sh reads the snapshot id from it.
printf 'snapshot=%s\n' "$REPO_SNAPSHOT"
