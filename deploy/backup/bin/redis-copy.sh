#!/bin/sh
# Daily Redis copy (P11-S9): the RDB snapshot and the AOF directory from the redisdata volume
# (mounted read-only), stored encrypted in restic (tag redis). Redis state is secondary: queues and
# caches are re-derived from Postgres by the reconcilers; the copy shortens recovery and keeps job
# history. The RDB file is replaced by rename, so a copy is always a whole snapshot; a torn AOF tail
# is accepted by Redis on load (aof-load-truncated yes, the default).
set -eu
# shellcheck source=backup-lib.sh
. /opt/backup/bin/backup-lib.sh

kind=redis
src=${REDIS_DATA_DIR:-/redis-data}
check_repo
work="$BACKUP_SCRATCH_DIR/redis"
rm -rf "$work"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
fail() { mark_err "$kind" "$1"; die "$1"; }

[ -f "$src/dump.rdb" ] || [ -d "$src/appendonlydir" ] || fail 'no-redis-files'
[ -f "$src/dump.rdb" ] && cp -p "$src/dump.rdb" "$work/"
[ -d "$src/appendonlydir" ] && cp -Rp "$src/appendonlydir" "$work/"
size=$(du -sk "$work" | cut -f1)
repo_put_dir "$kind" "$work" || fail 'restic-backup-failed'
mark_ok "$kind" "kib=$size"
log "redis ok: ${size} KiB"
