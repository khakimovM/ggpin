#!/usr/bin/env bash
# CI `roles` job (P11-S6-H, plan p11-s6 §8.5): the production database roles and Redis users, on the
# images production runs, before a change reaches main.
#
#   1. Postgres: the pinned image of deploy/compose.prod.yml, with deploy/postgres/postgresql.conf and
#      pg_hba.conf (superuser only over the socket, app roles scram over TCP).
#   2. roles.sql twice (idempotent), then fake passwords (the gitleaks-allowlisted `*-pw-secret`).
#   3. Forward-only migrations: against BASE_SHA no migration folder may be changed, renamed or
#      deleted, only added (a deployed migration is history; docs/05 runbook 13).
#   4. Upgrade path (code review m4): the BASE_SHA migrations + BASE_SHA grants.sql first, as the
#      running production would have them, then this tree's `migrate deploy` + grants.sql on top.
#      Skipped with a notice when BASE_SHA has no grants.sql (before P11-S6).
#   5. This tree's migrate step exactly as the migrate image runs it (apps/worker/Dockerfile CMD):
#      `prisma migrate deploy && prisma db execute --file grants.sql`, as ggpin_owner, twice.
#   6. deploy/postgres/verify-roles/*.sql (catalog checks) as the superuser over the socket.
#   7. `npm run test:roles -w worker`: the Redis ACL suites against the pinned Redis image with the
#      real redis.conf and ACL template (it starts and removes its own container, --pull never).
#
# Needs: docker, node + `npm ci` and `npx turbo run build --filter="worker^..."` done (the ACL
# suites load @repo/db from dist), git history containing BASE_SHA (fetch-depth: 0), and both
# pinned images already present (the workflow pulls them; this script never pulls).
# Usage: BASE_SHA=<sha or empty> bash .github/scripts/roles-ci.sh
# Exit 0 only when every step passed. Local run: the same command from the repo root (Git Bash).
set -u
export MSYS_NO_PATHCONV=1
# The Prisma CLI must not call home (update check / telemetry) from CI or a dev machine.
export CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
REPO=$(git rev-parse --show-toplevel) || exit 1
cd "$REPO" || exit 1
BASE_SHA=${BASE_SHA:-}
TAG="ggpin-roles-ci-$$"
WORK=$(mktemp -d) || exit 1
# Inside packages/db so the temporary Prisma config resolves `prisma/config` from node_modules.
BASE_DIR="$REPO/packages/db/.roles-ci-base-$$"
PRISMA="$REPO/node_modules/.bin/prisma"

say() { printf '\n==== %s\n' "$*"; }
die() { printf 'roles-ci: FAIL %s\n' "$*" >&2; exit 1; }
trap 'docker rm -fv "$TAG" >/dev/null 2>&1; rm -rf "$WORK" "$BASE_DIR"' EXIT
trap 'exit 143' INT TERM
host_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

compose_image() { # the default of ${<VAR>:-<image>} in compose.prod.yml
  sed -n -E "s/^[[:space:]]*image:[[:space:]]*\\\$\\{$1:-([^}@[:space:]]+@sha256:[0-9a-f]{64})\\}[[:space:]]*\$/\\1/p" \
    deploy/compose.prod.yml | head -n 1
}
PG_IMAGE=$(compose_image POSTGRES_IMAGE)
[ -n "$PG_IMAGE" ] || die "no pinned postgres image in deploy/compose.prod.yml"
docker image inspect "$PG_IMAGE" >/dev/null 2>&1 || die "image $PG_IMAGE is not present (this script never pulls)"

