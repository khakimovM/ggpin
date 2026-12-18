# shellcheck shell=bash
# Shared by deploy/deploy.sh and deploy/rollback.sh (P11-S14). Sourced, never run. Owner runbook:
# deploy/RELEASE.md. Every function returns non-zero on failure; the callers stop at the first one.
# Switching and the running state: release-state.sh; smoke: release-smoke.sh; staging guard:
# release-staging.sh.
#
# Layout on the VPS (fixed; only the local rehearsal may override it, deploy/RELEASE.md §6):
#   /opt/ggpin                    compose.prod.yml, proxy/, postgres/, redis/, vps/, backup/, *.sh
#   /etc/<project>                compose.env, the service env files, secrets/
#   /var/lib/<project>/releases   current.env, previous.env, pending.env, history.log, lock
# Projects: `ggpin` = production, `ggpin-staging` = staging (deploy/COMPOSE.md "Commands");
# `ggpin-rehearsal*` = the local rehearsal only.

# BACKUP_IMAGE (deploy/backup, P11-S9) is an OPTIONAL manifest line: releases built before it have
# none, and rollback.sh must still take them. It is never one of IMAGE_KEYS: install_compose_env,
# env_holds, running_report and rollback.sh leave the backup alone; compose.env keeps the owner-set
# digest, switched by hand outside the backup window (deploy/vps/README-5.md). deploy.sh only pulls
# and checks it (backup_image_check).
IMAGE_KEYS="API_IMAGE WEB_IMAGE ADMIN_IMAGE WORKER_IMAGE MIGRATE_IMAGE PROXY_IMAGE"
OPTIONAL_IMAGE_KEYS="BACKUP_IMAGE"
OVERRIDES="GGPIN_DEPLOY_DIR GGPIN_ENV_DIR GGPIN_STATE_DIR GGPIN_COMPOSE_FILE GGPIN_BACKUP_CMD GGPIN_PREFLIGHT GGPIN_DOCKER_CONFIG STAGING_STATE_DIR"
WARNINGS=0

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
warn() { WARNINGS=$((WARNINGS + 1)); log "WARN $*"; }
fail() { log "FAIL $*"; return 1; }

# kv_get <file> <key>: the value of the LAST `key=` line (what compose and env_file use), or empty.
kv_get() { [ -r "$1" ] && awk -v k="$2" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' "$1"; }
# kv_count <file> <key>: how many `key=` lines.
kv_count() { awk -v k="$2" 'index($0, k "=") == 1 { n++ } END { print n + 0 }' "$1"; }
manifest_get() { kv_get "$1" "$2"; }
env_value() { kv_get "$COMPOSE_ENV" "$1"; }

# check_env_lines <file>: compose.env is plain KEY=value lines (CR #5, SA L-3). `export KEY=`, a
# leading space or `KEY = v` would be read one way by compose and another by kv_get. Only the
# line numbers are printed, never the values.
check_env_lines() {
  local bad
  # A value may not start with a quote, " or ' (compose strips quotes, kv_get does not) and no line
  # may carry a CR (a file edited on Windows: the CR would end up in the value; CR round 3 #9).
  local n=0 l cr=""
  # CRs found by bash itself: some grep builds (Git Bash) drop them before matching.
  while IFS= read -r l || [ -n "$l" ]; do n=$((n + 1)); case "$l" in *$'\r'*) cr="$cr$n"$'\n' ;; esac; done < "$1"
  bad=$( { grep -nvE "^([A-Z][A-Z0-9_]*=([^\"'].*)?|#.*|)\$" "$1" | cut -d: -f1; printf '%s' "$cr"; } | grep . | sort -un | paste -sd, -)
  [ -z "$bad" ] || { fail "$1: line(s) $bad are not KEY=value, # comment or empty"; return 1; }
  # COMPOSE_* / DOCKER_* change what compose reads or talks to: only COMPOSE_FILE (checked in
  # setup_paths) may be there, as deploy/vps/preflight.sh demands too (S5).
  bad=$(grep -nE '^(COMPOSE|DOCKER)_[A-Z0-9_]*=' "$1" | grep -v '^[0-9]*:COMPOSE_FILE=' | cut -d: -f1 | paste -sd, -)
  [ -z "$bad" ] || { fail "$1: line(s) $bad set COMPOSE_*/DOCKER_* (only COMPOSE_FILE is allowed)"; return 1; }
}

