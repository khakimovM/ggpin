# shellcheck shell=bash
# Sourced by preflight.sh right after preflight-select.sh (not run on its own). READ-ONLY. P11-S5
# round 4 (SA S5D-1/S5D-2, CR): the static compose verdicts come from compose's OWN rendering, not
# from a hand-written YAML reader. Compose runs as deploy runs it (env -i, -p, --env-file, every -f),
# `config --format json` goes through a pipe straight into python3 -I preflight-facts.py, and only
# facts come out (key NAMES, URL user names, images, uids, paths). Nothing rendered touches disk.
# Round 5 (CR #1-#3, SA S5E-1..5): every profile is rendered (--profile '*', as deploy renders it),
# preflight-facts.py holds an ALLOWLIST of service keys, mounts and networks, each image must be the
# one compose.env names for it, and compose.env may not steer compose (COMPOSE_*/DOCKER_*).
# Sets CF_WORKER_IMAGE, CF_PG_USER and CF_PG_DB for runtime, access, roles and live.

CF_WORKER_IMAGE=""; CF_PG_USER=""; CF_PG_DB=""; CFACTS=""
CF_DIR=$(dirname "$COMPOSE_FILE")
fx() { printf '%s\n' "$CFACTS" | awk -F'\t' -v t="$1" -v s="${2:-}" '$1 == t && (s == "" || $2 == s)'; }
# The compose.env key that names each service's image, and the ggpin repository it must come from.
image_key() {
  case "$1" in
    api|web|admin|migrate|proxy) printf '%s_IMAGE\n' "${1^^}" ;;
    worker|bankfeed) echo WORKER_IMAGE ;;
    backup|backup-init|backup-restore) echo BACKUP_IMAGE ;;
    monitor|monitor-init) echo MONITOR_IMAGE ;;
    postgres) echo POSTGRES_IMAGE ;;
    redis) echo REDIS_IMAGE ;;
  esac
}
image_name() {
  case "$1" in
    api|web|admin|migrate|proxy) echo "ggpin-$1" ;;
    worker|bankfeed) echo ggpin-worker ;;
    backup|backup-init|backup-restore) echo ggpin-backup ;;
  esac
}
# The ${KEY:-default} of the repo's own three compose files (postgres, redis, monitor), never an overlay's.
repo_default() {
  cat "$CF_DIR/compose.prod.yml" "$CF_DIR/backup/compose.backup.yml" "$CF_DIR/monitor/compose.monitor.yml" 2>/dev/null \
    | grep -o -E "\\\$\\{$1:-[^}]+\\}" | sed -E "s/^\\\$\\{$1:-//; s/\\}$//" | sort -u
}

section "Compose project as compose renders it (docker compose config --format json; SA S5D-1, S5E-1..5)"
cf_args=()
for cf in "${COMPOSE_FILES[@]}"; do cf_args+=(-f "$cf"); done
# No --compose: the list came from compose.env (preflight.sh). CR r7 #3: never a silent fallback.
case "${CF_FROM_ENV:-}" in
  missing) fail "no --compose and no COMPOSE_FILE in compose.env: set COMPOSE_FILE (deploy/env/compose.env.example)" ;;
  odd) fail "compose.env writes COMPOSE_FILE with export or spaces: write COMPOSE_FILE=<file>:<file> (one form for compose and deploy)" ;;
