#!/usr/bin/env bash
# Regression test of the admin allowlist in deploy/proxy/Caddyfile (README §6, D-73 (10), phones
# 2026-12-09): only the WireGuard peers 10.66.0.2-10.66.0.5 (owner/partner computer, owner/partner
# phone) reach the admin SPA and the admin API on the admin name; the server's own 10.66.0.1, a peer
# address not yet added (10.66.0.6), a private and a public-like address get the proxy's own 404.
#
# How: the real Caddyfile runs in front of echo upstreams named `api` and `admin`. Clients sit on an
# internal Docker network whose subnet IS the WireGuard /24 (gateway moved to .254 so .1 is free),
# so Caddy sees the real peer address. Internal networks: nothing leaves the machine.
#
# Usage:  bash deploy/proxy/admin-vpn-test.sh [Caddyfile]     (default: the one next to this file)
#         Local computer only, never on the VPS (refused when 10.66.0.0/24 or wg0 is routed).
# Exit:   0 = every case as expected, 1 = a case failed or the setup broke.
# Images: CADDY_IMAGE and NODE_IMAGE (defaults as webhook-ip-test.sh) must already be present.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CADDYFILE=${1:-$HERE/Caddyfile}
CADDY_IMAGE=${CADDY_IMAGE:-caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d}
NODE_IMAGE=${NODE_IMAGE:-node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9}
ADMIN=admin.vpn-test.invalid
P=ggpin-admin-vpn-test-$$
export MSYS_NO_PATHCONV=1
[ -r "$CADDYFILE" ] || { echo "Caddyfile not readable: $CADDYFILE" >&2; exit 1; }
# Local computer only (SA L-4): on the VPS a Docker network on 10.66.0.0/24 would clash with wg0.
if command -v ip >/dev/null 2>&1 && ip route 2>/dev/null | grep -q -E '(^|[[:space:]])(10\.66\.0\.|dev wg0)'; then
  echo "10.66.0.0/24 or wg0 is routed on this host: do not run this on the VPS (local computer only)" >&2; exit 1
fi
WORK=$(mktemp -d) || exit 1
trap 'docker rm -f "$P-proxy" "$P-up" >/dev/null 2>&1; docker network rm "$P-wg" "$P-other" >/dev/null 2>&1; rm -rf "$WORK"' EXIT
trap 'exit 1' INT TERM
cp "$CADDYFILE" "$WORK/Caddyfile" || exit 1
printf '{\n\tadmin off\n}\n:5000 {\n\trespond "API {http.request.orig_uri}" 200\n}\n:8080 {\n\trespond "SPA {http.request.orig_uri}" 200\n}\n' > "$WORK/Upstream"
MNT=$WORK
command -v cygpath >/dev/null 2>&1 && MNT=$(cygpath -w "$WORK")

docker network create --internal --subnet 10.66.0.0/24 --gateway 10.66.0.254 "$P-wg" >/dev/null || exit 1
docker network create --internal --subnet 192.168.251.0/24 "$P-other" >/dev/null || exit 1
docker run -d --pull never --name "$P-up" --network "$P-other" --network-alias api --network-alias admin \
  -v "$MNT/Upstream:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
docker run -d --pull never --name "$P-proxy" --network "$P-other" \
  -e SITE_DOMAIN=vpn-test.invalid -e API_DOMAIN=api.vpn-test.invalid -e ADMIN_DOMAIN=$ADMIN \
  -e PROXY_TLS=internal -e PROXY_ACME_CA=https://acme-v02.api.letsencrypt.org/directory \
  -v "$MNT/Caddyfile:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
docker network connect --ip 10.66.0.200 "$P-wg" "$P-proxy" || exit 1

CLIENT='const [ip, host, path] = process.argv.slice(1);
const go = (left) => {
  const req = require("https").request({ host: ip, port: 443, method: "GET", path, servername: host,
    headers: { Host: host }, rejectUnauthorized: false, timeout: 5000 }, (res) => {
    let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => console.log(res.statusCode, b));
  });
  req.on("error", (e) => (left > 0 ? setTimeout(() => go(left - 1), 500) : console.log("ERR", e.code)));
  req.end();
};
go(20);'

fails=0
# run <network> <client ip> <expected: spa|api|proxy404> <path>
run() {
  local pip out got
  pip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-$1\").IPAddress}}" "$P-proxy") || return 1
  out=$(docker run --rm --pull never --network "$P-$1" --ip "$2" --read-only --cap-drop ALL \
        --entrypoint node "$NODE_IMAGE" -e "$CLIENT" "$pip" "$ADMIN" "$4")
  case "$out" in
    "200 SPA $4") got=spa ;;
    "200 API $4") got=api ;;
    '404 ') got=proxy404 ;;
    *) got="other($out)" ;;
  esac
  if [ "$got" = "$3" ]; then printf 'PASS  %-14s %-9s %s\n' "$2" "$got" "$4"
  else printf 'FAIL  %s expected %s, got %s: %s\n' "$2" "$3" "$got" "$4"; fails=$((fails + 1)); fi
}

echo "== peers (computers .2/.3, phones .4/.5): SPA and admin API pass"
for ip in 10.66.0.2 10.66.0.3 10.66.0.4 10.66.0.5; do
  run wg "$ip" spa /
  run wg "$ip" api /api/v1/admin/auth/me
done
echo "== not a peer: the server's own address, an unlisted peer, other addresses -> proxy 404"
for ip in 10.66.0.1 10.66.0.6 10.66.0.100; do
  run wg "$ip" proxy404 /
  run wg "$ip" proxy404 /api/v1/admin/auth/me
done
run other 192.168.251.50 proxy404 /
run other 192.168.251.50 proxy404 /api/v1/admin/auth/me

printf '\nSUMMARY  fail=%d\n' "$fails"
[ "$fails" -eq 0 ] || exit 1
exit 0
