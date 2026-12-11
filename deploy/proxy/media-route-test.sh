#!/usr/bin/env bash
# Regression test of the catalog picture routes in deploy/proxy/Caddyfile (D-105, README §6 and §11):
# - site name: only GET/HEAD `/media/<64 lower-case hex>.<png|jpg|webp>` goes to the api, rewritten
#   to `/api/v1/media/<file>`; any other method, extension, letter case, dot segment or encoded dot
#   stays with the web (whose own 404 answers it);
# - admin name: `/api/v1/media/<same shape>` reaches the api (the panel's preview); any other
#   `/api/v1/media/...` is the proxy's 404;
# - admin body limits: the upload `POST /api/v1/admin/media` takes up to 2 MB (1 MiB as base64 in
#   JSON is about 1.4 MB), every other admin API path keeps 1 MB.
#
# How: the real Caddyfile runs in front of echo upstreams named `api`, `web` and `admin` on an
# internal Docker network (nothing leaves the machine). Each echo names itself in an `X-Up` header,
# so a HEAD (no body) is told apart too; the api echo reads the body, so the proxy's limit answers.
#
# Usage:  bash deploy/proxy/media-route-test.sh [Caddyfile]   (default: the one next to this file)
#         Local computer only (Docker, local images, --pull never); not meant for the VPS.
# Exit:   0 = every case as expected, 1 = a case failed or the setup broke.
# Images: CADDY_IMAGE and NODE_IMAGE (defaults as webhook-ip-test.sh) must already be present.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CADDYFILE=${1:-$HERE/Caddyfile}
CADDY_IMAGE=${CADDY_IMAGE:-caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d}
NODE_IMAGE=${NODE_IMAGE:-node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9}
SITE=media-test.invalid
ADMIN=admin.media-test.invalid
P=ggpin-media-route-test-$$
export MSYS_NO_PATHCONV=1
[ -r "$CADDYFILE" ] || { echo "Caddyfile not readable: $CADDYFILE" >&2; exit 1; }
WORK=$(mktemp -d) || exit 1
trap 'docker rm -f "$P-proxy" "$P-up" >/dev/null 2>&1; docker network rm "$P" >/dev/null 2>&1; rm -rf "$WORK"' EXIT
trap 'exit 1' INT TERM
cp "$CADDYFILE" "$WORK/Caddyfile" || exit 1
printf '{\n\tadmin off\n}\n:5000 {\n\troute {\n\t\tvars body {http.request.body}\n\t\theader X-Up api\n\t\trespond "{http.request.orig_uri}" 200\n\t}\n}\n:3000 {\n\theader X-Up web\n\trespond "{http.request.orig_uri}" 200\n}\n:8080 {\n\theader X-Up spa\n\trespond "{http.request.orig_uri}" 200\n}\n' > "$WORK/Upstream"
# Docker Desktop on Windows needs a Windows path for bind mounts.
MNT=$WORK
command -v cygpath >/dev/null 2>&1 && MNT=$(cygpath -w "$WORK")

docker network create --internal "$P" >/dev/null || exit 1
docker run -d --pull never --name "$P-up" --network "$P" --network-alias api --network-alias web \
  --network-alias admin -v "$MNT/Upstream:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
docker run -d --pull never --name "$P-proxy" --network "$P" \
  -e SITE_DOMAIN=$SITE -e API_DOMAIN=api.$SITE -e ADMIN_DOMAIN=$ADMIN \
  -e PROXY_TLS=internal -e PROXY_ACME_CA=https://acme-v02.api.letsencrypt.org/directory \
  -v "$MNT/Caddyfile:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
PIP=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P\").IPAddress}}" "$P-proxy") || exit 1

