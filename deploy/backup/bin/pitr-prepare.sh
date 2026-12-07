#!/bin/sh
# Prepare a PostgreSQL data directory for point-in-time recovery (P11-S9, DISASTER.md "PITR").
# Runs in the backup image as uid 70 (compose service backup-restore) after restore-fetch.sh has
# put a base snapshot and a wal snapshot under <restore-root>:
#   pitr-prepare.sh <restore-root> <empty-pgdata-dir> [target-time]
#     empty-pgdata-dir: may be a volume root (DISASTER.md: <project>_pgdata_restored at /pgdata, which
#       deploy/backup/compose.pitr.yml then mounts as the server's PGDATA).
#     target-time: '2026-12-01 10:15:00+00' (UTC), or empty = replay every archived segment.
# Extracts base.tar and pg_wal.tar, checks the backup with pg_verifybackup (plain format, SHA-256
# manifest), then writes recovery.signal + restore_command (gunzip -c for <name>.gz, cp for an
# uncompressed <name>). The server that starts on this
# directory must see <restore-root> at the SAME path (restore_command copies from there).
set -eu
root=${1:?usage: pitr-prepare.sh <restore-root> <empty-pgdata-dir> [target-time]}
pgdata=${2:?pgdata dir required}
target=${3:-}

base=$(find "$root" -type f -name base.tar | head -n 1)
[ -n "$base" ] || { echo "pitr-prepare: no base.tar under $root" >&2; exit 1; }
bdir=$(dirname "$base")
wal=$(find "$root" -type d -name wal-archive | head -n 1)
[ -n "$wal" ] || { echo "pitr-prepare: no wal-archive under $root" >&2; exit 1; }
[ -z "$(ls -A "$pgdata" 2>/dev/null)" ] || { echo "pitr-prepare: $pgdata is not empty" >&2; exit 1; }
case $target in *[!0-9:\ +.-]*) echo "pitr-prepare: bad target time" >&2; exit 2 ;; esac

mkdir -p "$pgdata"
chmod 0700 "$pgdata"
tar -xf "$base" -C "$pgdata"
tar -xf "$bdir/pg_wal.tar" -C "$pgdata/pg_wal"
pg_verifybackup -q -m "$bdir/backup_manifest" "$pgdata" || { echo "pitr-prepare: pg_verifybackup failed" >&2; exit 1; }

# The archive itself (code review #4): every compressed file intact, and the base's timeline
# continuous from the base's start segment to its newest one. postgres takes the first missing
# segment for the end of the archive and promotes there, so a hole would silently lose data.
# Names: <timeline 8><log 8><segment 8> hex, 256 segments of 16 MB per log (the default size).
bad=$(find "$wal" -type f -name '*.gz' | while read -r f; do gzip -t "$f" 2>/dev/null || printf '%s ' "${f##*/}"; done)
[ -z "$bad" ] || { echo "pitr-prepare: STOP: corrupt compressed WAL: $bad" >&2; exit 1; }
start=$(sed -n 's/^START WAL LOCATION: .*(file \([0-9A-F]\{24\}\))$/\1/p' "$pgdata/backup_label")
[ -n "$start" ] || { echo "pitr-prepare: STOP: no START WAL file in backup_label" >&2; exit 1; }
tl=$(printf '%s' "$start" | cut -c1-8)
names=$( (find "$wal" -type f; find "$pgdata/pg_wal" -maxdepth 1 -type f) | sed 's#.*/##; s/\.gz$//' |
  grep -E '^[0-9A-F]{24}$' | sort -u)
nextseg() {
  l=$((0x$(printf '%s' "$1" | cut -c9-16)))
  g=$((0x$(printf '%s' "$1" | cut -c17-24) + 1))
  if [ "$g" -gt 255 ]; then g=0; l=$((l + 1)); fi
  printf '%s%08X%08X' "$tl" "$l" "$g"
}
last=$start
while printf '%s\n' "$names" | grep -qx "$(nextseg "$last")"; do last=$(nextseg "$last"); done
after=$(printf '%s\n' "$names" | grep "^$tl" | awk -v l="$last" '($0 "") > (l "")' | head -n 1)
[ -z "$after" ] || { echo "pitr-prepare: STOP: WAL hole after $last (next present: $after)" >&2; exit 1; }
# A later timeline in the archive (an older base after a newer PITR): its continuity is not
# checked here and the replay end is not compared (expected-last=-).
newer=$(printf '%s\n' "$names" | awk -v t="$tl" 'substr($0, 1, 8) > t' | head -n 1)
expected=$last
if [ -n "$target" ] || [ -n "$newer" ]; then expected=-; fi

{
  printf "\n# --- pitr-prepare.sh %s ---\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # archive-wal.sh stores <name>.gz; files archived before compression are plain <name>.
  # No single quote inside (the setting is single-quoted); a missing file fails = end of archive.
  printf "restore_command = 'if [ -f \"%s/%%f.gz\" ]; then gunzip -c \"%s/%%f.gz\" > \"%%p\"; else cp \"%s/%%f\" \"%%p\"; fi'\n" "$wal" "$wal" "$wal"
  if [ -n "$target" ]; then
    printf "recovery_target_time = '%s'\n" "$target"
  fi
  printf "recovery_target_action = 'promote'\n"
  # The restored server must not archive into the production archive before someone decides.
  # A second line only: settings on the postgres command line win over this file, so the server
  # starts with compose.pitr.yml (no archive settings), never with compose.backup.yml's command.
  printf "archive_mode = 'off'\n"
} >>"$pgdata/postgresql.auto.conf"
touch "$pgdata/recovery.signal"
echo "pitr-prepare: base $(sed -n 's/^START TIME: //p' "$pgdata/backup_label"), $(find "$wal" -type f | wc -l | tr -d ' ') archived files, continuous $start..$last, target ${target:-end of archive}, expected-last=$expected"
