#!/usr/bin/env bash
# Regression test of the Telegram webhook rule in deploy/proxy/Caddyfile (README §11, P11-S7): only
# Telegram's published IPv4 ranges (149.154.160.0/20, 91.108.4.0/22) reach the API's webhook path;
# any other source gets the proxy's own 404 for every spelling of that path the API would route
# (Fastify decodes per segment, so /api/v1/telegram/%77ebhook is the webhook too). The secret
# header is passed to the API unchanged and never written to the access log.
#
# How: the real Caddyfile runs in front of an echo upstream named `api`. Clients sit on internal
# Docker networks whose subnets ARE the Telegram ranges (and their neighbours), so Caddy sees a
# real Telegram-range remote address. Internal networks: nothing leaves the machine.
#
# Usage:  bash deploy/proxy/webhook-ip-test.sh [Caddyfile]     (default: the one next to this file)
# Exit:   0 = every case as expected, 1 = a case failed or the setup broke.
# Images: CADDY_IMAGE and NODE_IMAGE (defaults as admin-prefix-test.sh) must already be present.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CADDYFILE=${1:-$HERE/Caddyfile}
CADDY_IMAGE=${CADDY_IMAGE:-caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d}
NODE_IMAGE=${NODE_IMAGE:-node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9}
API=api.webhook-test.invalid
P=ggpin-webhook-test-$$
# A fake secret of the production shape (32-256 of A-Za-z0-9_-); never a real one.
SECRET=webhook-ip-test-secret-0123456789abcdef
export MSYS_NO_PATHCONV=1
[ -r "$CADDYFILE" ] || { echo "Caddyfile not readable: $CADDYFILE" >&2; exit 1; }
WORK=$(mktemp -d) || exit 1
# name|subnet|client address|who
NETS='tg1|149.154.160.0/20|149.154.167.99|telegram
tg2|91.108.4.0/22|91.108.7.250|telegram
after|149.154.176.0/24|149.154.176.10|foreign
before|91.108.0.0/22|91.108.3.250|foreign
other|192.168.250.0/24|192.168.250.50|foreign'
NET_NAMES=$(printf '%s\n' "$NETS" | cut -d'|' -f1 | sed "s/^/$P-/" | tr '\n' ' ')
# $NET_NAMES unquoted on purpose: a list of network names (no spaces inside a name).
trap 'docker rm -f "$P-proxy" "$P-api" >/dev/null 2>&1; docker network rm $NET_NAMES >/dev/null 2>&1; rm -rf "$WORK"' EXIT
trap 'exit 1' INT TERM
cp "$CADDYFILE" "$WORK/Caddyfile" || exit 1
# The upstream echoes method, raw URI and the secret header it received.
printf '{\n\tadmin off\n}\n:5000 {\n\trespond "UPSTREAM {http.request.method} {http.request.orig_uri} secret={http.request.header.X-Telegram-Bot-Api-Secret-Token}" 200\n}\n' > "$WORK/Upstream"
MNT=$WORK
command -v cygpath >/dev/null 2>&1 && MNT=$(cygpath -w "$WORK")

while IFS='|' read -r name subnet _ _; do
  docker network create --internal --subnet "$subnet" "$P-$name" >/dev/null || exit 1
done <<EOF
$NETS
EOF
docker run -d --pull never --name "$P-api" --network "$P-other" --network-alias api \
  -v "$MNT/Upstream:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
docker run -d --pull never --name "$P-proxy" --network "$P-other" \
  -e SITE_DOMAIN=webhook-test.invalid -e API_DOMAIN=$API -e ADMIN_DOMAIN=admin.webhook-test.invalid \
  -e PROXY_TLS=internal -e PROXY_ACME_CA=https://acme-v02.api.letsencrypt.org/directory \
  -v "$MNT/Caddyfile:/etc/caddy/Caddyfile:ro" "$CADDY_IMAGE" >/dev/null || exit 1