# node -e CLIENT <proxy ip> <host> <path> <method> <body bytes>; prints "<status> <x-up|-> <body>".
# The path is sent byte for byte (no client-side cleaning of `..` or `%2e`).
CLIENT='const [ip, host, path, method, size] = process.argv.slice(1);
const body = Buffer.alloc(Number(size), 120);
let answered = false; // a 413 can arrive while the body is still being written (EPIPE after it)
const go = (left) => {
  const req = require("https").request({ host: ip, port: 443, method, path, servername: host,
    headers: { Host: host, "Content-Length": body.length }, rejectUnauthorized: false, timeout: 10000 }, (res) => {
    answered = true;
    let b = ""; res.on("data", (c) => (b += c));
    res.on("end", () => console.log(res.statusCode, res.headers["x-up"] ?? "-", b));
  });
  req.on("error", (e) => (answered ? undefined : left > 0 ? setTimeout(() => go(left - 1), 500) : console.log("ERR", e.code)));
  req.end(body);
};
go(20);'

fails=0
# run <host> <expected start of "<status> <x-up> <body>"> <path> [method] [body bytes]
run() {
  local out
  out=$(docker run --rm --pull never --network "$P" --read-only --cap-drop ALL \
        --entrypoint node "$NODE_IMAGE" -e "$CLIENT" "$PIP" "$1" "$3" "${4:-GET}" "${5:-0}" </dev/null)
  case "$out" in
    "$2"*) printf 'PASS  %-26s %-5s %s -> %s\n' "$1" "${4:-GET}" "$3" "$out" | cut -c1-220 ;;
    *) printf 'FAIL  %s %s %s: expected [%s], got [%s]\n' "$1" "${4:-GET}" "$3" "$2" "$out" | cut -c1-320
       fails=$((fails + 1)) ;;
  esac
}

H=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
UPPER=0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef

echo "== site: GET/HEAD of a picture path -> api /api/v1/media/<file>"
for ext in png jpg webp; do run $SITE "200 api /api/v1/media/$H.$ext" "/media/$H.$ext"; done
run $SITE "200 api " "/media/$H.png" HEAD

echo "== site: any other method or shape stays with the web (its 404)"
run $SITE "200 web /media/$H.png" "/media/$H.png" POST 10
run $SITE "200 web /media/$H.png" "/media/$H.png" PUT 10
run $SITE "200 web /media/$H.png" "/media/$H.png" DELETE
for p in "/media/$H.svg" "/media/$H.jpeg" "/media/$H.PNG" "/media/$UPPER.png" "/media/${H}0.png" \
  "/media/$H.png/" "/media/x/../$H.png" "/media/../x" "/media/../api/v1/admin/auth/me" \
  "/media/%2e%2e/api/v1/admin/x" "/media/%2e%2e%2f$H.png" "/media//$H.png" \
  "/Media/$H.png" "/media/$H.png;x" "/media/$H.png%00" "/media/" "/media"; do
  run $SITE "200 web $p" "$p"
done
run $SITE "200 web /" /
# An encoded character that decodes to the exact shape is the same picture: the api gets the decoded,
# canonical path (Caddy matches and rewrites on the decoded path), never the encoded one.
run $SITE "200 api /api/v1/media/$H.png" "/media/$H%2epng"

echo "== admin: the preview path -> api; any other /api/v1/media path -> proxy 404"
run $ADMIN "200 api /api/v1/media/$H.png" "/api/v1/media/$H.png"
run $ADMIN "200 api /api/v1/media/$H.webp" "/api/v1/media/$H.webp"
for p in /api/v1/media/x "/api/v1/media/x.png" "/api/v1/media/$H.svg" "/api/v1/media/$UPPER.png" \
  /api/v1/media "/api/v1/media/" "/api/v1/media/../health/ready" "/api/v1/media/%2e%2e/health/ready" \
  "/api/v1/media/$H.png/x"; do
  run $ADMIN "404 - " "$p"
done

echo "== admin body limits: the upload 2 MB, every other admin path 1 MB"
run $ADMIN "200 api /api/v1/admin/media" /api/v1/admin/media POST 1400000
run $ADMIN "200 api /api/v1/admin/media" /api/v1/admin/media POST 1900000
run $ADMIN "413" /api/v1/admin/media POST 2100000
run $ADMIN "413" /api/v1/admin/auth/status POST 1200000
run $ADMIN "413" /api/v1/admin/products/x POST 1200000
run $ADMIN "200 api /api/v1/admin/auth/status" /api/v1/admin/auth/status POST 900000

printf '\nSUMMARY  fail=%d\n' "$fails"
[ "$fails" -eq 0 ] || exit 1
exit 0
