#!/usr/bin/env bash
# Builds/pushes the images of one release (P11-S14, D-73 (5), D-76 (6)) and writes the release
# manifest that deploy/deploy.sh takes: every image pinned by digest.
#
# Env (set by .github/workflows/release.yml):
#   REGISTRY_PREFIX   ghcr.io/<owner> (lower case)
#   RELEASE_SHA       full git commit (40 hex) being released = the checked-out HEAD
#   RELEASE_ENV       staging | production
#   RUN_ID            the workflow run id (unique image tags)
#   MANIFEST_OUT      path of the manifest file to write
#   PROMOTE_MANIFEST  production only: the manifest of the green staging release of the same commit
#   NEXT_PUBLIC_API_URL NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_BOT_USERNAME VITE_API_URL (required)
#   NEXT_PUBLIC_SUPPORT_URL NEXT_PUBLIC_TELEGRAM_CHANNEL_URL NEXT_PUBLIC_ANALYTICS_SITE_ID
#   VITE_ENV_LABEL (optional; PRODUCTION for production, STAGING by default for staging)
#
# Promotion (SA M-1): a staging release builds all seven images fresh (tags <sha>-<env>-<run>, never
# reused). A production release builds NO api/worker/migrate/proxy/backup: it takes exactly the
# digests of the staging release (PROMOTE_MANIFEST) and checks each one by digest (pulled, revision
# label = this commit), so production runs the bytes staging ran. Tags are never trusted. web and
# admin inline their public URLs at build time, so they are built per environment.
# backup (deploy/backup/Dockerfile, P11-S9) rides along so compose.env's BACKUP_IMAGE is a registry
# digest like the rest; deploy.sh verifies it but never switches the running backup container
# (deploy/vps/README-5.md). Staging only builds it (staging runs no backup service). Its
# uz.ggpin.source-tree label is the sha256 of `git ls-tree -r` of the image's only inputs
# (deploy/backup/Dockerfile, bin/, sql/; the .md files beside them are not copied), so releases with
# the same backup content carry the same label.
# Nothing here is secret: NEXT_PUBLIC_* / VITE_* reach every browser.
set -u
die() { printf 'release-images: FAIL %s\n' "$*" >&2; exit 1; }
for v in REGISTRY_PREFIX RELEASE_SHA RELEASE_ENV RUN_ID MANIFEST_OUT NEXT_PUBLIC_API_URL NEXT_PUBLIC_SITE_URL \
         NEXT_PUBLIC_BOT_USERNAME VITE_API_URL; do
  [ -n "${!v:-}" ] || die "$v is empty (repository/environment variable missing?)"
done
printf '%s' "$REGISTRY_PREFIX" | grep -qE '^ghcr\.io/[a-z0-9-]+$' || die "REGISTRY_PREFIX is not ghcr.io/<owner>"
printf '%s' "$RELEASE_SHA" | grep -qE '^[0-9a-f]{40}$' || die "RELEASE_SHA is not a full commit id"
printf '%s' "$RUN_ID" | grep -qE '^[0-9]+$' || die "RUN_ID is not a number"
[ "$(git rev-parse HEAD)" = "$RELEASE_SHA" ] || die "checked-out HEAD is not $RELEASE_SHA"
case "$RELEASE_ENV" in
  production) LABEL=${VITE_ENV_LABEL:-PRODUCTION}; [ "$LABEL" = PRODUCTION ] || die "production needs VITE_ENV_LABEL=PRODUCTION"
    [ -r "${PROMOTE_MANIFEST:-}" ] || die "production promotes a staging release: PROMOTE_MANIFEST missing" ;;
  staging) LABEL=${VITE_ENV_LABEL:-STAGING}; [ "$LABEL" != PRODUCTION ] || die "staging must not be labelled PRODUCTION" ;;
  *) die "RELEASE_ENV must be staging or production, not $RELEASE_ENV" ;;
esac
for v in NEXT_PUBLIC_API_URL NEXT_PUBLIC_SITE_URL VITE_API_URL; do
  case "${!v}" in https://*) ;; *) die "$v must be an https URL" ;; esac
done
SOURCE="https://github.com/${GITHUB_REPOSITORY:-unknown}"
TAG="$RELEASE_SHA-$RELEASE_ENV-$RUN_ID"
META=$(mktemp -d) || exit 1
trap 'rm -rf "$META"' EXIT

# build <name> <context> <dockerfile> [extra buildx args...]: prints <repo>@<digest>.
build() {
  local name=$1 context=$2 file=$3 repo meta digest
  shift 3
  repo="$REGISTRY_PREFIX/ggpin-$name"
  meta="$META/$name.json"
  echo "---- build $repo:$TAG" >&2
  docker buildx build --platform linux/amd64 --provenance=false --sbom=false --push \
    --label "org.opencontainers.image.revision=$RELEASE_SHA" \
    --label "org.opencontainers.image.source=$SOURCE" \
    --tag "$repo:$TAG" --metadata-file "$meta" --file "$file" "$@" "$context" >&2 || return 1
  digest=$(node -e 'const m=require(process.argv[1]); process.stdout.write(m["containerimage.digest"]||"")' "$meta")
  printf '%s' "$digest" | grep -qE '^sha256:[0-9a-f]{64}$' || { echo "no digest for $repo" >&2; return 1; }
  printf '%s@%s' "$repo" "$digest"
}

