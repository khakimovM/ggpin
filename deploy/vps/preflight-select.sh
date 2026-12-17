# shellcheck shell=bash
# Sourced by preflight.sh BEFORE preflight-runtime.sh and preflight-roles.sh (not run on its own).
# READ-ONLY. Decides which RUNNING containers are ggpin's, whatever their project name or compose
# files (CR #1, SA B-1): the later uid, secret and role checks run on exactly this list
# (GGPIN_CONTAINERS, one "<name> <compose service or ->" per line).

# Restore quarantine (P11-S9, owner decision 2026-12-04; deploy/backup/DISASTER.md "Before up"): after
# a database restore worker and bankfeed stay down until the owner has decided every open order;
# a deploy or rollback after this preflight would start them. A dangling symlink counts (CR r9 #6).
section "Restore quarantine marker"
if [ -e "$ENV_DIR/restore-quarantine" ] || [ -L "$ENV_DIR/restore-quarantine" ]; then
  fail "restore quarantine: $ENV_DIR/restore-quarantine exists (deploy/backup/DISASTER.md)"
else pass "no restore quarantine marker"; fi
# --before-pull on a host where none of the four env files exists yet (README-2 step 11, before
# README-3): the compose and env-file checks WARN instead of FAIL and the host checks give the
# verdict (CR r9 #1). One env file present = the strict checks, as always.
# shellcheck disable=SC2034  # PRE_ENV is read by preflight-compose/access/roles.sh, sourced after this file
PRE_ENV=0
if [ "$BEFORE_PULL" -eq 1 ]; then
  PRE_ENV=1
  # shellcheck disable=SC2034  # as above
  for s in api worker bankfeed migrate; do { [ -e "$ENV_DIR/$s.env" ] || [ -L "$ENV_DIR/$s.env" ]; } && PRE_ENV=0; done
fi