esac
# Root-owned and not group/other-writable, the path and every directory up to / (SA S5F-4, CR r7 #7).
root_only() {
  local p=$1 ou om
  while [ -e "$p" ]; do
    read -r ou om <<<"$(stat -c '%u %a' -- "$p")"
    { [ "$ou" = 0 ] && [ $((8#$om & 8#022)) -eq 0 ]; } || { fail "$2: $p is uid $ou mode $om (expected root, no g+w/o+w)"; return 1; }
    [ "$p" = / ] && return 0; p=$(dirname -- "$p")
  done
}
for cf in "$CF_DIR"/compose.prod.yml "$CF_DIR"/backup/compose.backup.yml "$CF_DIR"/monitor/compose.monitor.yml "$CF_DIR"/env/*.example; do
  [ -e "$cf" ] && root_only "$cf" "repo file"
done
if [ -r "$ENV_DIR/compose.env" ]; then
  # Compose reads COMPOSE_PROFILES, COMPOSE_PROJECT_NAME, DOCKER_HOST, ... from --env-file too: such
  # a line would change what deploy starts (SA S5E-2). Only COMPOSE_FILE (deploy.sh reads it).
  steer=$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?((COMPOSE|DOCKER)_[A-Za-z0-9_]*)[[:space:]]*[=:].*/\2/p' "$ENV_DIR/compose.env" \
    | grep -v -x COMPOSE_FILE | sort -u | paste -sd' ' -)
  if [ -z "$steer" ]; then pass "compose.env sets no COMPOSE_*/DOCKER_* other than COMPOSE_FILE"
  else fail "compose.env sets $steer (compose would read it: profiles, project, daemon); only COMPOSE_FILE belongs there"; fi
fi
# SA r8 M-A, I-A: compose reads `export NAME=`, `NAME: v` and `NAME = v` too (the last one wins) while
# the value checks read NAME= only. Every line: empty, a # comment or NAME=value. Number + name only.
for lf in "$ENV_DIR/compose.env" "$ENV_DIR/api.env" "$ENV_DIR/worker.env" "$ENV_DIR/bankfeed.env" "$ENV_DIR/migrate.env" "$ENV_DIR/pins/bank-bots"; do
  [ -r "$lf" ] || continue
  # SA r10 F2: a NUL or another control byte (tab and newline aside) turns grep's lint into "binary": FAIL.
  if [ "$(tr -d '\t\n\040-\176\200-\377' < "$lf" | wc -c)" -ne 0 ]; then fail "$lf holds a NUL or control byte: rewrite it"; continue; fi
  # ENV_LINE_RE (preflight-select.sh): blank, # comment, NAME=value (CR r8 #10, r9 #4/#5, SA r10 F1).
  nums=$(grep -a -n -v -E "$ENV_LINE_RE" "$lf" | cut -d: -f1; exit "${PIPESTATUS[0]}"); rc=$?
  if [ "$rc" -gt 1 ]; then fail "$lf: lint failed (grep exit $rc): unproven"; continue; fi
  odd=$(printf '%s\n' "$nums" | sed '/^$/d' | while read -r ln; do
    printf '%s(%s) ' "$ln" "$(shown_name "$(sed -n "${ln}p" "$lf" | sed -E 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*).*/\2/')")"; done)
  if [ -z "$odd" ]; then pass "$lf: plain NAME=value lines"
  else fail "$lf line(s) ${odd% }: not NAME=value (export, ':', spaces or an inline ' #' are read differently by compose): write NAME=value"; fi
done
for cf in "${COMPOSE_FILES[@]}"; do
  # include:/extends: pull in files that no --compose names (SA S5E-9); compose merges them silently.
  if [ -r "$cf" ] && grep -v -E '^[[:space:]]*#' "$cf" | grep -q -E "(^|[[:space:]{,\"'])[\"']?(include|extends)[\"']?[[:space:]]*:"; then
    fail "$cf uses include: or extends: (every compose file must be named with --compose)"
  fi
done
if [ "${PRE_ENV:-0}" = 1 ]; then   # preflight-select.sh: --before-pull, no env file yet (CR r9 #1)
  warn "--before-pull and no api/worker/bankfeed/migrate.env yet: the rendered compose is checked after README-3 (run preflight again)"
  return 0
fi
if [ ! -r "$COMPOSE_FILE" ]; then fail "base compose file $COMPOSE_FILE not readable: no compose verdict is possible"
elif [ ! -r "$ENV_DIR/compose.env" ]; then fail "$ENV_DIR/compose.env not readable: compose cannot be rendered"
elif ! command -v python3 >/dev/null 2>&1; then fail "python3 missing: the rendered compose config cannot be read (apt install python3)"
elif ! have docker; then fail "docker missing: the compose config cannot be rendered"
else
  # Without GGPIN_* in the environment: what compose.env itself says is rendered, as for every
  # `$C ...` command of the runbooks. stderr is dropped (it may quote a line); a failure is a FAIL.
  # --profile '*': migrate (deploy.sh step 6), backup-restore (profile restore) and any other
  # profiled service are judged too (CR #2).
  dcfg() {
    env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root docker compose -p "$PROJECT" --profile '*' \
      --env-file "$ENV_DIR/compose.env" "${cf_args[@]}" config --format json "$@" 2>/dev/null
  }
  # The repo's own files among them (round 6, SA S5F-2): the project must equal their render.
  rcf_args=(); rdir=$(readlink -f -- "$CF_DIR")
  for cf in "${COMPOSE_FILES[@]}"; do
    case "$(readlink -f -- "$cf")" in "$rdir/compose.prod.yml"|"$rdir/backup/compose.backup.yml"|"$rdir/monitor/compose.monitor.yml") rcf_args+=(-f "$cf") ;; esac
  done
  # SA I-1: the repo render always holds compose.prod.yml (else it would compare against nothing).
  case " ${rcf_args[*]} " in *"/compose.prod.yml "*) ;; *) fail "the --compose list has no $CF_DIR/compose.prod.yml: no repo render to compare with"; rcf_args=(-f /nonexistent) ;; esac
  rcfg() {
    env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root docker compose -p "$PROJECT" --profile '*' \
      --env-file "$ENV_DIR/compose.env" "${rcf_args[@]}" config --format json --no-env-resolution 2>/dev/null
  }
  # Each script ends with END; a crash prints only the exception type (CR r6 #7).
  f1=$(python3 -I "$HERE/preflight-facts.py" <(dcfg) <(dcfg --no-env-resolution) "$CF_DIR" "$PROJECT" 2>/dev/null)
  f2=$(python3 -I "$HERE/preflight-envfacts.py" <(dcfg) <(dcfg --no-env-resolution) <(rcfg) "$CF_DIR" "$ENV_DIR" 2>/dev/null)
  CFACTS="$f1
$f2"
  if [ "$(printf '%s\n' "$f1" | tail -n 1)" != END ] || [ "$(printf '%s\n' "$f2" | tail -n 1)" != END ]; then
    while IFS=$'\t' read -r _ msg; do [ -n "$msg" ] && fail "compose: $msg"; done <<EOF
$(fx ERR)
EOF
    fail "compose facts incomplete (config or python3 failed): run it by hand: sudo docker compose -p $PROJECT --profile '*' --env-file $ENV_DIR/compose.env ${cf_args[*]} config -q"
    CFACTS=""
  fi
fi

if [ -n "$CFACTS" ]; then
  nerr=0
  while IFS=$'\t' read -r _ msg; do [ -n "$msg" ] && { fail "compose: $msg"; nerr=$((nerr + 1)); }; done <<EOF
$(fx ERR)
EOF
  [ "$nerr" -eq 0 ] && pass "every service key, mount, network, command and healthcheck is one of the repo's (allowlist)"
  proj=$(fx PROJECT | cut -f2)
  [ "$proj" = "$PROJECT" ] || fail "rendered project name '$proj', expected $PROJECT"
  # shellcheck disable=SC2034  # read by preflight-access.sh and preflight-live.sh, sourced after this file
  CF_PG_USER=$(fx PG POSTGRES_USER | cut -f3 | tail -n 1)
  # shellcheck disable=SC2034  # read by preflight-access.sh and preflight-live.sh, sourced after this file
  CF_PG_DB=$(fx PG POSTGRES_DB | cut -f3 | tail -n 1)
  prefix=$(env_value GGPIN_REGISTRY_PREFIX)
  [ -n "$prefix" ] || fail "compose.env has no GGPIN_REGISTRY_PREFIX: the ggpin images cannot be tied to the registry"
  svcs=$(fx SVC | cut -f2)
  for s in proxy api web admin worker bankfeed migrate postgres redis; do
    printf '%s\n' "$svcs" | grep -qx "$s" || fail "service $s missing from the rendered project"
  done
  while read -r svc; do
    [ -n "$svc" ] || continue
    want=$(expected_user "$svc")
    if [ -z "$want" ]; then fail "rendered service '$svc' is not a known ggpin service (no uid, no secret rule)"; continue; fi
    # Image: pinned by digest (D-73 (5)) and exactly the compose.env value of its key (SA S5E-4).
    img=$(fx IMAGE "$svc" | cut -f3); key=$(image_key "$svc")
    if printf '%s' "$img" | grep -q -E '^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$'; then pass "$svc image pinned by digest"
    else fail "$svc image '$img' is not <repo>@sha256:<64 hex>"; fi
    ival=$(env_value "$key"); src="compose.env $key"
    if [ -z "$(image_name "$svc")" ]; then
      # postgres, redis, monitor: an override in compose.env keeps the repo default's repository (CR r6 #3).
      rdef=$(repo_default "$key")
      [ -z "$ival" ] || [ "$(image_repo "$ival")" = "$(image_repo "$rdef")" ] \
        || fail "$svc image repository '$(image_repo "$ival")' is not the repo default's $(image_repo "$rdef")"
      [ -n "$ival" ] || { ival=$rdef; src="the repo default of $key"; }
    fi
    if [ -n "$ival" ] && [ "$img" = "$ival" ]; then pass "$svc image = $src"
    else fail "$svc image '$img' is not $src ('${ival:-unset}'): an overlay or a second line changed it"; fi
    if [ -n "$(image_name "$svc")" ] && [ "$(image_repo "$img")" != "$prefix/$(image_name "$svc")" ]; then
      fail "$svc image repository '$(image_repo "$img")' is not ${prefix:-<GGPIN_REGISTRY_PREFIX>}/$(image_name "$svc")"
    fi
    # User (H-1).
    got=$(fx USER "$svc" | cut -f3)
    case " $COMPOSE_USER_REQUIRED " in *" $svc "*) req=1 ;; *) req=0 ;; esac
    if [ "$got" = "$want" ]; then pass "$svc user: $got"
    elif [ "$got" = - ] && [ "$req" -eq 0 ]; then pass "$svc: no user:, the image's USER applies (expected $want, checked when running)"
    else fail "$svc user: '$got', expected $want"; fi
    # Secrets: exactly its own, each from <secrets-dir>/<file> (full path, not a basename).
    sg=""
    while IFS=$'\t' read -r _ _ src file target; do
      [ -n "$src" ] || continue
      sg="$sg $src"
      [ "$file" = "$SECRETS_DIR/$(secret_host_file "$src")" ] || secret_unset_ok "$src" "$file" || fail "$svc secret $src comes from '$file', expected $SECRETS_DIR/$(secret_host_file "$src")"
      case "$target" in -|"/run/secrets/$src") ;; *) fail "$svc secret $src is mounted at '$target', expected /run/secrets/$src" ;; esac
    done <<EOF