# check_env_dirs <compose.env> <project>: compose.env names exactly this project's env and secrets
# directories, so a staging deploy can never mount production's env files or secrets (SA H-1).
check_env_dirs() {
  local file=$1 project=$2 key want got
  for key in GGPIN_ENV_DIR GGPIN_SECRETS_DIR; do
    want=/etc/$project; [ "$key" = GGPIN_SECRETS_DIR ] && want=$want/secrets
    [ "$(kv_count "$file" "$key")" = 1 ] || { fail "$file must hold exactly one $key= line ($want)"; return 1; }
    got=$(kv_get "$file" "$key")
    [ "$got" = "$want" ] || { fail "$file: $key=$got, must be $want for project $project"; return 1; }
  done
  # Optional (D-108, D-115): staging must not mount production's keys either.
  for key in buypin_api_key voucher_enc_key voucher_hash_key voucher_enc_key_api; do
    got=$(kv_get "$file" "${key^^}_SOURCE"); want=/etc/$project/secrets/$key
    [ -z "$got" ] || [ "$got" = "$want" ] || { fail "$file: ${key^^}_SOURCE must be $want or unset"; return 1; }
  done
}

# trusted_env: outside the rehearsal PATH, HOME and DOCKER_CONFIG are fixed for this script and
# every docker call: the caller's (sudo -E) HOME/.docker would choose the compose plugin binary
# and the daemon (cli-plugins, cliPluginsExtraDirs, currentContext), a way to root (SA L-6). The
# docker config directory must be root's own: owner root, mode 0700. GGPIN_DOCKER_CONFIG exists
# for the unit test only and is refused outside a rehearsal like the other overrides.
trusted_env() {
  [ "$REHEARSAL" = 1 ] && return 0
  local dc=${GGPIN_DOCKER_CONFIG:-/root/.docker} st
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root DOCKER_CONFIG=$dc
  st=$(stat -c '%u %a' "$dc" 2>/dev/null) || { fail "docker config directory $dc missing (sudo docker login, RELEASE.md §1.4)"; return 1; }
  [ "$st" = "0 700" ] || { fail "docker config directory $dc must be owned by root with mode 0700 (now uid/mode: $st)"; return 1; }
}

