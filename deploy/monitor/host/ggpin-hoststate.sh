#!/bin/sh
# ggpin host-state writer (P11-S8 [A]). Runs on the VPS HOST as root from ggpin-hoststate.timer,
# so no container ever gets the Docker socket (root on the host). Writes, atomically, one line per
# container of the compose project for the ops monitor (deploy/monitor/checks.mjs readHostState):
#   service <TAB> status <TAB> health <TAB> restartCount <TAB> oomKilled <TAB> exitCode <TAB> memBytes
# and "# restore-quarantine" while /etc/<project>/restore-quarantine exists (backup/DISASTER.md):
# worker and bankfeed are down on purpose then, and the monitor says so instead of alerting.
# Only these fields: never `docker inspect` in full (it carries every container's environment,
# DATABASE_URL passwords included).
#   ggpin-hoststate.sh [project] [out-dir] [env-dir]
#     defaults: ggpin, /var/lib/ggpin-monitor/state, /etc/<project> (where the restore quarantine marker is)
set -eu
project=${1:-ggpin}
out=${2:-/var/lib/ggpin-monitor/state}
env_dir=${3:-/etc/$project}
case $project in *[!a-z0-9_-]*|'') echo "bad project name" >&2; exit 2 ;; esac

umask 022
mkdir -p "$out"
tmp="$out/.containers.tsv.$$"
trap 'rm -f "$tmp" "$tmp.mem"' EXIT

# Service containers only: a `compose run` one-off (backup-restore, a drill fetch, `run --rm
# monitor --test`) carries the service's label too and would otherwise stand in for, or hide, the
# real container of that service (code review m-1).
ids=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" \
  --filter label=com.docker.compose.oneoff=False)
# Memory in bytes per container id (docker stats prints "123.4MiB / 512MiB"; the first number).
: >"$tmp.mem"
if [ -n "$ids" ]; then
  # shellcheck disable=SC2086 # word splitting of the id list is intended
  docker stats --no-stream --no-trunc --format '{{.ID}}\t{{.MemUsage}}' $ids 2>/dev/null |
    awk -F'\t' '{
      split($2, a, " "); v = a[1]; n = v + 0; u = v; gsub(/[0-9.]/, "", u)
      m = 1
      if (u == "KiB" || u == "kB") m = 1024; else if (u == "MiB" || u == "MB") m = 1048576
      else if (u == "GiB" || u == "GB") m = 1073741824
      printf "%s\t%d\n", $1, n * m
    }' >"$tmp.mem" || true
fi

{
  printf '# at %s\n' "$(date -u +%s)"
  if [ -e "$env_dir/restore-quarantine" ] || [ -L "$env_dir/restore-quarantine" ]; then printf '# restore-quarantine\n'; fi
  for id in $ids; do
    line=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}	{{.State.Status}}	{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}	{{.RestartCount}}	{{.State.OOMKilled}}	{{.State.ExitCode}}' "$id" 2>/dev/null) || continue
    mem=$(awk -F'\t' -v id="$id" '$1 == id { print $2 }' "$tmp.mem")
    printf '%s\t%s\n' "$line" "${mem:--}"
  done
} >"$tmp"
chmod 0644 "$tmp"
mv -f "$tmp" "$out/containers.tsv"
