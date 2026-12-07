#!/bin/sh
# Checks of the PITR switch (P11-S9, DISASTER.md "PITR" block 2; code review #1/#2, security audit
# D-M1). Runs in the backup image as uid 70 with both data directories mounted read-only:
#   pitr-check.sh guard <live-pgdata> <restored-pgdata>
#     The restored directory is a finished recovery, safe to become the live one: a cluster
#     (PG_VERSION), cleanly shut down after the promotion, no recovery.signal / backup_label left,
#     on a NEWER timeline than the live cluster; and the volume filesystem has room for the copy of
#     the live data plus the restored data (the switch keeps the old data in a new volume).
#   pitr-check.sh same <dir-a> <dir-b>
#     After a copy: same number of entries and the same total file bytes in both trees.
# Exit 0 = OK (one line on stdout), 1 = STOP (the reason on stderr), 2 = usage.
set -eu
stop() { echo "STOP: pitr-check: $*" >&2; exit 1; }
mode=${1:-}
a=${2:-}
b=${3:-}
if [ -z "$a" ] || [ -z "$b" ]; then echo 'usage: pitr-check.sh guard|same <dir-a> <dir-b>' >&2; exit 2; fi

tree() { # entries and file bytes of a directory tree: "<count> <bytes>"
  (cd "$1" && printf '%s %s\n' "$(find . | wc -l | tr -d ' ')" \
    "$(find . -type f -exec stat -c %s {} + | awk '{ s += $1 } END { printf "%.0f", s }')")
}
cd_field() { # pg_controldata field of a directory
  pg_controldata "$1" | sed -n "s/^$2: *//p"
}

case $mode in
  guard)
    live=$a restored=$b
    [ -f "$restored/PG_VERSION" ] || stop "$restored is not a cluster (no PG_VERSION)"
    [ ! -e "$restored/recovery.signal" ] || stop 'recovery.signal is still there: recovery did not finish'
    [ ! -e "$restored/backup_label" ] || stop 'backup_label is still there: recovery did not finish'
    state=$(cd_field "$restored" 'Database cluster state')
    [ "$state" = 'shut down' ] || stop "restored cluster state is '$state', not 'shut down'"
    rtl=$(cd_field "$restored" "Latest checkpoint's TimeLineID")
    ltl=$(cd_field "$live" "Latest checkpoint's TimeLineID")
    case "$rtl$ltl" in '' | *[!0-9]*) stop "cannot read the timelines (restored '$rtl', live '$ltl')" ;; esac
    [ "$rtl" -gt "$ltl" ] || stop "restored timeline $rtl is not newer than the live one ($ltl)"
    need=$(( $(du -sk "$live" | cut -f1) + $(du -sk "$restored" | cut -f1) ))
    free=$(df -Pk "$restored" | awk 'NR == 2 { print $4 }')
    [ "$free" -gt "$need" ] || stop "free space ${free} KB, the switch needs ${need} KB"
    echo "pitr-check: guard ok (restored timeline $rtl > live $ltl, shut down, free ${free} KB > ${need} KB)"
    ;;
  same)
    ta=$(tree "$a")
    tb=$(tree "$b")
    [ "$ta" = "$tb" ] || stop "copy differs: $a has $ta, $b has $tb (entries bytes)"
    echo "pitr-check: same ($ta entries bytes)"
    ;;
  *) echo 'usage: pitr-check.sh guard|same <dir-a> <dir-b>' >&2; exit 2 ;;
esac
