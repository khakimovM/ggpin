#!/bin/sh
# PostgreSQL archive_command (P11-S9). Runs INSIDE the postgres container as uid 70, mounted
# read-only by deploy/backup/compose.backup.yml; uses only busybox (gzip, cmp, fsync, mv).
#   archive_command = 'sh /opt/backup/archive-wal.sh "%p" "%f"'   (deploy/backup/compose.backup.yml)
# Stores one finished WAL file (segment, .history, .backup) gzip-compressed as <name>.gz in the
# shared wal_archive volume, durably (fsync, then an atomic rename), so the backup container ships
# it off-site within a minute. A segment forced out by archive_timeout on a quiet server is mostly
# zeros: 16 MB raw, a few KB compressed (code review #4). Exit 0 only when the file is safely
# stored; any other exit makes PostgreSQL keep it and retry.
# Readers take both forms: <name>.gz, and <name> as archived before compression (pitr-prepare.sh).
set -eu
src=$1
name=$2
dir=${WAL_ARCHIVE_DIR:-/wal-archive}
dst="$dir/$name.gz"

case $name in
  */*|.*|'') echo "archive-wal: refusing name '$name'" >&2; exit 2 ;;
esac

# Already archived (a retry after a crash between rename and PostgreSQL's bookkeeping, or a .history
# file archived by the PITR runbook): success only if it is the same content. A different file of
# the same name is a timeline mix-up; fail loudly so the archive never holds the wrong WAL.
if [ -f "$dst" ]; then
  if gzip -dc "$dst" | cmp -s - "$src"; then exit 0; fi
  echo "archive-wal: $name already archived with different content" >&2
  exit 1
fi
if [ -f "$dir/$name" ]; then
  if cmp -s "$src" "$dir/$name"; then exit 0; fi
  echo "archive-wal: $name already archived (uncompressed) with different content" >&2
  exit 1
fi

tmp="$dir/.$name.gz.part"
gzip -c "$src" >"$tmp"
fsync "$tmp"
mv -f "$tmp" "$dst"
fsync "$dir"
