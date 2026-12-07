# shellcheck shell=bash
# Schema check of deploy/rollback.sh (P11-S14, CR #3, SA L-4), sourced. Uses C, PROJECT, RELEASE, ACCEPT and
# refuse() of rollback.sh.
#
# `prisma migrate status` is NOT used: Prisma 7 answers "Database schema is up to date!" with exit 0
# when the database holds migrations the older image lacks (rehearsal R5, 2026-11-30). The lists
# are compared directly: _prisma_migrations (postgres superuser over the socket, pg_hba) against
# the migration directories inside the target migrate image.

schema_q() { "${C[@]}" exec -T postgres psql -U ggpin -d ggpin -AtX -v ON_ERROR_STOP=1 -c "$1" 2>&1; }
indent() { printf '%s\n' "$1" | sed 's/^/  /'; }

schema_check() {
  local failed db img newer pending given
  failed=$(schema_q "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY 1") \
    || refuse "cannot read _prisma_migrations."
  db=$(schema_q "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1") \
    || refuse "cannot read _prisma_migrations."
  img=$("${C[@]}" --profile migrate run --rm --no-deps -T --entrypoint node migrate -e \
    "for (const d of require('fs').readdirSync('prisma/migrations',{withFileTypes:true})) if (d.isDirectory()) console.log(d.name)" 2>/dev/null) \
    || refuse "cannot list the migrations of release $RELEASE."
  failed=$(printf '%s\n' "$failed" | grep -E '^[0-9]{14}_' | sort -u)
  db=$(printf '%s\n' "$db" | grep -E '^[0-9]{14}_' | sort -u)
  img=$(printf '%s\n' "$img" | grep -E '^[0-9]{14}_' | sort -u)
  [ -n "$img" ] || refuse "release $RELEASE lists no migrations."
  if [ -n "$failed" ]; then
    indent "$failed"
    refuse "a migration failed half way (listed above, finished_at IS NULL): resolve it first (deploy/RELEASE.md §5)."
  fi
  newer=$(comm -23 <(printf '%s\n' "$db") <(printf '%s\n' "$img") | grep -v '^$' || true)
  pending=$(comm -13 <(printf '%s\n' "$db") <(printf '%s\n' "$img") | grep -v '^$' || true)
  log "schema: database $(printf '%s\n' "$db" | grep -c .) applied, release $(printf '%s\n' "$img" | grep -c .) known"
  if [ -n "$pending" ]; then
    indent "$pending"
    refuse "release $RELEASE has migrations the database never applied (listed above): not an earlier release."
  fi
  if [ -z "$newer" ]; then
    log "schema: the earlier release knows every applied migration"
    return 0
  fi
  indent "$newer"
  given=$(printf '%s\n' "$ACCEPT" | tr ',' '\n' | grep -v '^$' | sort -u)
  if [ -z "$ACCEPT" ]; then
    refuse "the database has migrations newer than release $RELEASE (listed above). If every one only ADDS
(expand/contract, RELEASE.md §4), rerun with --accept-newer-schema=$(printf '%s' "$newer" | paste -sd, -);
otherwise this is a restore, not a rollback (deploy/RELEASE.md §4)."
  fi
  [ "$given" = "$newer" ] || refuse "--accept-newer-schema does not name exactly the newer migrations listed above."
  warn "schema: the database has migrations release $RELEASE does not know (accepted by name: --accept-newer-schema)"
}

# repair_guard: a repair only records what already runs, so it must not hide a migration that
# failed half way, nor run while a migrate one-off still works (a deploy killed at step 6; CR #4).
repair_guard() {
  local failed run
  failed=$(schema_q "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY 1") \
    || { fail "repair: cannot read _prisma_migrations"; return 1; }
  failed=$(printf '%s\n' "$failed" | grep -E '^[0-9]{14}_' || true)
  if [ -n "$failed" ]; then
    indent "$failed"
    fail "repair refused: a migration failed half way (listed above, finished_at IS NULL; deploy/RELEASE.md §5)"
    return 1
  fi
  run=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.service=migrate)
  [ -z "$run" ] || { fail "repair refused: a migrate container of $PROJECT is still running (wait for it, or read its log)"; return 1; }
}