# setup_paths <project> <rehearsal 0|1>: sets PROJECT, ENV_NAME, the paths, REGISTRY_PREFIX and the
# compose command C (with the project's env/secrets directories passed explicitly).
setup_paths() {
  local list f v
  # The direct docker calls (inspect, pull, run) must reach this host's daemon, not one named by
  # the caller's shell (SA D-3; compose itself runs under env -i, see CENV below).
  unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
  PROJECT=$1
  REHEARSAL=$2
  case "$PROJECT" in
    ggpin) ENV_NAME=production ;;
    ggpin-staging) ENV_NAME=staging ;;
    ggpin-rehearsal*) ENV_NAME=any ;;
    *) fail "unknown project '$PROJECT' (ggpin | ggpin-staging)"; return 1 ;;
  esac
  if [ "$REHEARSAL" = 1 ] && [ "$ENV_NAME" != any ]; then
    fail "--rehearsal is only for a ggpin-rehearsal* project, never for $PROJECT"; return 1
  fi
  if [ "$REHEARSAL" = 0 ] && [ "$ENV_NAME" = any ]; then
    fail "project $PROJECT needs --rehearsal"; return 1
  fi
  if [ "$REHEARSAL" = 0 ]; then
    for v in $OVERRIDES; do
      [ -z "${!v:-}" ] || { fail "$v is set: overrides are for the local rehearsal only (unset it)"; return 1; }
    done
  fi
  trusted_env || return 1
  DEPLOY_DIR=${GGPIN_DEPLOY_DIR:-/opt/ggpin}
  ENV_DIR=${GGPIN_ENV_DIR:-/etc/$PROJECT}
  STATE_DIR=${GGPIN_STATE_DIR:-/var/lib/$PROJECT/releases}
  COMPOSE_ENV=$ENV_DIR/compose.env
  [ -r "$COMPOSE_ENV" ] || { fail "compose env not readable: $COMPOSE_ENV"; return 1; }
  check_env_lines "$COMPOSE_ENV" || return 1
  if [ "$REHEARSAL" = 0 ]; then check_env_dirs "$COMPOSE_ENV" "$PROJECT" || return 1; fi
  REGISTRY_PREFIX=$(env_value GGPIN_REGISTRY_PREFIX)
  if [ -n "$REGISTRY_PREFIX" ] || [ "$REHEARSAL" = 0 ]; then
    printf '%s' "$REGISTRY_PREFIX" | grep -qE '^ghcr\.io/[a-z0-9-]+$' \
      || { fail "$COMPOSE_ENV: GGPIN_REGISTRY_PREFIX='$REGISTRY_PREFIX' is not ghcr.io/<owner>"; return 1; }
  fi
  # The compose files: GGPIN_COMPOSE_FILE (one file, the rehearsal), else COMPOSE_FILE of compose.env
  # (colon list: compose.prod.yml + backup/compose.backup.yml + monitor/compose.monitor.yml,
  # deploy/backup/RESTORE.md "Wiring"), else compose.prod.yml alone. Passed as -f each, so every
  # command (config, run migrate, up) sees the same set.
  COMPOSE_ARGS=()
  if [ -n "${GGPIN_COMPOSE_FILE:-}" ]; then COMPOSE_ARGS=(-f "$GGPIN_COMPOSE_FILE")
  else
    list=$(env_value COMPOSE_FILE)
    list=${list:-$DEPLOY_DIR/compose.prod.yml}
    local IFS=:
    for f in $list; do COMPOSE_ARGS+=(-f "$f"); done
  fi
  for f in "${COMPOSE_ARGS[@]}"; do
    [ "$f" = -f ] && continue
    [ -r "$f" ] || { fail "compose file not readable: $f"; return 1; }
    # Only our three files (SA D-6): no extra file can add mounts, ports or external resources.
    if [ "$REHEARSAL" = 0 ]; then
      case "$f" in
        "$DEPLOY_DIR/compose.prod.yml") ;;
        # Staging has no backup and no monitor (deploy/monitor/MONITOR.md): compose.prod.yml alone.
        "$DEPLOY_DIR/backup/compose.backup.yml"|"$DEPLOY_DIR/monitor/compose.monitor.yml")
          [ "$ENV_NAME" = production ] || { fail "COMPOSE_FILE: $f is for production only"; return 1; } ;;
        *) fail "COMPOSE_FILE names an unexpected file: $f"; return 1 ;;
      esac
    fi
  done
  # The rehearsal never touches a real project's files (CR #8, SA L-4): every path it uses, the
  # defaults included, must lie outside /opt/ggpin, /etc/ggpin* and /var/lib/ggpin*.
  if [ "$REHEARSAL" = 1 ]; then
    for f in "$DEPLOY_DIR" "$ENV_DIR" "$STATE_DIR" "${GGPIN_COMPOSE_FILE:-$DEPLOY_DIR}" \
      "${GGPIN_BACKUP_CMD:-$DEPLOY_DIR}" "${GGPIN_PREFLIGHT:-$DEPLOY_DIR}"; do
      case "$(realpath -m "$f")" in
        /opt/ggpin|/opt/ggpin/*|/etc/ggpin*|/var/lib/ggpin*) fail "rehearsal path $f is a real project's path"; return 1 ;;
      esac
    done
  fi
  # Compose reads interpolation values from the shell before --env-file, and DOCKER_*/COMPOSE_*
  # change what it talks to: run it with an empty environment plus the checked directories only
  # (SA D-3). The rehearsal (Git Bash + Docker Desktop) also needs the Windows basics.
  CENV=(env -i "PATH=$PATH" "HOME=$HOME" "GGPIN_ENV_DIR=$ENV_DIR" "GGPIN_SECRETS_DIR=$ENV_DIR/secrets")
  [ "$REHEARSAL" = 1 ] || CENV+=("DOCKER_CONFIG=$DOCKER_CONFIG")
  if [ "$REHEARSAL" = 1 ]; then
    for v in SYSTEMROOT SystemRoot USERPROFILE APPDATA LOCALAPPDATA ProgramData ProgramFiles PROGRAMFILES TEMP TMP MSYS_NO_PATHCONV; do
      [ -n "${!v:-}" ] && CENV+=("$v=${!v}")
    done
  fi
  # shellcheck disable=SC2034 # C is used by the scripts that source this library.
  C=("${CENV[@]}" docker compose -p "$PROJECT" --env-file "$COMPOSE_ENV" "${COMPOSE_ARGS[@]}")
  mkdir -p "$STATE_DIR" && chmod 0700 "$STATE_DIR"
}

