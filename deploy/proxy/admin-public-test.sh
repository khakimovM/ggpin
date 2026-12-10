#!/usr/bin/env bash
# Regression test of the admin vhost in deploy/proxy/Caddyfile (README §6; D-98:
# the admin panel is public, WireGuard guards SSH only). From ANY client address the admin name serves
# the SPA, the admin API (/api/v1/admin, /api/v1/admin/*) and the liveness probe; every other /api path
# (orders, readiness, the webhook, other letter case, dot segments, //, %2f, %5c, %00, ;, trailing /) and
# the admin image's /healthz are the proxy's own 404; OPTIONS, a Host in other letter case and SNI != Host
# (both ways) follow the Host's site rules only; and the body
# limits hold (admin API 1 MB, SPA 64 KB). The API gets X-Forwarded-For = the client's own address (a
# spoofed one is dropped), which its admin rate limits and login alerts rely on.
#
# How: the real Caddyfile runs in front of echo upstreams named `api` and `admin`. Clients sit on
# internal Docker networks (a private, a WireGuard-like and a documentation "public" range), so Caddy
# sees each client's own address. Internal networks: nothing leaves the machine.
#
# Usage:  bash deploy/proxy/admin-public-test.sh [Caddyfile]   (default: the one next to this file)
#         Local computer only (Docker, local images, --pull never); not meant for the VPS.
# Exit:   0 = every case as expected, 1 = a case failed or the setup broke.
# Images: CADDY_IMAGE and NODE_IMAGE (defaults as webhook-ip-test.sh) must already be present.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CADDYFILE=${1:-$HERE/Caddyfile}
CADDY_IMAGE=${CADDY_IMAGE:-caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d}
NODE_IMAGE=${NODE_IMAGE:-node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9}
ADMIN=admin.public-test.invalid
P=ggpin-admin-public-test-$$
export MSYS_NO_PATHCONV=1
[ -r "$CADDYFILE" ] || { echo "Caddyfile not readable: $CADDYFILE" >&2; exit 1; }
WORK=$(mktemp -d) || exit 1
trap 'docker rm -f "$P-proxy" "$P-up" >/dev/null 2>&1; docker network rm "$P-a" "$P-b" "$P-c" "$P-other" >/dev/null 2>&1; rm -rf "$WORK"' EXIT
trap 'exit 1' INT TERM
cp "$CADDYFILE" "$WORK/Caddyfile" || exit 1
# The api echo READS the body (vars on {http.request.body}), so the proxy's body limit is what answers.
printf '{\n\tadmin off\n}\n:5000 {\n\troute {\n\t\tvars body {http.request.body}\n\t\trespond "API {http.request.orig_uri} xff={http.request.header.X-Forwarded-For}" 200\n\t}\n}\n:8080 {\n\trespond "SPA {http.request.orig_uri}" 200\n}\n' > "$WORK/Upstream"
MNT=$WORK
command -v cygpath >/dev/null 2>&1 && MNT=$(cygpath -w "$WORK")

# a = private LAN, b = a WireGuard-like range, c = TEST-NET-3 (stands in for a public address).
docker network create --internal --subnet 192.168.250.0/24 "$P-a" >/dev/null || exit 1
docker network create --internal --subnet 10.77.0.0/24 "$P-b" >/dev/null || exit 1
docker network create --internal --subnet 203.0.113.0/24 "$P-c" >/dev/null || exit 1
docker network create --internal --subnet 192.168.251.0/24 "$P-other" >/dev/null || exit 1
docker run -d --pull never --name "$P-up" --network "$P-other" --network-alias api --network-alias admin \
  -v "$MNT/Upstream:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
docker run -d --pull never --name "$P-proxy" --network "$P-other" \
  -e SITE_DOMAIN=public-test.invalid -e API_DOMAIN=api.public-test.invalid -e ADMIN_DOMAIN=$ADMIN \
  -e PROXY_TLS=internal -e PROXY_ACME_CA=https://acme-v02.api.letsencrypt.org/directory \
  -v "$MNT/Caddyfile:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
docker network connect --ip 192.168.250.250 "$P-a" "$P-proxy" && docker network connect --ip 10.77.0.250 "$P-b" "$P-proxy" \
  && docker network connect --ip 203.0.113.250 "$P-c" "$P-proxy" || exit 1

# node -e CLIENT <proxy ip> <sni> <host> <path> <method> <body bytes>; prints "<status> <body>".
CLIENT='const [ip, sni, host, path, method, size] = process.argv.slice(1);
const body = Buffer.alloc(Number(size), 120);
let answered = false; // a 413 can arrive while the body is still being written (EPIPE after it)
const go = (left) => {
  const req = require("https").request({ host: ip, port: 443, method, path, servername: sni,
    headers: { Host: host, "Content-Length": body.length, "X-Forwarded-For": "198.51.100.9" }, rejectUnauthorized: false, timeout: 5000 }, (res) => {
    answered = true;
    let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => console.log(res.statusCode, b));
  });
  req.on("error", (e) => (answered ? undefined : left > 0 ? setTimeout(() => go(left - 1), 500) : console.log("ERR", e.code)));
  req.end(body);
};
go(20);'