# The one line rule (SA r8 M-A, CR r9 #4/#5, SA r10 F1) for compose.env, the env files and the pin
# file; the same literal is in env-set.sh (keep both equal): a blank line, a # comment, or NAME=value
# whose value is a quoted string with only blanks after it, or unquoted without " #".
# shellcheck disable=SC2034  # read by preflight-compose.sh, sourced after this file
ENV_LINE_RE='^([[:space:]]*|#.*|[A-Z][A-Z0-9_]*=("([^"\\]|\\.)*"[[:space:]]*|'"'"'[^'"'"']*'"'"'[[:space:]]*|([^[:space:]'"'"'"][^[:space:]]*([[:space:]]+[^[:space:]#][^[:space:]]*)*[[:space:]]*)?))$'
# The last uncommented assignment in compose.env wins, as in compose. Quotes are stripped.
env_value() {
  grep -E "^[[:space:]]*$1=" "$ENV_DIR/compose.env" | tail -n 1 | sed -E "s/^[[:space:]]*$1=//; s/^[\"']//; s/[\"'][[:space:]]*$//; s/[[:space:]]+$//"
}
# The Docker secrets (names under /run/secrets) and the host file each one comes from.
# + the P11-S8/S9 secrets of deploy/monitor/compose.monitor.yml and deploy/backup/compose.backup.yml.
SECRET_NAMES="postgres_password redis_users_acl wallet_enc_key fragment_session_enc_key ton_witness_api_key buypin_api_key voucher_enc_key voucher_hash_key voucher_enc_key_api bank_feed_enc_key ops_bot_token deadman_host_url backup_pgpass restic_password backup_s3_credentials deadman_backup_url"
secret_host_file() { case "$1" in redis_users_acl) echo redis_users.acl ;; *) echo "$1" ;; esac; }
is_secret_host_file() {
  case "$1" in postgres_password|redis_users.acl|wallet_enc_key|fragment_session_enc_key|ton_witness_api_key|buypin_api_key|bank_feed_enc_key) return 0 ;; esac
  case "$1" in voucher_enc_key|voucher_hash_key|voucher_enc_key_api) return 0 ;; esac
  case "$1" in ops_bot_token|deadman_host_url|backup_pgpass|restic_password|backup_s3_credentials|deadman_backup_url) return 0 ;; esac
  return 1
}
# BuyPin (D-108) is an optional secret: compose mounts /dev/null for it until compose.env sets
# BUYPIN_API_KEY_SOURCE. That is right only while the supplier is off: no uncommented worker.env line
# names BUYPIN_MODE (the default is off) or every such line is exactly BUYPIN_MODE=off.
buypin_off() {
  [ -r "$ENV_DIR/worker.env" ] || return 1
  ! grep -v -E '^[[:space:]]*#' "$ENV_DIR/worker.env" | grep -F BUYPIN_MODE \
    | grep -q -v -x -E "BUYPIN_MODE=(off|\"off\"|'off')?[[:space:]]*"
}
# The gift-card keys (D-115) are optional too, all three together: /dev/null until compose.env sets their
# sources. Off = no uncommented compose.env line gives any of them a value.
VOUCHER_SECRETS="voucher_enc_key voucher_hash_key voucher_enc_key_api"
vouchers_off() {
  [ -r "$ENV_DIR/compose.env" ] || return 1
  ! grep -v -E '^[[:space:]]*#' "$ENV_DIR/compose.env" | grep -q -E 'VOUCHER_(ENC_KEY|HASH_KEY|ENC_KEY_API)_SOURCE=.*[^[:space:]"'"'"']'
}
# A key file is in place while compose.env still names none: the api and the worker run on /dev/null.
voucher_files_unused() {
  local n
  vouchers_off || return 1
  for n in $VOUCHER_SECRETS; do [ ! -e "$SECRETS_DIR/$n" ] || return 0; done
  return 1
}
# $1 = the secret's name, $2 = the host path it comes from.
secret_unset_ok() {
  [ "$2" = /dev/null ] || return 1
  case " buypin_api_key $VOUCHER_SECRETS " in *" $1 "*) ;; *) return 1 ;; esac
  if [ "$1" = buypin_api_key ]; then buypin_off; else vouchers_off; fi
}
# The secret names $1 of a service $2 started before an optional secret was in compose: fine while that
# secret is off. Nothing else may be missing, nothing may be extra.
secret_names_old_ok() {
  local n want
  want=$(expected_secrets "$2")
  for n in $1; do case " $want " in *" $n "*) ;; *) return 1 ;; esac; done
  for n in $want; do case " $1 " in *" $n "*) ;; *) secret_unset_ok "$n" /dev/null || return 1 ;; esac; done
}
# Shared by preflight-compose, runtime, access, roles and live (one definition each).
words() { tr ' ' '\n' | sed '/^$/d' | sort | tr '\n' ' ' | sed 's/ $//'; }
# The uid:gid each compose service must run as (H-1). proxy, worker, bankfeed, migrate, postgres and
# redis state it in the compose file; api, web and admin take it from their image's USER.
expected_user() {
  case "$1" in
    proxy|admin) echo 65532:65532 ;;
    api) echo 10001:10001 ;;
    web) echo 10002:10002 ;;
    worker) echo 10003:10003 ;;
    bankfeed) echo 10004:10004 ;;
    migrate) echo 10005:10005 ;;
    postgres) echo 70:70 ;;
    redis) echo 999:999 ;;
    # One-shot chown helpers of the S8/S9 overlays: root, cap_drop ALL + CHOWN only, no network.
    monitor-init|backup-init) echo 0:0 ;;
    monitor) echo 10006:10006 ;;
    backup|backup-restore) echo 70:70 ;;
  esac
}
# shellcheck disable=SC2034  # read by preflight-compose.sh, sourced after this file
COMPOSE_USER_REQUIRED="proxy worker bankfeed migrate postgres redis monitor backup monitor-init backup-init backup-restore"