for n in tg1 tg2 after before; do docker network connect "$P-$n" "$P-proxy" || exit 1; done

# One HTTPS request, the path byte for byte; prints "<status> <body>".
CLIENT='const [ip, host, method, path, secret] = process.argv.slice(1);
const headers = { Host: host, "Content-Type": "application/json" };
if (secret) headers["X-Telegram-Bot-Api-Secret-Token"] = secret;
const go = (left) => {
  const req = require("https").request({ host: ip, port: 443, method, path, servername: host, headers,
    rejectUnauthorized: false, timeout: 5000 }, (res) => {
    let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => console.log(res.statusCode, b));
  });
  req.on("error", (e) => (left > 0 ? setTimeout(() => go(left - 1), 500) : console.log("ERR", e.code)));
  req.end(method === "POST" ? "{\"update_id\":1}" : undefined);
};
go(20);'

fails=0
# run <net name> <expected: upstream|proxy404> <method> <path>
run() {
  local line client pip out got
  line=$(printf '%s\n' "$NETS" | grep "^$1|")
  client=$(printf '%s' "$line" | cut -d'|' -f3)
  pip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$P-$1\").IPAddress}}" "$P-proxy") || return 1
  out=$(docker run --rm --pull never --network "$P-$1" --ip "$client" --read-only --cap-drop ALL \
        --entrypoint node "$NODE_IMAGE" -e "$CLIENT" "$pip" "$API" "$3" "$4" "$SECRET")
  case "$out" in
    "200 UPSTREAM $3 $4 secret=$SECRET") got=upstream ;;
    '404 ') got=proxy404 ;;
    *) got="other($out)" ;;
  esac
  if [ "$got" = "$2" ]; then printf 'PASS  %-15s %-9s %s %s\n' "$client" "$got" "$3" "$4"
  else printf 'FAIL  %s expected %s, got %s: %s %s\n' "$client" "$2" "$got" "$3" "$4"; fails=$((fails + 1)); fi
}

WEBHOOK_FORMS='/api/v1/telegram/webhook
/api/v1/telegram/webhook?x=1
/api/v1/telegram/%77ebhook
/api/v1/%74elegram/webhook
/api/v1/telegram/webhook/
/api/v1/telegram/webhook/x
/API/V1/TELEGRAM/WEBHOOK
//api/v1/telegram/webhook
/api//v1/telegram/webhook'

echo "== Telegram ranges: the webhook reaches the API with the secret header unchanged"
for n in tg1 tg2; do
  run "$n" upstream POST /api/v1/telegram/webhook
  run "$n" upstream POST /api/v1/telegram/%77ebhook
done
echo "== outside the ranges (neighbours of both ranges, a private address): proxy 404 for every form"
for n in after before other; do
  while IFS= read -r p; do run "$n" proxy404 POST "$p"; done <<EOF
$WEBHOOK_FORMS
EOF
  run "$n" proxy404 GET /api/v1/telegram/webhook
done
echo "== control: other API paths are not limited by source address"
for n in other tg1; do run "$n" upstream GET /api/v1/catalog/categories; done

echo "== access log: no secret header, no secret value"
logs=$(docker logs "$P-proxy" 2>&1)
if printf '%s' "$logs" | grep -q -e "$SECRET" -e 'X-Telegram-Bot-Api-Secret-Token'; then
  echo "FAIL  the secret (or its header) is in the proxy log"; fails=$((fails + 1))
else
  echo "PASS  log lines=$(printf '%s\n' "$logs" | grep -c '"uri"') carry neither the header nor the value"
fi
printf '%s\n' "$logs" | grep -c '"remote_ip":"149.154.167.99"' | sed 's/^/INFO  log lines from 149.154.167.99: /'

printf '\nSUMMARY  fail=%d\n' "$fails"
[ "$fails" -eq 0 ] || exit 1
exit 0