# take_lock: one deploy or rollback per project at a time. flock (util-linux, the VPS): fd 9 stays
# open until the script exits. Without flock (Git Bash, the local rehearsal): a lock directory that
# release_lock removes on exit; a run killed with -9 leaves it behind (remove it by hand).
LOCK_DIR=""
take_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$STATE_DIR/lock" || return 1
    flock -n 9 || { fail "another deploy/rollback of $PROJECT is running ($STATE_DIR/lock)"; return 1; }
    return 0
  fi
  mkdir "$STATE_DIR/lock.d" 2>/dev/null \
    || { fail "another deploy/rollback of $PROJECT is running ($STATE_DIR/lock.d; stale only after a kill -9)"; return 1; }
  LOCK_DIR="$STATE_DIR/lock.d"
}
release_lock() { if [ -n "$LOCK_DIR" ]; then rmdir "$LOCK_DIR" 2>/dev/null; fi; return 0; }

# copy_manifest <src> <dst>: the private copy every later step reads (the source may change).
copy_manifest() { cp "$1" "$2.tmp" && chmod 0600 "$2.tmp" && mv -f "$2.tmp" "$2"; }

# check_manifest <file>: strict format; every image is <GGPIN_REGISTRY_PREFIX>/ggpin-<its key>@sha256
# (the rehearsal also takes local tags, with a WARN); the environment matches the project.
check_manifest() {
  local file=$1 line key value name strict
  [ -r "$file" ] || { fail "manifest not readable: $file"; return 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    case "$line" in *=*) ;; *) fail "manifest: a line without '=' (not shown)"; return 1 ;; esac
    key=${line%%=*}
    value=${line#*=}
    [[ "$key" =~ ^[A-Z][A-Z_]*$ ]] || { fail "manifest: a key that is not [A-Z_] (not shown)"; return 1; }
    case " GGPIN_RELEASE GGPIN_RELEASE_ENV $IMAGE_KEYS $OPTIONAL_IMAGE_KEYS " in
      *" $key "*) ;;
      *) fail "manifest: unexpected key '${key:0:64}' (value not shown)"; return 1 ;;
    esac
    case "$key" in
      GGPIN_RELEASE) printf '%s' "$value" | grep -qE '^[0-9a-f]{40}$' || { fail "manifest: GGPIN_RELEASE is not a commit id"; return 1; } ;;
      GGPIN_RELEASE_ENV) case "$value" in staging|production) ;; *) fail "manifest: bad GGPIN_RELEASE_ENV"; return 1 ;; esac ;;
      *)
        name=$(printf '%s' "${key%_IMAGE}" | tr '[:upper:]' '[:lower:]')
        strict="^${REGISTRY_PREFIX//./\\.}/ggpin-$name@sha256:[0-9a-f]{64}\$"
        if [ -n "$REGISTRY_PREFIX" ] && printf '%s' "$value" | grep -qE "$strict"; then :
        elif [ "$REHEARSAL" = 1 ] && printf '%s' "$value" | grep -qE '^[a-z0-9][a-z0-9._/:@-]*$'; then
          warn "rehearsal: $key=$value is not <prefix>/ggpin-$name@sha256:<digest>"
        else
          fail "manifest: $key is not ${REGISTRY_PREFIX:-<GGPIN_REGISTRY_PREFIX>}/ggpin-$name@sha256:<digest>: $value"; return 1
        fi ;;
    esac
  done < "$file"
  # Unknown lines are refused first (above); then every key exactly once.
  for key in GGPIN_RELEASE GGPIN_RELEASE_ENV $IMAGE_KEYS; do
    [ "$(kv_count "$file" "$key")" = 1 ] || { fail "manifest: $key must appear exactly once"; return 1; }
  done
  for key in $OPTIONAL_IMAGE_KEYS; do
    [ "$(kv_count "$file" "$key")" -le 1 ] || { fail "manifest: $key may appear at most once"; return 1; }
  done
  value=$(manifest_get "$file" GGPIN_RELEASE_ENV)
  if [ "$ENV_NAME" != any ] && [ "$value" != "$ENV_NAME" ]; then
    fail "manifest is a $value release, project $PROJECT is $ENV_NAME (web/admin carry environment URLs)"; return 1
  fi
}