# The Docker secrets (= file names under /run/secrets) each compose service may see, sorted; empty =
# none. Each key lives in exactly one container: the wallet keys only with fulfillment, the bank-feed
# session key only with bankfeed (D-76, docs/10). The gift-card key is the exception (D-115): the worker
# seals with it and the api opens with it, each from its own file.
expected_secrets() {
  case "$1" in
    api) echo "voucher_enc_key_api" ;;
    worker) echo "buypin_api_key fragment_session_enc_key ton_witness_api_key voucher_enc_key voucher_hash_key wallet_enc_key" ;;
    bankfeed) echo "bank_feed_enc_key" ;;
    postgres) echo "postgres_password" ;;
    redis) echo "redis_users_acl" ;;
    # P11-S8/S9 overlays (deploy/monitor/compose.monitor.yml, deploy/backup/compose.backup.yml).
    monitor) echo "deadman_host_url ops_bot_token" ;;
    backup) echo "backup_pgpass backup_s3_credentials deadman_backup_url restic_password" ;;
    # One-off restic runs (profile restore): the off-site repository and nothing else.
    backup-restore) echo "backup_s3_credentials restic_password" ;;
    *) echo "" ;;
  esac
}
# service | Postgres role | Redis user ("-" = no REDIS_URL allowed). deploy/postgres/roles.sql, D-77.
# shellcheck disable=SC2034  # read by preflight-compose.sh and preflight-access.sh, sourced after this file
ACCESS_MATRIX="api ggpin_api api
worker ggpin_fulfillment worker
bankfeed ggpin_bankfeed bankfeed
migrate ggpin_owner -"
# Names (packages/shared/src/env-secrets.ts) a service must never hold. api: WORKER_ONLY_SECRETS;
# worker and bankfeed: API_ONLY_SECRETS. The apps refuse them at boot too; this is the host-side wall.
WORKER_ONLY_NAMES="TON_MNEMONIC_ENC WALLET_ENC_KEY FRAGMENT_SESSION_ENC_KEY TON_API_KEY RESELLER_STARS_API_KEY BANK_FEED_API_HASH BANK_FEED_SESSION_ENC BANK_FEED_ENC_KEY BANK_FEED_ENC_KEY_FILE WALLET_ENC_KEY_FILE FRAGMENT_SESSION_ENC_KEY_FILE TON_WITNESS_API_KEY_FILE TON_WITNESS_ENDPOINT BUYPIN_MODE BUYPIN_API_KEY BUYPIN_API_KEY_FILE BUYPIN_COST_SURCHARGE_BPS BUYPIN_MIN_BALANCE_MICRO_USDT VOUCHER_HASH_KEY_FILE"
API_ONLY_NAMES="JWT_ACCESS_SECRET JWT_REFRESH_SECRET TG_SESSION_SECRET TELEGRAM_WEBHOOK_SECRET OTP_PEPPER TELEGRAM_BOT_TOKEN CLICK_SECRET_KEY PAYME_KEY UZUM_SECRET RAHMAT_SECRET PAY_TOKEN_PEPPER"
# Fulfillment-side prefixes (WORKER_ENV_PREFIXES without BANK_FEED_): never in bankfeed.env.
FULFILLMENT_PREFIXES='^(TON_|TONCENTER_|TONAPI_|WALLET_|HOT_WALLET_|FRAGMENT_|STEL_|RESELLER_|SUPPLIER_|FAZERCARDS_|WDGZONE_|MOOGOLD_|BUYPIN_|UNIPIN_|SMILEONE_|STEAM_|PUBG_|MLBB_|ROBLOX_)'
# Names that steer node, libc, TLS, a shell, restic or python before the app's own code runs (SA S5F-1,
# CR r6 #1: NODE_OPTIONS=--import). Keep in step with DENY in preflight-envfacts.py.
env_name_denied() {
  [ "$1" != NODE_ENV ] && printf '%s\n' "$1" | grep -q -i -x -E \
    'NODE_.*|LD_.*|SSL_CERT_.*|OPENSSL_.*|BASH_ENV|ENV|RESTIC_PASSWORD_COMMAND|PYTHON.*|.*_PROXY|PGDATA|POSTGRES_HOST_AUTH_METHOD|POSTGRES_INITDB_.*|GCONV_PATH|LOCALDOMAIN|RES_OPTIONS|HOSTALIASES|SHELLOPTS|PS4|GLIBC_TUNABLES|MALLOC_.*|PERL5OPT'
}
# A refused name as it may be printed: upper case, digits and '_' (at least one), <= 49 characters;
# anything else is <other name>, so a value pasted as a name never reaches the output (SA L-3).
shown_name() {
  case "$1" in *_*) printf '%s\n' "$1" | grep -q -x -E '[A-Z][A-Z0-9_]{0,48}' && { echo "$1"; return; } ;; esac
  echo '<other name>'
}
# Allowlist from preflight-envfacts.py (CFACTS of preflight-compose.sh): REPOENV = set by the repo's
# compose for service $2, ALLOWENV = that or in deploy/env/<svc>.env.example. Empty CFACTS = unknown (1).
env_fact() { printf '%s\n' "${CFACTS:-}" | awk -F'\t' -v t="$1" -v s="$2" -v n="$3" '$1 == t && $2 == s && $3 == n {f = 1} END {exit !f}'; }
# One rule for the rendered environment (preflight-compose.sh) and the running one (preflight-live.sh):
# true when service $1 must never get the name $2. Unknown and foreign services get the strictest set.
env_name_bad() {
  # libpq/pg read PGUSER, PGPASSWORD, PGHOST, ...; redis-cli reads REDISCLI_AUTH: either would pick a
  # role or password outside DATABASE_URL / REDIS_URL (SA S5E-5, CR #3).
  case "$1:$2" in api:PG*|worker:PG*|bankfeed:PG*|migrate:PG*|*:REDISCLI_AUTH) return 0 ;; esac
  # VOUCHER_INLINE_KEY (env-secrets.ts, D-115): a gift-card key is a secret file, never a variable, under
  # any spelling. compose.env's ..._SOURCE names are not a service's environment, so they never come here.
  case "${2^^}" in *_FILE) ;; VOUCHER_ENC_KEY*|VOUCHER_HASH_KEY*) return 0 ;; esac
  case "$1" in
    api) case " $WORKER_ONLY_NAMES " in *" $2 "*) return 0 ;; esac ;;
    worker) case " $API_ONLY_NAMES " in *" $2 "*) return 0 ;; esac
            case "$2" in BANK_FEED_MODE) ;; BANK_FEED_*) return 0 ;; esac ;;
    bankfeed) case " $API_ONLY_NAMES " in *" $2 "*) return 0 ;; esac
              printf '%s' "$2" | grep -q -E "$FULFILLMENT_PREFIXES" && return 0 ;;
    migrate) case " $API_ONLY_NAMES $WORKER_ONLY_NAMES REDIS_URL " in *" $2 "*) return 0 ;; esac ;;
    *) case " $API_ONLY_NAMES $WORKER_ONLY_NAMES DATABASE_URL REDIS_URL " in *" $2 "*) return 0 ;; esac
       printf '%s' "$2" | grep -q -E "$FULFILLMENT_PREFIXES" && return 0
       case "$2" in FULFILLMENT_*|BANK_FEED_*) return 0 ;; esac ;;
  esac
  return 1
}