# promoted <name> <KEY>: the staging release's digest for this image, checked by digest only.
promoted() {
  local name=$1 key=$2 ref rev
  ref=$(sed -n "s/^$key=//p" "$PROMOTE_MANIFEST")
  printf '%s' "$ref" | grep -qE "^${REGISTRY_PREFIX//./\\.}/ggpin-$name@sha256:[0-9a-f]{64}\$" \
    || { echo "staging manifest: $key is not $REGISTRY_PREFIX/ggpin-$name@sha256:<digest>" >&2; return 1; }
  docker pull -q "$ref" >/dev/null || { echo "pull $ref" >&2; return 1; }
  rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref")
  [ "$rev" = "$RELEASE_SHA" ] || { echo "$ref was built from '$rev', not $RELEASE_SHA" >&2; return 1; }
  echo "---- promoted $ref (staging release)" >&2
  printf '%s' "$ref"
}

if [ "$RELEASE_ENV" = production ]; then
  ! grep -vqE '^(#.*|(GGPIN_RELEASE|GGPIN_RELEASE_ENV|(API|WEB|ADMIN|WORKER|MIGRATE|PROXY|BACKUP)_IMAGE)=[^[:space:]]*)?$' \
    "$PROMOTE_MANIFEST" || die "staging manifest has unexpected lines"
  # The staging run of this same commit ran this same script, so its manifest has BACKUP_IMAGE too.
  for k in GGPIN_RELEASE GGPIN_RELEASE_ENV API_IMAGE WORKER_IMAGE MIGRATE_IMAGE PROXY_IMAGE BACKUP_IMAGE; do
    [ "$(grep -c "^$k=" "$PROMOTE_MANIFEST")" = 1 ] || die "staging manifest: $k must appear exactly once"
  done
  [ "$(sed -n 's/^GGPIN_RELEASE=//p' "$PROMOTE_MANIFEST")" = "$RELEASE_SHA" ] || die "staging manifest is for another commit"
  [ "$(sed -n 's/^GGPIN_RELEASE_ENV=//p' "$PROMOTE_MANIFEST")" = staging ] || die "PROMOTE_MANIFEST is not a staging release"
  API=$(promoted api API_IMAGE) || die "api"
  WORKER=$(promoted worker WORKER_IMAGE) || die "worker"
  MIGRATE=$(promoted migrate MIGRATE_IMAGE) || die "migrate"
  PROXY=$(promoted proxy PROXY_IMAGE) || die "proxy"
  BACKUP=$(promoted backup BACKUP_IMAGE) || die "backup"
else
  API=$(build api . apps/api/Dockerfile --label "uz.ggpin.release-env=any") || die "api"
  WORKER=$(build worker . apps/worker/Dockerfile --label "uz.ggpin.release-env=any") || die "worker"
  MIGRATE=$(build migrate . apps/worker/Dockerfile --target migrate --label "uz.ggpin.release-env=any") || die "migrate"
  PROXY=$(build proxy deploy/proxy deploy/proxy/Dockerfile --label "uz.ggpin.release-env=any") || die "proxy"
  # A failed or empty ls-tree must not become the hash of empty input: Dockerfile + at least one
  # file each in bin/ and sql/.
  BACKUP_LS=$(git ls-tree -r HEAD -- deploy/backup/Dockerfile deploy/backup/bin deploy/backup/sql) \
    || die "git ls-tree of deploy/backup"
  [ "$(printf '%s\n' "$BACKUP_LS" | grep -c .)" -ge 3 ] || die "deploy/backup inputs missing in git"
  BACKUP_TREE=$(printf '%s\n' "$BACKUP_LS" | sha256sum | cut -c1-64)
  printf '%s' "$BACKUP_TREE" | grep -qE '^[0-9a-f]{64}$' || die "source tree of deploy/backup"
  BACKUP=$(build backup deploy/backup deploy/backup/Dockerfile --label "uz.ggpin.release-env=any" \
    --label "uz.ggpin.source-tree=$BACKUP_TREE") || die "backup"
fi
WEB=$(build web . apps/web/Dockerfile \
  --label "uz.ggpin.release-env=$RELEASE_ENV" \
  --build-arg "NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL" \
  --build-arg "NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL" \
  --build-arg "NEXT_PUBLIC_BOT_USERNAME=$NEXT_PUBLIC_BOT_USERNAME" \
  --build-arg "NEXT_PUBLIC_SUPPORT_URL=${NEXT_PUBLIC_SUPPORT_URL:-}" \
  --build-arg "NEXT_PUBLIC_TELEGRAM_CHANNEL_URL=${NEXT_PUBLIC_TELEGRAM_CHANNEL_URL:-}" \
  --build-arg "NEXT_PUBLIC_ANALYTICS_SITE_ID=${NEXT_PUBLIC_ANALYTICS_SITE_ID:-}") || die "web"
ADMIN=$(build admin . apps/admin/Dockerfile \
  --label "uz.ggpin.release-env=$RELEASE_ENV" \
  --build-arg "VITE_API_URL=$VITE_API_URL" --build-arg "VITE_ENV_LABEL=$LABEL") || die "admin"

{
  echo "# ggpin release manifest: deploy/deploy.sh --manifest <this file> (deploy/RELEASE.md)"
  echo "GGPIN_RELEASE=$RELEASE_SHA"
  echo "GGPIN_RELEASE_ENV=$RELEASE_ENV"
  echo "API_IMAGE=$API"
  echo "WEB_IMAGE=$WEB"
  echo "ADMIN_IMAGE=$ADMIN"
  echo "WORKER_IMAGE=$WORKER"
  echo "MIGRATE_IMAGE=$MIGRATE"
  echo "PROXY_IMAGE=$PROXY"
  echo "BACKUP_IMAGE=$BACKUP"
} > "$MANIFEST_OUT" || die "write manifest"
cat "$MANIFEST_OUT"
