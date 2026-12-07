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
# Promotion (SA M-1): a staging release builds all six images fresh (tags <sha>-<env>-<run>, never
# reused). A production release builds NO api/worker/migrate/proxy: it takes exactly the digests of
# the staging release (PROMOTE_MANIFEST) and checks each one by digest (pulled, revision label = this
# commit), so production runs the bytes staging ran. Tags are never trusted. web and admin inline
# their public URLs at build time, so they are built per environment.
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
  ! grep -vqE '^(#.*|(GGPIN_RELEASE|GGPIN_RELEASE_ENV|(API|WEB|ADMIN|WORKER|MIGRATE|PROXY)_IMAGE)=[^[:space:]]*)?$' \
    "$PROMOTE_MANIFEST" || die "staging manifest has unexpected lines"
  for k in GGPIN_RELEASE GGPIN_RELEASE_ENV API_IMAGE WORKER_IMAGE MIGRATE_IMAGE PROXY_IMAGE; do
    [ "$(grep -c "^$k=" "$PROMOTE_MANIFEST")" = 1 ] || die "staging manifest: $k must appear exactly once"
  done
  [ "$(sed -n 's/^GGPIN_RELEASE=//p' "$PROMOTE_MANIFEST")" = "$RELEASE_SHA" ] || die "staging manifest is for another commit"
  [ "$(sed -n 's/^GGPIN_RELEASE_ENV=//p' "$PROMOTE_MANIFEST")" = staging ] || die "PROMOTE_MANIFEST is not a staging release"
  API=$(promoted api API_IMAGE) || die "api"
  WORKER=$(promoted worker WORKER_IMAGE) || die "worker"
  MIGRATE=$(promoted migrate MIGRATE_IMAGE) || die "migrate"
  PROXY=$(promoted proxy PROXY_IMAGE) || die "proxy"
else
  API=$(build api . apps/api/Dockerfile --label "uz.ggpin.release-env=any") || die "api"
  WORKER=$(build worker . apps/worker/Dockerfile --label "uz.ggpin.release-env=any") || die "worker"
  MIGRATE=$(build migrate . apps/worker/Dockerfile --target migrate --label "uz.ggpin.release-env=any") || die "migrate"
  PROXY=$(build proxy deploy/proxy deploy/proxy/Dockerfile --label "uz.ggpin.release-env=any") || die "proxy"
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
} > "$MANIFEST_OUT" || die "write manifest"
cat "$MANIFEST_OUT"