# Mount sources that reach the secrets or env directory (SA N-1, P-1): the source is that directory,
# lies under it, or is an ancestor of it (/etc, /). Only the secret files (seven core + six S8/S9)
# may be mounted from there; anything else is an operator error. Paths are compared after readlink
# -f (P-2), so a symlink to the secrets directory counts; a path that does not resolve is compared
# as given.
norm_path() { local p; p=$(readlink -f -- "$1" 2>/dev/null) && [ -n "$p" ] || p=$1; printf '%s\n' "${p%/}"; }
SECRETS_REAL=$(norm_path "$SECRETS_DIR")
ENV_REAL=$(norm_path "$ENV_DIR")
reaches_ggpin_dir() {
  local d
  for d in "$SECRETS_REAL" "$ENV_REAL"; do
    case "$1" in "$d"|"$d"/*) return 0 ;; esac
    case "$d" in "$1"|"$1"/*) return 0 ;; esac
  done
  return 1
}
is_expected_secret_source() {
  [ "${1%/*}" = "$SECRETS_REAL" ] && is_secret_host_file "${1##*/}"
}
# Repository of an image reference: no @digest, no :tag (a registry :port stays).
image_repo() { local v=${1%%@*}; case "${v##*/}" in *:*) v=${v%:*} ;; esac; printf '%s\n' "$v"; }
# The ggpin image repositories named in compose.env (*_IMAGE whose last path part starts ggpin-).
ggpin_repos() {
  [ -r "$ENV_DIR/compose.env" ] || return 0
  grep -E '^[[:space:]]*[A-Z0-9_]+_IMAGE=' "$ENV_DIR/compose.env" | sed -E 's/^[[:space:]]*[A-Z0-9_]+_IMAGE=//; s/["'"'"']//g' \
    | while read -r ref; do r=$(image_repo "$ref"); case "${r##*/}" in ggpin-*) echo "$r" ;; esac; done | sort -u
}

