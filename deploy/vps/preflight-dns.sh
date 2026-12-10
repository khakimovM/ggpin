# shellcheck shell=bash
# Sourced by preflight.sh after preflight-select.sh (not run on its own). READ-ONLY.
# The WireGuard DNS resolver for the admin name (owner decision 2026-12-09, README-4.md): a phone has
# no hosts file, so its tunnel config says DNS = <wg address>; unbound on the host answers the admin
# name with the wg address (A only, AAAA empty) and forwards every other name to the host resolver,
# because a phone sends ALL its queries there while the tunnel is up. Port 53 must never be
# reachable from outside: only the wg address and loopback (systemd-resolved) may listen on it, ufw
# allows it only on the wg interface (a public 53 rule already FAILs in preflight.sh), and unbound's
# own config names only the wg address. Uses WG_IF, WG_ADDR, ENV_DIR, env_value (preflight-select.sh),
# have, pass/warn/fail/section. Regression test without a host: preflight-dns-test.sh (stubs).

section "WireGuard DNS for the admin name (README-4.md): port 53 only on $WG_ADDR"
dns_wg_re=${WG_ADDR//./\\.}
if have ss; then
  dns_l53=$(ss -H -ltnu 2>/dev/null | awk '{print $1, $5}' | grep -E ':53$')
  # Allowed: the wg address and loopback (systemd-resolved's 127.0.0.53%lo and 127.0.0.54). Anything
  # else (0.0.0.0, *, [::], the public IP) would be an open resolver behind one firewall mistake.
  dns_odd=$(printf '%s\n' "$dns_l53" | awk '{print $2}' | sed -E 's/%[^]:]*//; s/:53$//' | grep . \
    | grep -v -E '^(127\.[0-9.]+|\[::1\]|'"$dns_wg_re"')$' | sort -u | tr '\n' ' ')
  if [ -z "$dns_odd" ]; then pass "port 53 listens only on $WG_ADDR and loopback"
  else fail "port 53 listens on ${dns_odd}(only $WG_ADDR and loopback are allowed: README-4.md)"; fi
  for dns_p in udp tcp; do
    if printf '%s\n' "$dns_l53" | grep -q -x "$dns_p $dns_wg_re:53"; then pass "$dns_p $WG_ADDR:53 listening"
    else fail "nothing listens on $dns_p $WG_ADDR:53 (phones cannot resolve the admin name: README-4.md)"; fi
  done
else
  fail "ss not found: port 53 listeners not checked"
fi

if have unbound-checkconf; then
  if unbound-checkconf >/dev/null 2>&1; then pass "unbound-checkconf: config valid"; else fail "unbound-checkconf reports an error"; fi
  dns_ifs=$(unbound-checkconf -o interface 2>/dev/null | grep . | sort -u | tr '\n' ' ')
  if [ "$dns_ifs" = "$WG_ADDR " ]; then pass "unbound interface: $WG_ADDR only"
  else fail "unbound interface is '${dns_ifs% }', expected only $WG_ADDR (README-4.md)"; fi
  # The phones' queries are their whole browsing history: never written to the log (SA L-2).
  for dns_o in log-queries log-replies; do
    dns_v=$(unbound-checkconf -o "$dns_o" 2>/dev/null | grep . | tr '\n' ' ')
    if [ "$dns_v" = "no " ]; then pass "unbound $dns_o: no"; else fail "unbound $dns_o is '${dns_v% }', expected no (README-4.md)"; fi
  done
  if systemctl is-enabled --quiet unbound 2>/dev/null; then pass "unbound enabled at boot"; else fail "unbound not enabled at boot"; fi
  if systemctl is-active --quiet unbound 2>/dev/null; then pass "unbound active"; else fail "unbound is not active"; fi
  # Ubuntu's unbound-resolvconf.service would register unbound as the HOST's resolver (SA I-1).
  dns_rc=$(systemctl is-enabled unbound-resolvconf.service 2>/dev/null)
  if [ "$dns_rc" = masked ]; then pass "unbound-resolvconf.service masked (host resolver untouched)"
  else warn "unbound-resolvconf.service is '${dns_rc:-unknown}', expected masked (README-4.md)"; fi
else
  fail "unbound not installed (README-4.md): phones cannot open the admin panel"
fi

if have ufw; then
  dns_rules=$(ufw status 2>/dev/null | grep -E '[[:space:]]ALLOW([[:space:]]|$)' | sed -E 's/ \(v6\)//')
  for dns_p in udp tcp; do
    if printf '%s\n' "$dns_rules" | grep -q -E "^($dns_wg_re )?53(/$dns_p)? on ${WG_IF}[[:space:]]"; then pass "ufw: 53/$dns_p allowed on $WG_IF"
    else fail "ufw: no 53/$dns_p rule on $WG_IF (README-4.md)"; fi
  done
fi

# The answer itself, asked from the host to the wg address (the source is then the wg address too).
dns_adm=""; dns_site=""
if [ -r "$ENV_DIR/compose.env" ]; then dns_adm=$(env_value ADMIN_DOMAIN); dns_site=$(env_value SITE_DOMAIN); fi
case "$dns_adm" in
  ''|*[!a-z0-9.-]*) warn "ADMIN_DOMAIN missing in $ENV_DIR/compose.env or not a plain name: the resolver's answer not checked"; dns_adm="" ;;
esac
dns_q() { dig +short +time=2 +tries=1 @"$WG_ADDR" "$1" "$2" 2>/dev/null | grep -v -E '^(;|$)'; }
if [ -n "$dns_adm" ] && have dig; then
  dns_a=$(dns_q "$dns_adm" A | tr '\n' ' ')
  if [ "$dns_a" = "$WG_ADDR " ]; then pass "$dns_adm A -> $WG_ADDR (through the tunnel)"
  else fail "$dns_adm A is '${dns_a% }', expected only $WG_ADDR (phones would reach the public IP: 404)"; fi
  dns_aaaa=$(dns_q "$dns_adm" AAAA | tr '\n' ' ')
  if [ -z "$dns_aaaa" ]; then pass "$dns_adm AAAA empty (phones use the tunnel address)"
  else fail "$dns_adm AAAA is '${dns_aaaa% }': a phone with IPv6 would bypass the tunnel"; fi
  case "$dns_site" in
    ''|*[!a-z0-9.-]*) warn "SITE_DOMAIN missing in compose.env: forwarding not checked" ;;
    *) if [ -n "$(dns_q "$dns_site" A)" ]; then pass "other names are forwarded ($dns_site resolves through $WG_ADDR)"
       else warn "$dns_site does not resolve through $WG_ADDR: phones lose every other name while the VPN is on"; fi ;;
  esac
elif [ -n "$dns_adm" ]; then
  warn "dig not installed (sudo apt-get install bind9-dnsutils): the resolver's answer not checked"
fi
