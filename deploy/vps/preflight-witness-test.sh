#!/usr/bin/env bash
# Regression test for preflight-witness.sh (SA L-1). No host, no network, no root: each case writes
# its own worker.env and ton_witness_api_key into a temp dir, sources the real preflight-witness.sh
# with preflight.sh's helpers, then checks the FAIL/WARN count, the text of a FAIL/WARN/PASS line, and
# that the key never reaches the output, not even under `set -x` (stdout and stderr are both checked).
# Runs anywhere with bash (Windows: Git Bash).
# Usage:  bash deploy/vps/preflight-witness-test.sh      Expected: SUMMARY fail=0, exit 0.
set -u
export LC_ALL=C
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

GOOD='AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_.=+/-'   # 42 characters of the allowlist
N=FULFILLMENT_DRY_RUN
LIVE="$N=false"
DRY="$N=true"

# run <name> <fails/warns> <text in a FAIL/WARN/PASS line, or ""> <worker.env body or -> <key body or ->
# The key body is written with printf '%b' (so \n is a line end, \0 a NUL); "-" = the file is not created.
TFAIL=0
n=0
run() {
  local name=$1 want=$2 text=$3 envb=$4 keyb=$5 d out got secret
  n=$((n + 1)); d=$WORK/$n; mkdir -p "$d/secrets"
  [ "$envb" = - ] || printf '%s\n' "$envb" >"$d/worker.env"
  [ "$keyb" = - ] || printf '%b' "$keyb" >"$d/secrets/ton_witness_api_key"
  if [ "${LINK:-0}" = 1 ]; then
    printf '%s\n' "$GOOD" >"$d/real"; ln -s "$d/real" "$d/secrets/ton_witness_api_key" 2>/dev/null
    # Git Bash without developer mode copies instead of linking: the case is proved on Linux only.
    [ -L "$d/secrets/ton_witness_api_key" ] || { printf 'SKIP  %s (no symlinks on this filesystem)\n' "$name"; return; }
  fi
  out=$(
    FAILS=0; WARNS=0; ENV_DIR=$d; SECRETS_DIR=$d/secrets
    pass() { printf 'PASS  %s\n' "$*"; }
    warn() { printf 'WARN  %s\n' "$*"; WARNS=$((WARNS + 1)); }
    fail() { printf 'FAIL  %s\n' "$*"; FAILS=$((FAILS + 1)); }
    section() { :; }
    # stderr joins stdout (checked below); TRACE=1: as `bash -x preflight.sh` would run it.
    exec 2>&1
    [ "${TRACE:-0}" = 1 ] && set -x
    # shellcheck source=preflight-witness.sh
    . "$HERE/preflight-witness.sh"
    set +x
    printf 'COUNT %d %d\n' "$FAILS" "$WARNS"
  )
  got=$(printf '%s\n' "$out" | sed -n 's/^COUNT \([0-9]*\) \([0-9]*\)$/\1\/\2/p')
  # The key itself (trimmed) must never be printed; the placeholder's random tail neither.
  secret=$(printf '%b' "$keyb" | tr -d ' \n\t\r\0')
  if [ "$got" = "$want" ] && { [ -z "$text" ] || printf '%s\n' "$out" | grep -E '^(FAIL|WARN|PASS)' | grep -q -F -- "$text"; } \
    && { [ "$keyb" = - ] || [ ${#secret} -lt 8 ] || ! printf '%s\n' "$out" | grep -q -F -- "${secret:2:20}"; }; then
    printf 'PASS  %s\n' "$name"
  else
    printf 'FAIL  %s (got %s, expected %s with "%s")\n' "$name" "$got" "$want" "$text"
    printf '%s\n' "$out" | grep -E '^(FAIL|WARN|PASS)' | sed 's/^/        /'
    TFAIL=$((TFAIL + 1))
  fi
}

PH='change-me-0123456789abcdef0123456789abcdef\n'   # SECRETS.md 1-buyruq shape
# The key shape (live rule).
run "live + runbook placeholder" 1/0 "is still a placeholder" "$LIVE" "$PH"
run "live + CHANGE-ME upper case" 1/0 "is still a placeholder" "$LIVE" 'CHANGE-ME-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n'
run "live + <...> example" 1/0 "is still a placeholder" "$LIVE" '<tonapi key from TON Console>\n'
run "live + real-shaped key" 0/0 "has the shape of a real tonapi key" "$LIVE" "$GOOD\n"
run "live + key with blanks around" 0/0 "has the shape of a real tonapi key" "$LIVE" "  $GOOD  \n\n"
run "live + 31 characters" 1/0 "refused (short)" "$LIVE" 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n'
run "live + 32 characters" 0/0 "" "$LIVE" 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n'
run "live + forbidden character" 1/0 "refused (badchars)" "$LIVE" "${GOOD}!\n"
run "live + blank inside" 1/0 "refused (badchars)" "$LIVE" "${GOOD} ${GOOD}\n"
run "live + two lines" 1/0 "refused (badchars)" "$LIVE" "${GOOD}\n${GOOD}\n"
run "live + NUL byte inside" 1/0 "refused (badchars)" "$LIVE" "${GOOD:0:20}\0${GOOD:20}\n"
run "live + NUL byte at the end" 1/0 "refused (badchars)" "$LIVE" "${GOOD}\0\n"
run "live + < inside the key" 1/0 "refused (badchars)" "$LIVE" "${GOOD}<x\n"
run "live + UTF-8 letter" 1/0 "refused (badchars)" "$LIVE" "${GOOD}\xc3\xa9\n"
run "live + empty file" 1/0 "refused (empty)" "$LIVE" '\n'
run "live + missing file" 1/0 "is missing" "$LIVE" -
LINK=1 run "live + symlink" 1/0 "refused (notfile)" "$LIVE" -
TRACE=1 run "set -x never traces the key" 0/0 "has the shape of a real tonapi key" "$LIVE" "$GOOD\n"
# Fail-closed dry-run detection: only a plain FULFILLMENT_DRY_RUN=true is a dry run.
run "unset = live rule" 1/0 "is still a placeholder" 'NODE_ENV=production' "$PH"
run "empty value = live rule" 1/0 "is still a placeholder" "$N=" "$PH"
run "export NAME=true = live rule" 1/0 "is still a placeholder" "export $DRY" "$PH"
run "NAME = true = live rule" 1/0 "is still a placeholder" "$N = true" "$PH"
run "\${X:-true} = live rule" 1/0 "is still a placeholder" "$N=\${X:-true}" "$PH"
run "TRUE upper case = live rule" 1/0 "is still a placeholder" "$N=TRUE" "$PH"
run "1 = live rule" 1/0 "is still a placeholder" "$N=1" "$PH"
run "true then false = live" 1/0 "is still a placeholder" "$DRY
$LIVE" "$PH"
run "false then true = live (any other line)" 1/0 "is still a placeholder" "$LIVE
$DRY" "$PH"
run "quoted false = live" 1/0 "is still a placeholder" "$N=\"false\"" "$PH"
run "indented true = live rule" 1/0 "is still a placeholder" "  $DRY" "$PH"
run "commented live line, plain true" 0/0 "is the placeholder" "# $LIVE
$DRY" "$PH"
run "commented line only = live rule" 1/0 "is still a placeholder" "# $DRY" "$PH"
run "dry + placeholder" 0/0 "is the placeholder" "$DRY" "$PH"
run "dry quoted + placeholder" 0/0 "is the placeholder" "$N='true'" "$PH"
run "dry with trailing blank" 0/0 "is the placeholder" "$DRY  " "$PH"
run "dry twice" 0/0 "is the placeholder" "$DRY
$N=\"true\"" "$PH"
run "dry + real-shaped key" 0/0 "has the shape of a real tonapi key" "$DRY" "$GOOD\n"
run "dry + forbidden character (warn)" 0/1 "not a usable key (badchars)" "$DRY" "${GOOD}#\n"
run "dry + missing file (secret section reports it)" 0/0 "" "$DRY" -
run "no worker.env (warn)" 0/1 "worker.env missing" - "$PH"

printf '\nSUMMARY fail=%d\n' "$TFAIL"
[ "$TFAIL" -eq 0 ]
