#!/usr/bin/env bash
# ggpin restore drill (P11-S9, D-73 (8): mandatory, monthly and before launch). Restores the newest
# (or a chosen) logical dump into a THROW-AWAY Postgres on an INTERNAL Docker network and proves it:
#   1. pg_restore --exit-on-error into an empty database ggpin_restore_drill (drill-roles.sql first;
#      not *_test: the API in production mode refuses those names)
#   2. manifest.sql on the restored database == the manifest taken in the dump's own snapshot
#      (row count of every table, ledger/coin sums per kind, every user's balance digest, migrations)
#   3. `prisma migrate status` of the migrate image: the schema is exactly the deployed one
#   4. the API image boots on it and /api/v1/health/ready answers 200 — as production (the only
#      mode the image serves in: no pino-pretty, test refuses to serve) with FULFILLMENT_DRY_RUN=true,
#      BANK_FEED_MODE=off, a webhook URL on .invalid that setWebhook cannot reach (internal network;
#      a failed setWebhook never stops the API, D-29.5) and only random one-time values: no
#      production secret, no worker (no wallet key exists here: no TON can ever leave).
# Measures each step; RTO = start -> API ready. Everything is removed at the end (trap).
#
#   restore-drill.sh --volume <docker volume with a fetched dump>   (local drill / already fetched)
#   restore-drill.sh --fetch [snapshot] [--project ggpin|ggpin-staging]   (VPS, as root)
#     restore-fetch.sh in the one-off compose service backup-restore (egress only, no fixed
#     address: it runs next to the live `backup`). The compose command is the deploy's own:
#     setup_paths of deploy/release-lib.sh (env -i, the project's compose.env and COMPOSE_FILE).
#     --rehearsal: a ggpin-rehearsal* project only (local test with the release-lib.sh overrides).
# Env: POSTGRES_IMAGE REDIS_IMAGE MIGRATE_IMAGE API_IMAGE (digests; defaults = production postgres/redis),
#      DRILL_LOG_DIR (default ./drill-logs), DRILL_MIGRATIONS_DIR (local only: newer migrations folder),
#      SITE_DOMAIN (--volume; with --fetch read from the project's compose.env).
set -uo pipefail
# Logs, manifests and the migrate status stay readable by root only (security audit L-3).
umask 077
# The direct docker calls reach this host's daemon with its defaults, never a daemon, context or
# compose setting chosen by the caller's shell (security audit L-5).
for v in $(compgen -e | grep -E '^(DOCKER|COMPOSE)_'); do unset "$v"; done

POSTGRES_IMAGE=${POSTGRES_IMAGE:-postgres:16.15-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685}
REDIS_IMAGE=${REDIS_IMAGE:-redis:7.4.12-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe}
: "${MIGRATE_IMAGE:?set MIGRATE_IMAGE (the deployed migrate image digest)}"
: "${API_IMAGE:?set API_IMAGE (the deployed api image digest)}"
HERE=$(cd "$(dirname "$0")" && pwd)
SQL="$HERE/sql"
ID=$(date -u +%Y%m%dT%H%M%SZ)
P="ggpin-drill-$(date -u +%s)"
NET="$P-net" PG="$P-pg" RD="$P-redis" API="$P-api"
DB=ggpin_restore_drill
VOL='' FETCH='' SNAP=latest OWN_VOL='' DRILL_PROJECT=ggpin DRILL_REHEARSAL=0

usage() { echo "usage: $0 --volume <name> | --fetch [snapshot] [--project ggpin|ggpin-staging]" >&2; exit 2; }
case ${1:-} in
  --volume) [ $# -eq 2 ] || usage; VOL=$2 ;;
  --fetch)
    FETCH=1 VOL="$P-dump" OWN_VOL=1
    shift
    case ${1:-} in latest | [0-9a-f]*) SNAP=$1; shift ;; esac
    while [ $# -gt 0 ]; do
      case $1 in
        --project) [ $# -ge 2 ] || usage; DRILL_PROJECT=$2; shift 2 ;;
        --rehearsal) DRILL_REHEARSAL=1; shift ;;
        *) usage ;;
      esac
    done ;;
  *) usage ;;
esac
if [ -n "$FETCH" ]; then
  # C = the compose command of a deploy (release-lib.sh is only called here): fixed PATH, HOME and
  # DOCKER_CONFIG, env -i, the checked compose.env and only our compose files.
  # shellcheck source=../release-lib.sh
  . "$HERE/../release-lib.sh"
  setup_paths "$DRILL_PROJECT" "$DRILL_REHEARSAL" || exit 1
  SITE_DOMAIN=$(sed -n 's/^SITE_DOMAIN=//p' "$COMPOSE_ENV" | tail -n 1)
