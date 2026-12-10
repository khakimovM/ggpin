#!/usr/bin/env bash
# Regression test for preflight-dns.sh (README-4.md). No host, no network, no root: ss, ufw,
# systemctl, unbound-checkconf and dig are stubs on PATH, fed per case through STUB_* variables.
# Each case sources the real preflight-dns.sh with preflight.sh's helpers and checks the FAIL count
# and, for a failing case, the text of the FAIL line. Runs anywhere with bash (Windows: Git Bash).
# Usage:  bash deploy/vps/preflight-dns-test.sh      Expected: SUMMARY fail=0, exit 0.
set -u
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
STUBS=$(mktemp -d)
ENVD=$(mktemp -d)
trap 'rm -rf "$STUBS" "$ENVD"' EXIT

stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$STUBS/$1"; chmod +x "$STUBS/$1"; }
# shellcheck disable=SC2016  # the stub bodies are literal: they expand when the stub runs
{
stub ss 'printf "%s\n" "$STUB_SS"'
stub ufw 'printf "%s\n" "$STUB_UFW"'
stub systemctl 'case "$*" in *unbound-resolvconf*) printf "%s\n" "$STUB_RESOLVCONF" ;; *) exit "${STUB_UNIT_RC:-0}" ;; esac'
stub unbound-checkconf 'case "${1:-}/${2:-}" in -o/interface) printf "%s" "$STUB_IFACES" ;; -o/log-queries) printf "%s\n" "$STUB_LOGQ" ;; -o/log-replies) printf "%s\n" "$STUB_LOGR" ;; *) exit "${STUB_CHECK_RC:-0}" ;; esac'
# dig +short +time=2 +tries=1 @<server> <name> <type>
stub dig 'name=${*: -2:1}; type=${*: -1}
case "$name/$type" in
  admin.ggpin.uz/A) printf "%s" "$STUB_A" ;;
  admin.ggpin.uz/AAAA) printf "%s" "$STUB_AAAA" ;;
  */A) printf "%s" "$STUB_FWD" ;;
esac'
}
printf 'SITE_DOMAIN=ggpin.uz\nADMIN_DOMAIN=admin.ggpin.uz\n' >"$ENVD/compose.env"

GOOD_SS='udp UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:*
udp UNCONN 0 0 127.0.0.54:53 0.0.0.0:*
udp UNCONN 0 0 10.66.0.1:53 0.0.0.0:*
tcp LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*
tcp LISTEN 0 256 10.66.0.1:53 0.0.0.0:*
tcp LISTEN 0 4096 0.0.0.0:443 0.0.0.0:*'
GOOD_UFW='22/tcp on wg0               ALLOW       Anywhere
53/udp on wg0               ALLOW       Anywhere
53/tcp on wg0               ALLOW       Anywhere
53/udp (v6) on wg0          ALLOW       Anywhere (v6)'