# ---------------------------------------------------------------------------------------------
section "Running ggpin containers (any project name or compose file: CR #1, SA B-1)"
# A container is ggpin's when ANY of: one of its compose files is compose.prod.yml; its image carries
# uz.ggpin.worker-roles; it mounts a secret of SECRET_NAMES (seven core + six S8/S9, by target or host file); its image is
# a ggpin repository of compose.env. A dev stack (ggpin-platform, docker-compose.yml) is none of them.
GGPIN_CONTAINERS=""
if have docker; then
  repos=$(ggpin_repos)
  # A failed docker ps lists nothing, and nothing listed must not read as "nothing runs" (CR #6).
  ps_names=$(docker ps --format '{{.Names}}' 2>/dev/null) || { fail "docker ps failed: which ggpin containers run is unproven"; ps_names=""; }
  while read -r cname; do
    [ -n "$cname" ] || continue
    meta=$(docker inspect -f '{{.Config.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}|{{index .Config.Labels "uz.ggpin.worker-roles"}}' "$cname" 2>/dev/null)
    IFS='|' read -r image project svc cfiles rlabel <<<"$meta"
    why=""
    case ",$cfiles," in *"/compose.prod.yml,"*|*",compose.prod.yml,"*) why="$why compose.prod.yml" ;; esac
    [ -z "$rlabel" ] || why="$why worker-roles-label"
    while IFS='|' read -r dest src; do
      case "$dest" in /run/secrets/*) printf ' %s ' "$SECRET_NAMES" | grep -q " ${dest#/run/secrets/} " && why="$why secret" ;; esac
      is_secret_host_file "${src##*/}" && why="$why secret-file"
      [ -n "$src" ] || continue
      nsrc=$(norm_path "$src")
      if reaches_ggpin_dir "$nsrc"; then
        why="$why ggpin-dir"
        is_expected_secret_source "$nsrc" \
          || fail "$cname mounts $src (-> ${nsrc:-/}) at $dest: it reaches $SECRETS_DIR / $ENV_DIR, from where only the known secret files may be mounted (SA N-1, P-1)"
      fi
    done <<EOF
$(docker inspect -f '{{range .Mounts}}{{.Destination}}|{{.Source}}{{println}}{{end}}' "$cname" 2>/dev/null)
EOF
    [ -n "$repos" ] && printf '%s\n' "$repos" | grep -Fqx "$(image_repo "$image")" && why="$why ggpin-image"
    if [ -n "$why" ]; then
      GGPIN_CONTAINERS="$GGPIN_CONTAINERS$cname ${svc:--}
"
      pass "$cname: service ${svc:-none}, project ${project:-none} (by:$(printf '%s\n' "$why" | tr ' ' '\n' | sort -u | tr '\n' ' ' | sed 's/ $//'))"
    else
      case "$project" in ggpin*) warn "$cname (project $project) is NOT checked: not compose.prod.yml, no ggpin image, label or secret (a dev stack?)" ;; esac
    fi
  done <<EOF
$ps_names
EOF
  if [ -z "$GGPIN_CONTAINERS" ]; then
    if [ "$EXPECT_RUNNING" -eq 1 ]; then fail "--expect-running: no ggpin container is running"
    else warn "no ggpin container running yet (S2): container uids, secrets and roles not checked"; fi
  fi
  if [ "$EXPECT_RUNNING" -eq 1 ]; then
    for svc in proxy api web admin worker bankfeed postgres redis; do
      printf '%s' "$GGPIN_CONTAINERS" | awk -v s="$svc" '$2 == s {f = 1} END {exit !f}' \
        || fail "--expect-running: no running $svc container (after a deploy all eight services must be up)"
    done
  fi
  # SA N-2: --before-pull is for a FRESH host only. A running ggpin container or an existing
  # database volume means it is not one, and the relaxed image checks must not apply.
  if [ "$BEFORE_PULL" -eq 1 ]; then
    [ -z "$GGPIN_CONTAINERS" ] || fail "--before-pull: ggpin containers are running, this is not a fresh host (run without --before-pull)"
    # A failed volume listing proves nothing: unproven, not "fresh" (SA r10 F4).
    if ! vols=$(docker volume ls --format '{{.Name}}' 2>/dev/null); then fail "--before-pull: docker volume ls failed: a fresh host is unproven"; fi
    pgvols=$(printf '%s\n' "$vols" | grep -E '^ggpin[A-Za-z0-9_.-]*_pgdata$' | paste -sd' ' -)
    [ -z "$pgvols" ] || fail "--before-pull: database volume(s) $pgvols exist, this is not a fresh host (run without --before-pull)"
  fi
else
  fail "docker not installed"
fi
