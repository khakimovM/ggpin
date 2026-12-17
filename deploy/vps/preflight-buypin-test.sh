#!/usr/bin/env bash
# Regression test for the optional secrets in preflight-select.sh: a host without the BuyPin key (D-108)
# passes only while BUYPIN_MODE is off, one without the gift-card keys (D-115) only while compose.env
# names none of them, and no other secret or service gets that exception. No host, no network, no root:
# the real helper functions are cut out of preflight-select.sh.
# Usage:  bash deploy/vps/preflight-buypin-test.sh      Expected: SUMMARY fail=0, exit 0.
set -u
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
ENV_DIR=$(mktemp -d)
SECRETS_DIR=$ENV_DIR/secrets
trap 'rm -rf "$ENV_DIR"' EXIT
eval "$(sed -n -e '/^buypin_off() {/,/^}/p' -e '/^VOUCHER_SECRETS=/p' -e '/^vouchers_off() {/,/^}/p' \
  -e '/^voucher_files_unused() {/,/^}/p' -e '/^env_name_bad() {/,/^}/p' \
  -e '/^WORKER_ONLY_NAMES=/p' -e '/^API_ONLY_NAMES=/p' -e '/^FULFILLMENT_PREFIXES=/p' -e '/^secret_unset_ok() {/,/^}/p' -e '/^secret_names_old_ok() {/,/^}/p' \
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
sources() { printf '%b' "$1" >"$ENV_DIR/compose.env"; }

want no "no worker.env = not proved off" buypin_off
mode 'A=1\n'; want yes "no line = off" buypin_off
mode '#BUYPIN_MODE=live\n'; want yes "a comment does not count" buypin_off
mode 'BUYPIN_MODE=off\n'; want yes "off" buypin_off
mode "BUYPIN_MODE='off'\n"; want yes "quoted off" buypin_off
mode 'BUYPIN_MODE=readonly\n'; want no "readonly" buypin_off
mode 'BUYPIN_MODE=off\nBUYPIN_MODE=live\n'; want no "off, then live" buypin_off
mode 'export BUYPIN_MODE=live\n'; want no "export live" buypin_off

OLD='fragment_session_enc_key ton_witness_api_key wallet_enc_key'
sources 'A=1\n'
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

# The gift-card keys (D-115), with BuyPin on so that only their own rule can answer.
NOW='buypin_api_key fragment_session_enc_key ton_witness_api_key wallet_enc_key'
for s in 'A=1\n' '#VOUCHER_ENC_KEY_SOURCE=/x\n' 'VOUCHER_ENC_KEY_SOURCE=\n' 'VOUCHER_HASH_KEY_SOURCE=""\n'; do
  sources "$s"
  want yes "cards off: $s" vouchers_off
done
want yes "cards off: no file is fine" secret_unset_ok voucher_enc_key_api /dev/null
want no "cards off: another file is not" secret_unset_ok voucher_enc_key /etc/ggpin/secrets/wallet_enc_key
want no "cards off: the wallet key is still required" secret_unset_ok wallet_enc_key /dev/null
want yes "cards off: a worker from before the keys" secret_names_old_ok "$NOW" worker
want yes "cards off: an api from before the key" secret_names_old_ok '' api
want no "cards off: the api never sees the hash key" secret_names_old_ok 'voucher_hash_key' api
want no "cards off: bankfeed never sees a gift-card key" secret_names_old_ok 'bank_feed_enc_key voucher_enc_key' bankfeed
want yes "the new worker" secret_names_old_ok "$(expected_secrets worker)" worker
for s in VOUCHER_ENC_KEY VOUCHER_HASH_KEY VOUCHER_ENC_KEY_API; do
  sources "${s}_SOURCE=/etc/ggpin/secrets/x\n"
  want no "$s set = cards are on" vouchers_off
  want no "$s set: no key may be empty" secret_unset_ok voucher_enc_key /dev/null
  want no "$s set: the old worker is not enough" secret_names_old_ok "$NOW" worker
  want no "$s set: the old api is not enough" secret_names_old_ok '' api
done
# The files were made but compose.env was not changed: cards stay off, and preflight says so (WARN).
mkdir "$SECRETS_DIR"
sources 'A=1\n'
want no "no key file, no source: nothing to say" voucher_files_unused
for n in voucher_enc_key voucher_hash_key voucher_enc_key_api; do
  : >"$SECRETS_DIR/$n"
  want yes "$n without a source" voucher_files_unused
  rm "$SECRETS_DIR/$n"
done
: >"$SECRETS_DIR/voucher_enc_key"
sources 'VOUCHER_ENC_KEY_SOURCE=/etc/ggpin/secrets/voucher_enc_key\n'
want no "a source is set: the all-three check answers" voucher_files_unused
rm -f "$ENV_DIR/compose.env"
want no "no compose.env = not proved off" vouchers_off
want no "no compose.env: nothing to say" voucher_files_unused
# The key itself in an env file is refused for every service; the file names are not.
for s in api worker bankfeed migrate web; do
  for n in VOUCHER_ENC_KEY VOUCHER_HASH_KEY VOUCHER_ENC_KEY_V2 VOUCHER_HASH_KEY_FILE_OLD voucher_enc_key; do
    want yes "$s: $n is refused" env_name_bad "$s" "$n"
  done
done
want no "api: VOUCHER_ENC_KEY_FILE is not" env_name_bad api VOUCHER_ENC_KEY_FILE
want no "worker: VOUCHER_ENC_KEY_FILE is not" env_name_bad worker VOUCHER_ENC_KEY_FILE
want no "worker: VOUCHER_HASH_KEY_FILE is not" env_name_bad worker VOUCHER_HASH_KEY_FILE
want yes "api: VOUCHER_HASH_KEY_FILE is the worker's" env_name_bad api VOUCHER_HASH_KEY_FILE

printf '\nSUMMARY fail=%d\n' "$TFAIL"
[ "$TFAIL" -eq 0 ]