# run <name> <fails[/warns]> <expected text in a FAIL or WARN line, or ""> [VAR=value ...]
TFAIL=0
run() {
  local name=$1 want=$2 text=$3; shift 3
  local out
  out=$(
    export PATH="$STUBS:$PATH" STUB_SS="$GOOD_SS" STUB_UFW="$GOOD_UFW" STUB_IFACES='10.66.0.1
' STUB_A='10.66.0.1
' STUB_AAAA='' STUB_FWD='203.0.113.10
' STUB_UNIT_RC=0 STUB_CHECK_RC=0 STUB_LOGQ=no STUB_LOGR=no STUB_RESOLVCONF=masked STUB_MISSING=''
    for kv in "$@"; do export "${kv?}"; done
    # ENV_FILE_BODY: this case's own compose.env (under ENVD, removed by the EXIT trap).
    if [ -n "${ENV_FILE_BODY:-}" ]; then ENVD=$ENVD/case; mkdir -p "$ENVD"; printf '%s\n' "$ENV_FILE_BODY" >"$ENVD/compose.env"; fi
    FAILS=0; WARNS=0; WG_IF=wg0; WG_ADDR=10.66.0.1; ENV_DIR=$ENVD
    pass() { printf 'PASS  %s\n' "$*"; }
    warn() { printf 'WARN  %s\n' "$*"; WARNS=$((WARNS + 1)); }
    fail() { printf 'FAIL  %s\n' "$*"; FAILS=$((FAILS + 1)); }
    section() { :; }
    # STUB_MISSING: commands this case pretends are not installed.
    have() { case " $STUB_MISSING " in *" $1 "*) return 1 ;; esac; command -v "$1" >/dev/null 2>&1; }
    env_value() { grep -E "^$1=" "$ENV_DIR/compose.env" | tail -n 1 | sed "s/^$1=//"; }
    # shellcheck source=preflight-dns.sh
    . "$HERE/preflight-dns.sh"
    printf 'COUNT %d %d\n' "$FAILS" "$WARNS"
  )
  local got; got=$(printf '%s\n' "$out" | sed -n 's/^COUNT \([0-9]*\) \([0-9]*\)$/\1\/\2/p')
  # <expected> is "<fails>" or "<fails>/<warns>"; the text is searched in the FAIL and WARN lines.
  case "$want" in */*) ;; *) got=${got%/*} ;; esac
  if [ "$got" = "$want" ] && { [ -z "$text" ] || printf '%s\n' "$out" | grep -E '^(FAIL|WARN)' | grep -q -F -- "$text"; }; then
    printf 'PASS  %s\n' "$name"
  else
    printf 'FAIL  %s (fails=%s, expected %s with "%s")\n' "$name" "$got" "$want" "$text"
    printf '%s\n' "$out" | grep -E '^(FAIL|WARN)' | sed 's/^/        /'
    TFAIL=$((TFAIL + 1))
  fi
}

run "good host" 0/0 ""
run "wildcard 0.0.0.0:53" 1 "port 53 listens on 0.0.0.0" STUB_SS="$GOOD_SS
udp UNCONN 0 0 0.0.0.0:53 0.0.0.0:*"
run "IPv6 wildcard [::]:53" 1 "port 53 listens on [::]" STUB_SS="$GOOD_SS
tcp LISTEN 0 4096 [::]:53 [::]:*"
run "star *:53" 1 "port 53 listens on *" STUB_SS="$GOOD_SS
udp UNCONN 0 0 *:53 *:*"
run "public address 203.0.113.5:53" 1 "port 53 listens on 203.0.113.5" STUB_SS="$GOOD_SS
udp UNCONN 0 0 203.0.113.5:53 0.0.0.0:*"
run "public IPv6 [2001:db8::5]:53" 1 "port 53 listens on [2001:db8::5]" STUB_SS="$GOOD_SS
tcp LISTEN 0 4096 [2001:db8::5]:53 [::]:*"
run "port 5353 is not 53" 0 "" STUB_SS="$GOOD_SS
udp UNCONN 0 0 0.0.0.0:5353 0.0.0.0:*"
run "no tcp listener on wg" 1 "nothing listens on tcp 10.66.0.1:53" STUB_SS="$(printf '%s\n' "$GOOD_SS" | grep -v '^tcp LISTEN 0 256 10.66.0.1:53')"
run "unbound bound to 0.0.0.0 too" 1 "unbound interface is '0.0.0.0 10.66.0.1'" STUB_IFACES='10.66.0.1
0.0.0.0
'
run "unbound with no interface" 1 "unbound interface is ''" STUB_IFACES=''
run "unbound config invalid" 1 "unbound-checkconf reports an error" STUB_CHECK_RC=1
run "unbound not enabled/active" 2 "unbound not enabled at boot" STUB_UNIT_RC=3
run "ufw tcp rule missing" 1 "no 53/tcp rule on wg0" STUB_UFW="$(printf '%s\n' "$GOOD_UFW" | grep -v '^53/tcp')"
run "ufw rule on eth0 only" 2 "no 53/udp rule on wg0" STUB_UFW='22/tcp on wg0               ALLOW       Anywhere
53 on eth0                  ALLOW       Anywhere'
run "ufw rule to the wg address" 0 "" STUB_UFW='10.66.0.1 53/udp on wg0     ALLOW       Anywhere
10.66.0.1 53/tcp on wg0     ALLOW       Anywhere'
run "admin answers the public IP" 1 "admin.ggpin.uz A is '203.0.113.10'" STUB_A='203.0.113.10
'
run "admin answers two addresses" 1 "admin.ggpin.uz A is '10.66.0.1 203.0.113.10'" STUB_A='10.66.0.1
203.0.113.10
'
run "admin has an AAAA" 1 "AAAA is '2001:db8::10'" STUB_AAAA='2001:db8::10
'
run "dig timeout text is not an answer" 1 "admin.ggpin.uz A is ''" STUB_A=';; communications error to 10.66.0.1#53: timed out
'
run "no forwarding (warn only)" 0/1 "does not resolve through 10.66.0.1" STUB_FWD=''
run "unbound logs queries" 1 "unbound log-queries is 'yes'" STUB_LOGQ=yes
run "unbound logs replies" 1 "unbound log-replies is 'yes'" STUB_LOGR=yes
run "unbound-resolvconf not masked (warn)" 0/1 "unbound-resolvconf.service is 'enabled'" STUB_RESOLVCONF=enabled
run "unbound not installed" 1 "unbound not installed" STUB_MISSING=unbound-checkconf
run "ss not installed" 1 "ss not found" STUB_MISSING=ss
run "dig not installed (warn)" 0/1 "dig not installed" STUB_MISSING=dig
run "ADMIN_DOMAIN missing (warn)" 0/1 "ADMIN_DOMAIN missing" ENV_FILE_BODY='SITE_DOMAIN=ggpin.uz'

printf '\nSUMMARY fail=%d\n' "$TFAIL"
[ "$TFAIL" -eq 0 ]