fi
# The api refuses an ADMIN_URL outside the brand domain in production (main 5e8e898): the drill's is
# a name under SITE_DOMAIN that does not exist, only compared as an origin (no request goes to it).
case ${SITE_DOMAIN:-} in '' | *[!a-z0-9.-]*) echo 'set SITE_DOMAIN (as in compose.env)' >&2; exit 2 ;; esac
LOG_DIR=${DRILL_LOG_DIR:-./drill-logs}
install -d -m 0700 "$LOG_DIR" || exit 1
LOG="$LOG_DIR/restore-drill-$ID.log"

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" | tee -a "$LOG"; }
now() { date +%s; }
rnd() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-32}"; }
# A connection URL of the drill database (role, password): assembled with printf, so no literal
# scheme://user:password@host sits in this file (the passwords are one-time rnd values, alnum only).
db_url() { printf 'postgresql://%s:%s@postgres:5432/%s' "$1" "$2" "$DB"; }
fail() { log "DRILL FAILED: $*"; docker logs --tail 40 "$API" >>"$LOG" 2>&1; exit 1; }
cleanup() {
  docker rm -fv "$API" "$RD" "$PG" >/dev/null 2>&1
  docker network rm "$NET" >/dev/null 2>&1
  [ -n "$OWN_VOL" ] && docker volume rm "$VOL" >/dev/null 2>&1
  return 0
}
trap cleanup EXIT
trap 'exit 143' INT TERM
psql_pg() { docker exec -i "$PG" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$DB" "$@"; }

T0=$(now)
log "drill $ID: postgres=$POSTGRES_IMAGE migrate=$MIGRATE_IMAGE api=$API_IMAGE"

# ---- 0. Fetch (VPS): backup-restore = the backup image + its restic secrets, into a new volume --
if [ -n "$FETCH" ]; then
  docker volume create "$VOL" >/dev/null || fail "volume create"
  # backup-restore runs as uid 70; a fresh volume belongs to root.
  docker run --rm --pull never --network none -v "$VOL:/v" --entrypoint chown "$POSTGRES_IMAGE" 70:70 /v || fail "volume chown"
  "${C[@]}" run --rm --no-deps -T -v "$VOL:/restore" backup-restore \
    /opt/backup/bin/restore-fetch.sh dump /restore "$SNAP" >>"$LOG" 2>&1 || fail "restic fetch"
  log "fetched snapshot $SNAP in $(( $(now) - T0 ))s"
fi
docker volume inspect "$VOL" >/dev/null 2>&1 || fail "volume $VOL not found"

# ---- 1. Empty postgres on an internal network (no egress, no published port) -------------------
docker network create --internal "$NET" >/dev/null || fail "network"
# One-time secrets reach the containers by NAME only (-e VAR, the value from this process's
# environment), never on a command line that ps shows (security audit D-L4).
SUPER_PW=$(rnd 32)
POSTGRES_PASSWORD=$SUPER_PW docker run -d --pull never --name "$PG" --network "$NET" --network-alias postgres --user 70:70 \
  --tmpfs /var/run/postgresql:size=1m,uid=70,gid=70,mode=0775 --shm-size 256m \
  -e POSTGRES_USER=postgres -e POSTGRES_DB="$DB" -e POSTGRES_PASSWORD \
  -v "$VOL:/restore:ro" "$POSTGRES_IMAGE" >/dev/null || fail "postgres start"
for _ in $(seq 1 90); do
  docker exec "$PG" pg_isready -q -h 127.0.0.1 -U postgres -d "$DB" && break
  sleep 1
done
docker exec "$PG" pg_isready -q -h 127.0.0.1 -U postgres -d "$DB" || fail "postgres not ready"
T1=$(now); log "postgres ready in $((T1 - T0))s"

DUMP=$(docker exec "$PG" sh -c 'find /restore -name "ggpin-*.dump" | sort | tail -n 1')
MAN=$(dirname "$DUMP")/manifest.tsv
[ -n "$DUMP" ] || fail "no ggpin-*.dump in volume $VOL"
docker exec "$PG" sh -c "cd '$(dirname "$DUMP")' && sha256sum -c -s SHA256SUMS" || fail "SHA256SUMS mismatch"
SIZE=$(docker exec "$PG" stat -c %s "$DUMP")
log "dump $(basename "$DUMP"), $SIZE bytes, SHA256SUMS ok"

# ---- 2. Roles, restore, manifest ----------------------------------------------------------------
API_PW=$(rnd 32)
DRILL_API_PW=$API_PW docker exec -i -e DRILL_API_PW "$PG" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$DB" \
  <"$SQL/drill-roles.sql" >>"$LOG" 2>&1 || fail "drill-roles.sql"
docker exec "$PG" pg_restore --exit-on-error -U postgres -d "$DB" "$DUMP" >>"$LOG" 2>&1 || fail "pg_restore"
T2=$(now); log "pg_restore ok in $((T2 - T1))s"

psql_pg -At -F $'\t' <"$SQL/manifest.sql" >"$LOG_DIR/manifest-restored-$ID.tsv" 2>>"$LOG" || fail "manifest on restored db"
docker exec "$PG" cat "$MAN" >"$LOG_DIR/manifest-backup-$ID.tsv" || fail "manifest in backup"
if diff -u "$LOG_DIR/manifest-backup-$ID.tsv" "$LOG_DIR/manifest-restored-$ID.tsv" >>"$LOG"; then
  log "manifest identical: $(grep -c '^rows' "$LOG_DIR/manifest-restored-$ID.tsv") tables; $(grep '^ledger_total' "$LOG_DIR/manifest-restored-$ID.tsv" | tr '\t' ' ')"
else
  fail "manifest differs (diff above)"
fi
T3=$(now)

# ---- 3. prisma migrate status ---------------------------------------------------------------------
MIG_MOUNT=()
[ -n "${DRILL_MIGRATIONS_DIR:-}" ] && MIG_MOUNT=(-v "$DRILL_MIGRATIONS_DIR:/app/packages/db/prisma/migrations:ro")
DATABASE_URL=$(db_url postgres "$SUPER_PW") \
  docker run --rm --pull never --network "$NET" --read-only --tmpfs /tmp:size=64m --cap-drop ALL \
  -e DATABASE_URL "${MIG_MOUNT[@]}" \
  -w /app/packages/db --entrypoint /app/node_modules/.bin/prisma "$MIGRATE_IMAGE" migrate status \
  >"$LOG_DIR/migrate-status-$ID.txt" 2>&1 || { cat "$LOG_DIR/migrate-status-$ID.txt" >>"$LOG"; fail "prisma migrate status"; }
log "prisma migrate status: $(grep -m1 -E 'up to date|have not yet been applied|not found' "$LOG_DIR/migrate-status-$ID.txt")"
T4=$(now)

# ---- 4. API on the restored database: dry-run, no bot, no bank feed, no real secret ------------
docker run -d --pull never --name "$RD" --network "$NET" --network-alias redis "$REDIS_IMAGE" \
  redis-server --save '' --appendonly no >/dev/null || fail "redis"
DATABASE_URL=$(db_url ggpin_api "$API_PW") TELEGRAM_WEBHOOK_SECRET=$(rnd 48) TELEGRAM_BOT_TOKEN="100000001:$(rnd 35)" \
  JWT_ACCESS_SECRET=$(rnd 48) JWT_REFRESH_SECRET=$(rnd 48) TG_SESSION_SECRET=$(rnd 48) OTP_PEPPER=$(rnd 48) \
  PAY_TOKEN_PEPPER=$(rnd 48) \
  docker run -d --pull never --name "$API" --network "$NET" --read-only --tmpfs /tmp:size=64m \
  --cap-drop ALL --security-opt no-new-privileges:true \
  -e NODE_ENV=production -e API_PORT=5000 -e TRUST_PROXY=127.0.0.1/32 \
  -e DATABASE_URL -e REDIS_URL=redis://redis:6379 \
  -e FULFILLMENT_DRY_RUN=true -e BANK_FEED_MODE=off -e TELEGRAM_BOT_MODE=webhook \
  -e TELEGRAM_WEBHOOK_URL=https://api.drill.invalid/api/v1/telegram/webhook \
  -e TELEGRAM_WEBHOOK_SECRET -e OWNER_ALERT_CHAT_ID=1 \
  -e WEB_URL=https://web.drill.invalid -e ADMIN_URL="https://drill-admin.$SITE_DOMAIN" \
  -e MINI_APP_URL=https://web.drill.invalid/tg \
  -e TELEGRAM_BOT_TOKEN -e TELEGRAM_BOT_USERNAME=drill_restore_bot \
  -e ADMIN_TELEGRAM_IDS=1 -e BETA_MODE=closed -e BETA_ALLOWLIST_TELEGRAM_IDS=1 -e JWT_ACCESS_SECRET -e JWT_REFRESH_SECRET \
  -e TG_SESSION_SECRET -e OTP_PEPPER -e PAY_TOKEN_PEPPER \
  "$API_IMAGE" >/dev/null || fail "api start"
READY=''
for _ in $(seq 1 120); do
  READY=$(docker exec "$API" node -e "fetch('http://127.0.0.1:5000/api/v1/health/ready').then(async r=>{console.log(r.status+' '+(await r.text()).slice(0,200));process.exit(r.ok?0:1)},()=>process.exit(1))" 2>/dev/null) && break
  READY=''
  [ "$(docker inspect -f '{{.State.Running}}' "$API" 2>/dev/null)" = true ] || break
  sleep 1
done
[ -n "$READY" ] || fail "api did not become ready"
T5=$(now)
log "api ready on the restored db: $READY"

log "RESULT ok: fetch+postgres $((T1 - T0))s, restore $((T2 - T1))s, verify $((T3 - T2))s, migrate status $((T4 - T3))s, api $((T5 - T4))s; RTO (start -> api ready) $((T5 - T0))s"