# images_present <manifest> <pull 0|1>: pulls by digest (never in a rehearsal), then checks every
# image is on the host and carries the release's revision label (and the right environment).
images_present() {
  local file=$1 pull=$2 sha env key ref rev renv roles
  sha=$(manifest_get "$file" GGPIN_RELEASE)
  env=$(manifest_get "$file" GGPIN_RELEASE_ENV)
  for key in $IMAGE_KEYS; do
    ref=$(manifest_get "$file" "$key")
    if [ "$pull" = 1 ]; then docker pull -q "$ref" >/dev/null || { fail "pull $ref"; return 1; }; fi
    docker image inspect "$ref" >/dev/null 2>&1 || { fail "$key image not on this host: $ref"; return 1; }
    rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref")
    renv=$(docker image inspect -f '{{index .Config.Labels "uz.ggpin.release-env"}}' "$ref")
    if [ "$rev" != "$sha" ]; then
      if [ "$REHEARSAL" = 1 ]; then warn "rehearsal: $key revision label '$rev' != $sha"
      else fail "$key was built from '$rev', not from release $sha"; return 1; fi
    fi
    case "$key" in WEB_IMAGE|ADMIN_IMAGE)
      if [ "$renv" != "$env" ]; then
        if [ "$REHEARSAL" = 1 ]; then warn "rehearsal: $key environment label '$renv' != $env"
        else fail "$key was built for '$renv', not for $env"; return 1; fi
      fi ;;
    esac
  done
  roles=$(docker image inspect -f '{{index .Config.Labels "uz.ggpin.worker-roles"}}' "$(manifest_get "$file" WORKER_IMAGE)")
  if [ "$roles" != "fulfillment,bankfeed" ]; then
    if [ "$REHEARSAL" = 1 ]; then warn "rehearsal: WORKER_IMAGE roles label '$roles'"
    else fail "WORKER_IMAGE has no D-76 roles label (got '$roles')"; return 1; fi
  fi
}

# env_holds <manifest>: compose.env names exactly this release's six images (what WILL run on the
# next `up`; what runs NOW is running_report, release-state.sh).
env_holds() {
  local key
  for key in $IMAGE_KEYS; do
    [ "$(env_value "$key")" = "$(manifest_get "$1" "$key")" ] || return 1
  done
}

# install_compose_env <manifest>: replaces the *_IMAGE lines of compose.env (each must exist exactly
# once; awk reads the value from its environment, never as program text), keeps every other line,
# validates the result with `compose config -q`, then swaps it in atomically. The file it replaced
# stays as compose.env.before-deploy.
install_compose_env() {
  local file=$1 tmp key
  tmp="$COMPOSE_ENV.new.$$"
  cp -p "$COMPOSE_ENV" "$tmp" || return 1
  for key in $IMAGE_KEYS; do
    [ "$(kv_count "$tmp" "$key")" = 1 ] || { rm -f "$tmp"; fail "$COMPOSE_ENV must hold exactly one $key= line"; return 1; }
    if ! GGPIN_REF=$(manifest_get "$file" "$key") awk -v k="$key" \
      'index($0, k "=") == 1 { print k "=" ENVIRON["GGPIN_REF"]; next } { print }' "$tmp" > "$tmp.2"; then
      rm -f "$tmp" "$tmp.2"; return 1
    fi
    cat "$tmp.2" > "$tmp" && rm -f "$tmp.2" || return 1
  done
  chmod 0600 "$tmp"
  check_env_lines "$tmp" || { rm -f "$tmp"; return 1; }
  "${CENV[@]}" docker compose -p "$PROJECT" --env-file "$tmp" "${COMPOSE_ARGS[@]}" config -q \
    || { rm -f "$tmp"; fail "compose config rejects the new image set"; return 1; }
  # Marked BEFORE the mv: a failure or signal right after it must still restore (CR round 3 #3).
  cp -p "$COMPOSE_ENV" "$COMPOSE_ENV.before-deploy" && ENV_INSTALLED=1 && mv -f "$tmp" "$COMPOSE_ENV"
}

# restore_compose_env: only after THIS run replaced compose.env (a stale before-deploy is never used).
ENV_INSTALLED=0
restore_compose_env() {
  [ "$ENV_INSTALLED" = 1 ] || return 0
  if [ -f "$COMPOSE_ENV.before-deploy" ] && cp -p "$COMPOSE_ENV.before-deploy" "$COMPOSE_ENV"; then
    ENV_INSTALLED=0
    log "compose.env restored to the image set before this run"
  else
    fail "could NOT put compose.env back: it names the new images. By hand: cp -p $COMPOSE_ENV.before-deploy $COMPOSE_ENV (CR #7)"
    return 1
  fi
}