fails=0
# run <network> <client ip> <expected: spa|api|proxy404|413> <path> [method] [body bytes] [sni] [host]
run() {
  local pip out got
  pip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-$1\").IPAddress}}" "$P-proxy") || return 1
  out=$(docker run --rm --pull never --network "$P-$1" --ip "$2" --read-only --cap-drop ALL \
        --entrypoint node "$NODE_IMAGE" -e "$CLIENT" "$pip" "${7:-$ADMIN}" "${8:-$ADMIN}" "$4" "${5:-GET}" "${6:-0}" </dev/null)
  case "$out" in
    "200 SPA $4") got=spa ;;
    "200 API $4 xff=$2") got=api ;;
    '404 ') got=proxy404 ;;
    '413 '*) got=413 ;;
    *) got="other($out)" ;;
  esac
  if [ "$got" = "$3" ]; then printf 'PASS  %-15s %-9s %s %s%s\n' "$2" "$got" "${5:-GET}" "$4" "${7:+  sni=$7 host=${8:-$ADMIN}}"
  else printf 'FAIL  %s expected %s, got %s: %s %s%s\n' "$2" "$3" "$got" "${5:-GET}" "$4" "${7:+  sni=$7 host=${8:-$ADMIN}}"; fails=$((fails + 1)); fi
}

echo "== any client address: SPA, admin API (login routes included) and liveness pass"
while read -r net ip; do
  [ -n "$net" ] || continue
  run "$net" "$ip" spa /
  run "$net" "$ip" spa /orders/123
  run "$net" "$ip" api /api/v1/admin
  run "$net" "$ip" api /api/v1/admin/auth/me
  run "$net" "$ip" api /api/v1/admin/auth/status POST 16
  run "$net" "$ip" api /api/v1/health/live
done <<'CLIENTS'
a 192.168.250.50
b 10.77.0.2
b 10.77.0.200
c 203.0.113.7
CLIENTS

echo "== non-admin API paths on the admin name -> proxy 404 (from a public-like address)"
for p in /api /api/v1 /api/v1/orders /api/v1/orders/x /api/v1/wallet /api/v1/health/ready /api/v1/health \
  /api/v1/telegram/webhook /api/v1/auth/me /api/v1/administrator /API/V1/ADMIN/auth/me /Api/v1/admin \
  /api/v1/admin/../orders /api/v1/admin/%2e%2e/orders /api/v1/admin/./auth/me /api/v1/health/live/x \
  //api/v1/admin/x /api/v1//admin/x /api/v1/admin%2f..%2forders /api/v1/admin%5c..%5corders \
  /api/v1/admin%00/x /api/v1/admin. '/api/v1/admin;x' /api/v1/health/live/ /api/v1/admin%2e%2e \
  /healthz /HEALTHZ /healthz/x; do
  run c 203.0.113.7 proxy404 "$p"
done
run c 203.0.113.7 proxy404 /api/v1/telegram/webhook POST 16

echo "== OPTIONS: admin API passes (the API answers CORS itself), the rest of /api stays 404"
run c 203.0.113.7 api /api/v1/admin/auth/me OPTIONS
run c 203.0.113.7 proxy404 /api/v1/orders OPTIONS
run c 203.0.113.7 spa / OPTIONS

API_NAME=api.public-test.invalid
MIXED=ADMIN.Public-Test.INVALID
echo "== Host in other letter case, SNI != Host: the Host header picks the site, never a mix of two"
run c 203.0.113.7 spa / GET 0 "$MIXED" "$MIXED"
run c 203.0.113.7 api /api/v1/admin/auth/me GET 0 "$MIXED" "$MIXED"
run c 203.0.113.7 proxy404 /api/v1/orders GET 0 "$MIXED" "$MIXED"
# admin SNI, api Host: the api site's rules (admin API closed there; no SPA)
run c 203.0.113.7 proxy404 /api/v1/admin/auth/me GET 0 "$ADMIN" "$API_NAME"
run c 203.0.113.7 api / GET 0 "$ADMIN" "$API_NAME"
# api SNI, admin Host: the admin site's rules (only the admin API reaches the api upstream)
run c 203.0.113.7 proxy404 /api/v1/orders GET 0 "$API_NAME" "$ADMIN"
run c 203.0.113.7 proxy404 /api/v1/health/ready GET 0 "$API_NAME" "$ADMIN"
run c 203.0.113.7 spa / GET 0 "$API_NAME" "$ADMIN"

echo "== body limits: admin API 1 MB, SPA 64 KB"
run c 203.0.113.7 api /api/v1/admin/x POST 1000000
run c 203.0.113.7 413 /api/v1/admin/x POST 1100000
run c 203.0.113.7 413 / POST 70000

printf '\nSUMMARY  fail=%d\n' "$fails"
[ "$fails" -eq 0 ] || exit 1
exit 0