$(fx SECRET "$svc")
EOF
    sg=$(printf '%s' "$sg" | words); sw=$(expected_secrets "$svc")
    if [ "$sg" = "$sw" ]; then pass "$svc secrets: ${sg:-none}"; else fail "$svc secrets: '${sg:-none}', expected '${sw:-none}'"; fi
    # env_file: api/worker/bankfeed/migrate exactly <env-dir>/<svc>.env, every other service none.
    eg=$(fx ENVFILE "$svc" | cut -f3 | sort -u | paste -sd' ' -)
    case "$svc" in api|worker|bankfeed|migrate) ew="$ENV_DIR/$svc.env" ;; *) ew="" ;; esac
    if [ "$eg" = "$ew" ]; then pass "$svc env_file: ${eg:-none}"; else fail "$svc env_file: '${eg:-none}', expected '${ew:-none}'"; fi
    # Environment NAMES compose really passes (compose.env interpolation and env files included).
    bad=""
    for name in $(fx ENVKEY "$svc" | cut -f3); do env_name_bad "$svc" "$name" && bad="$bad $(shown_name "$name")"; done
    if [ -z "$bad" ]; then pass "$svc environment: no foreign secret name"; else fail "$svc environment has:$bad"; fi
    # URL users: DATABASE_URL / REDIS_URL only where the matrix says, with its role, and present
    # there (no user = libpq's PGUSER chooses); no '?' (query parameters override the userinfo);
    # no other URL may carry userinfo. Only known role names are printed (facts.py).
    wdb=""; wredis=""
    read -r _ wdb wredis <<<"$(printf '%s\n' "$ACCESS_MATRIX" | awk -v s="$svc" '$1 == s')"
    for k in $(fx URLQUERY "$svc" | cut -f3); do fail "$svc $k has a '?' (?user=/&password= would override the URL's user; SA S5E-5)"; done
    if [ -n "$wdb" ] && [ -z "$(fx URLUSER "$svc" | awk -F'\t' '$3 == "DATABASE_URL"')" ]; then
      fail "$svc DATABASE_URL has no user (expected $wdb)"
    fi
    if [ -n "$wredis" ] && [ "$wredis" != - ] && [ -z "$(fx URLUSER "$svc" | awk -F'\t' '$3 == "REDIS_URL"')" ]; then
      fail "$svc REDIS_URL has no user (expected $wredis)"
    fi
    while IFS=$'\t' read -r _ _ key scheme user; do
      [ -n "$key" ] || continue
      case "$key" in
        DATABASE_URL) if [ -z "$wdb" ] || [ "$user" != "$wdb" ]; then
          fail "$svc DATABASE_URL user '$user' (expected ${wdb:-no DATABASE_URL here}; never the superuser)"; fi ;;
        REDIS_URL) if [ -z "$wredis" ] || [ "$wredis" = - ] || [ "$user" != "$wredis" ]; then
          fail "$svc REDIS_URL user '$user' (expected ${wredis:-no REDIS_URL here})"; fi ;;
        *) fail "$svc $key is a $scheme URL with userinfo (credentials belong in files)" ;;
      esac
    done <<EOF
