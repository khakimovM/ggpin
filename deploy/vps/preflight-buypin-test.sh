#!/usr/bin/env bash
# Regression test for the optional BuyPin secret (D-108) in preflight-select.sh: a host without the key
# passes only while BUYPIN_MODE is off, and no other secret or service gets that exception. No host,
# no network, no root: the real helper functions are cut out of preflight-select.sh.
# Usage:  bash deploy/vps/preflight-buypin-test.sh      Expected: SUMMARY fail=0, exit 0.
set -u
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
ENV_DIR=$(mktemp -d)
trap 'rm -rf "$ENV_DIR"' EXIT
eval "$(sed -n -e '/^buypin_off() {/,/^}/p' -e '/^secret_unset_ok() /p' -e '/^secret_names_old_ok() /p' \
  -e '/^expected_secrets() {/,/^}/p' "$HERE/preflight-select.sh")"
TFAIL=0
# want <yes|no> <name> <command...>
want() {
  local w=$1 name=$2 got=no
  shift 2
  if "$@"; then got=yes; fi
  if [ "$got" = "$w" ]; then echo "PASS  $name"; else echo "FAIL  $name (got $got)"; TFAIL=$((TFAIL + 1)); fi
}
mode() { printf '%b' "$1" >"$ENV_DIR/worker.env"; }

want no "no worker.env = not proved off" buypin_off
mode 'A=1\n'; want yes "no line = off" buypin_off
mode '#BUYPIN_MODE=live\n'; want yes "a comment does not count" buypin_off
mode 'BUYPIN_MODE=off\n'; want yes "off" buypin_off
mode "BUYPIN_MODE='off'\n"; want yes "quoted off" buypin_off
mode 'BUYPIN_MODE=readonly\n'; want no "readonly" buypin_off
mode 'BUYPIN_MODE=off\nBUYPIN_MODE=live\n'; want no "off, then live" buypin_off
mode 'export BUYPIN_MODE=live\n'; want no "export live" buypin_off

OLD='fragment_session_enc_key ton_witness_api_key wallet_enc_key'
mode 'BUYPIN_MODE=off\n'
want yes "off: no key is fine" secret_unset_ok buypin_api_key /dev/null
want no "off: another file is not" secret_unset_ok buypin_api_key /etc/ggpin/secrets/wallet_enc_key
want no "off: no other secret may be empty" secret_unset_ok wallet_enc_key /dev/null
want yes "off: a worker from before the secret" secret_names_old_ok "$OLD" worker
want no "off: bankfeed gets no exception" secret_names_old_ok "$OLD" bankfeed
want no "off: a missing wallet key is still a FAIL" secret_names_old_ok 'fragment_session_enc_key ton_witness_api_key' worker
mode 'BUYPIN_MODE=readonly\n'
want no "readonly: the key is required" secret_unset_ok buypin_api_key /dev/null
want no "readonly: the old worker is not enough" secret_names_old_ok "$OLD" worker

printf '\nSUMMARY fail=%d\n' "$TFAIL"
[ "$TFAIL" -eq 0 ]