say "postgres $PG_IMAGE (production conf + hba)"
printf 'super-pw-secret' > "$WORK/pgpw"
chmod 0644 "$WORK/pgpw"
docker run -d --pull never --name "$TAG" --user 70:70 --read-only --shm-size 256m \
  --tmpfs /tmp:size=64m,mode=1777 --tmpfs /var/run/postgresql:size=1m,uid=70,gid=70,mode=0775 \
  --cap-drop ALL --security-opt no-new-privileges:true -p 127.0.0.1::5432 \
  -e POSTGRES_USER=ggpin -e POSTGRES_DB=ggpin -e POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password \
  -e POSTGRES_INITDB_ARGS=--data-checksums \
  -v "$(host_path "$WORK/pgpw"):/run/secrets/postgres_password:ro" \
  --mount type=volume,dst=/var/lib/postgresql/data \
  -v "$(host_path "$REPO/deploy/postgres/postgresql.conf"):/etc/postgresql/postgresql.conf:ro" \
  -v "$(host_path "$REPO/deploy/postgres/pg_hba.conf"):/etc/postgresql/pg_hba.conf:ro" \
  "$PG_IMAGE" postgres -c config_file=/etc/postgresql/postgresql.conf >/dev/null || die "postgres did not start"
ready=no
for _ in $(seq 1 90); do
  # The compose healthcheck: over TCP, so it passes only once the real server (not initdb's) is up.
  if docker exec "$TAG" pg_isready -q -h 127.0.0.1 -U ggpin -d ggpin; then ready=yes; break; fi
  node -e "setTimeout(() => {}, 1000)"
done
[ "$ready" = yes ] || { docker logs "$TAG" 2>&1 | tail -n 30; die "postgres not ready"; }
PORT=$(docker port "$TAG" 5432/tcp | sed -n -E 's/.*:([0-9]+)$/\1/p' | head -n 1)
[ -n "$PORT" ] || die "no published port"
su_psql() { docker exec -i "$TAG" psql -X -q -v ON_ERROR_STOP=1 -U ggpin -d ggpin "$@"; }
# The owner password is random per run: a fixed one would sit in a URL in git (url-credentials).
OWNER_PW=$(node -e "process.stdout.write(require('crypto').randomBytes(12).toString('hex'))") || die "owner password"
owner_url() { printf 'postgresql://ggpin_owner:%s@127.0.0.1:%s/ggpin' "$OWNER_PW" "$PORT"; }

say "roles.sql x2 (superuser, local socket)"
su_psql < deploy/postgres/roles.sql >/dev/null || die "roles.sql run 1"
su_psql < deploy/postgres/roles.sql >/dev/null || die "roles.sql run 2 (not idempotent)"
# Test-only passwords (gitleaks allowlist); production sets them over a TTY with \password.
# Over stdin, not -c: the random owner password must not sit in any process's argv (SA I-1).
printf "ALTER ROLE ggpin_owner PASSWORD '%s'; ALTER ROLE ggpin_api PASSWORD 'api-pw-secret';
  ALTER ROLE ggpin_fulfillment PASSWORD 'fulfillment-pw-secret';
  ALTER ROLE ggpin_bankfeed PASSWORD 'bankfeed-pw-secret';\n" "$OWNER_PW" | su_psql >/dev/null || die "test passwords"
echo "ok"

# migrate_step <prisma config> <grants file>: the migrate image's CMD, as ggpin_owner.
migrate_step() {
  local config=$1 grants=$2
  DATABASE_URL=$(owner_url) "$PRISMA" migrate deploy --config "$config" || return 1
  DATABASE_URL=$(owner_url) "$PRISMA" db execute --config "$config" --file "$grants" || return 1
}