$(fx URLUSER "$svc")
EOF
    for k in $(fx LITERALCRED "$svc" | cut -f3); do fail "$svc $k: a literal user:password URL in a compose file or compose.env"; done
  done <<EOF
$svcs
EOF
  # Bind sources (each already one of its service's allowed paths): no symlink on the way (SA
  # S5E-3), never reaching the secrets or env directory, and a deploy-dir file must exist (else
  # Docker creates a directory there).
  while IFS=$'\t' read -r _ svc src; do
    [ -n "$src" ] || continue
    if [ -e "$src" ] || [ -L "$src" ]; then
      real=$(readlink -f -- "$src" 2>/dev/null)
      [ "$real" = "$src" ] || fail "$svc bind source $src is (or passes through) a symlink to '${real:-?}'"
    fi
    case "$src" in "$CF_DIR"/*) [ -f "$src" ] || fail "$svc bind source $src is not a regular file" ;; esac
    root_only "$src" "$svc bind source"
    reaches_ggpin_dir "$(norm_path "$src")" && fail "$svc binds '$src', which reaches $SECRETS_DIR / $ENV_DIR (secrets go through secrets:)"
  done <<EOF
$(fx BIND)
EOF
  while IFS=$'\t' read -r _ name _; do [ -n "$name" ] && fail "secret $name is not a plain file secret"; done <<EOF
$(fx SECRETDEF)
EOF
  # Worker roles (D-76): one image, two roles, never disabled by a profile or restart: "no".
  wi=$(fx IMAGE worker | cut -f3); bi=$(fx IMAGE bankfeed | cut -f3)
  # shellcheck disable=SC2034  # CF_WORKER_IMAGE is read by preflight-roles.sh, sourced after this file
  if [ -n "$wi" ] && [ "$wi" = "$bi" ]; then pass "worker and bankfeed run one image"; CF_WORKER_IMAGE=$wi
  else fail "worker image '$wi' and bankfeed image '$bi' differ (one image, two roles)"; fi
  for pair in worker:fulfillment bankfeed:bankfeed; do
    s=${pair%%:*}; r=$(fx ROLE "$s" | cut -f3 | tail -n 1)
    if [ "$r" = "${pair#*:}" ]; then pass "$s WORKER_ROLE=$r"; else fail "$s WORKER_ROLE='${r:-unset}', expected ${pair#*:}"; fi
    [ -z "$(fx PROFILES "$s")" ] || fail "$s has profiles: (pre-D-76: bankfeed was disabled by profile)"
    [ -z "$(fx RESTARTNO "$s")" ] || fail "$s has restart: \"no\" (pre-D-76 compose)"
  done
  # A running ggpin service that the rendered project does not define (an overlay left out).
  while read -r cname svc; do
    case "$cname $svc" in ' '*|*' -'|*' ') continue ;; esac
    printf '%s\n' "$svcs" | grep -qx "$svc" || fail "$cname runs service $svc, which no --compose file defines: pass its overlay (SA D-4)"
  done <<EOF
$GGPIN_CONTAINERS
EOF
fi
