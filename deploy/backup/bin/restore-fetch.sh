#!/bin/sh
# Fetch one snapshot from the restic repository into a directory (P11-S9 restores and drills).
#   restore-fetch.sh <dump|base|wal|redis> <target-dir> [snapshot-id|latest]
# Prints the restored directory. Verifies SHA256SUMS when the snapshot has one (dumps).
set -eu
# shellcheck source=backup-lib.sh
. /opt/backup/bin/backup-lib.sh

tag=${1:?usage: restore-fetch.sh <dump|base|wal|redis> <target-dir> [snapshot]}
target=${2:?target directory required}
snap=${3:-latest}
case $tag in dump|base|wal|redis) ;; *) die "unknown tag: $tag" ;; esac
case $snap in latest|[0-9a-f]*) ;; *) die "bad snapshot id" ;; esac
check_repo
mkdir -p "$target"

# --no-cache: backup-restore keeps its cache on a 256 MB tmpfs; a restore reads each pack once, so
# a cache buys nothing and a large base backup would fill the tmpfs (code review #12).
restic restore --no-cache "$snap" --host "$BACKUP_HOST_TAG" --tag "$tag" --target "$target" --quiet
# Snapshots keep their source paths (/scratch/dump, /scratch/base, /wal-archive, /scratch/redis).
case $tag in
  wal) dir="$target${WAL_ARCHIVE_DIR:-/wal-archive}" ;;
  *) dir="$target$BACKUP_SCRATCH_DIR/$tag" ;;
esac
[ -d "$dir" ] || die "snapshot has no $dir"
if [ -f "$dir/SHA256SUMS" ]; then
  (cd "$dir" && sha256sum -c -s SHA256SUMS) || die 'SHA256SUMS mismatch'
fi
restic snapshots --no-cache "$snap" --host "$BACKUP_HOST_TAG" --tag "$tag" --compact >&2
printf '%s\n' "$dir"