if [ -n "$BASE_SHA" ]; then
  say "forward-only migrations against ${BASE_SHA}"
  git cat-file -e "${BASE_SHA}^{commit}" 2>/dev/null || die "BASE_SHA $BASE_SHA is not in the history (fetch-depth: 0?)"
  changed=$(git diff --name-status --no-renames --diff-filter=DMT "$BASE_SHA" HEAD -- packages/db/prisma/migrations) \
    || die "git diff failed"
  if [ -n "$changed" ]; then
    printf '%s\n' "$changed"
    die "a deployed migration was changed or deleted (forward only: add a new migration instead)"
  fi
  git diff --name-status --diff-filter=A "$BASE_SHA" HEAD -- packages/db/prisma/migrations | sed 's/^/new: /'
  # Prisma applies by name order; a new migration named before the newest deployed one would run
  # after it on production but before it on a fresh database (two different schemas).
  newest=$(git ls-tree --name-only "$BASE_SHA" packages/db/prisma/migrations/ | sed 's#.*/##' \
    | grep -E '^[0-9]{14}_' | sort | tail -n 1)
  added=$(git diff --name-only --diff-filter=A "$BASE_SHA" HEAD -- packages/db/prisma/migrations \
    | sed -n 's#^packages/db/prisma/migrations/\([^/]*\)/.*#\1#p' | sort -u)
  for m in $added; do
    if [ -n "$newest" ] && ! [[ "$m" > "$newest" ]]; then
      die "new migration $m sorts before the newest deployed one ($newest): rename it to a later timestamp"
    fi
  done
  echo "ok: only added migrations, each after ${newest:-<none>}"

  say "upgrade path: ${BASE_SHA} schema + grants first"
  if git cat-file -e "${BASE_SHA}:deploy/postgres/grants.sql" 2>/dev/null; then
    mkdir -p "$BASE_DIR" || die "mkdir $BASE_DIR"
    git archive "$BASE_SHA" packages/db/prisma/migrations | tar -x -C "$BASE_DIR" || die "base migrations"
    git show "${BASE_SHA}:packages/db/prisma/schema.prisma" > "$BASE_DIR/schema.prisma" || die "base schema"
    git show "${BASE_SHA}:deploy/postgres/grants.sql" > "$BASE_DIR/grants.sql" || die "base grants"
    cat > "$BASE_DIR/prisma.config.ts" <<'TS'
import { defineConfig } from 'prisma/config';
export default defineConfig({
  schema: 'schema.prisma',
  migrations: { path: 'packages/db/prisma/migrations' },
  datasource: { url: process.env['DATABASE_URL'] ?? '' },
});
TS
    migrate_step "$BASE_DIR/prisma.config.ts" "$BASE_DIR/grants.sql" || die "base migrate + grants"
    rm -rf "$BASE_DIR"
    echo "ok: base state in place"
  else
    echo "NOTICE: ${BASE_SHA} has no deploy/postgres/grants.sql (before P11-S6): upgrade path skipped"
  fi
else
  echo "NOTICE: BASE_SHA empty: forward-only check and upgrade path skipped (fresh database only)"
fi

say "this tree: migrate deploy + grants.sql (ggpin_owner) x2"
for run in 1 2; do
  (cd packages/db && migrate_step prisma.config.ts "$REPO/deploy/postgres/grants.sql") || die "migrate step run $run"
done
su_psql -At -c "SELECT count(*) || ' migrations applied' FROM _prisma_migrations WHERE finished_at IS NOT NULL" \
  || die "count migrations"
pending=$(su_psql -At -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL") \
  || die "count unfinished"
[ "$pending" = 0 ] || die "$pending unfinished or rolled-back migration rows"

say "verify-roles (superuser, local socket)"
cat deploy/postgres/verify-roles/*.sql | su_psql > "$WORK/verify.out" 2>&1
rc=$?
grep -E 'verify-roles' "$WORK/verify.out" | sed 's/^psql:<stdin>:[0-9]*: //' | tail -n 40
if [ "$rc" -ne 0 ] || ! grep -q 'verify-roles: OK' "$WORK/verify.out"; then die "verify-roles (psql exit $rc)"; fi

say "postgres log: no permission or RLS error during the run"
if docker logs "$TAG" 2>&1 | grep -E 'permission denied|row-level security'; then
  die "privilege errors in the postgres log"
fi
echo "ok"

say "Redis ACL roles (npm run test:roles -w worker)"
npm run test:roles -w worker || die "test:roles"
say "roles-ci: all steps passed"
exit 0
