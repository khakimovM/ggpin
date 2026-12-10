# shellcheck shell=bash
# Sourced by preflight-roles.sh (not run on its own). READ-ONLY. SA L-1 (ton_witness): a LIVE
# fulfillment worker must not start with the runbook placeholder (`change-me-<rand>`, SECRETS.md
# 1-buyruq) or any value SECRETS-TONAPI.md 3a refuses. The same shape rule as the worker's
# witnessKeyProblem (apps/worker/src/config/ton-witness-env.ts): trimmed, not change-me* / <...>, only
# [A-Za-z0-9_.=+/-], at least 32 characters. Fail-closed (review FIX FIRST 1): the worker counts as
# a DRY RUN only when every uncommented worker.env line naming FULFILLMENT_DRY_RUN is exactly
# FULFILLMENT_DRY_RUN=true (bare or quoted); unset, false, `export ...`, `NAME = ...`, `${...}` or
# anything else gets the live rule. The key is read into this shell only to classify it: never
# printed, never traced (set +x), unset at once. A dry-run worker never reads the key, so there a
# placeholder is a PASS line that says the key must be replaced before going live.
# Uses: pass/warn/fail/section (preflight.sh), ENV_DIR, SECRETS_DIR.

# witness_dry_run FILE: 0 only when the file says FULFILLMENT_DRY_RUN=true and nothing else about it.
witness_dry_run() {
  local lines
  lines=$(grep -v -E '^[[:space:]]*#' "$1" | grep -F 'FULFILLMENT_DRY_RUN')
  [ -n "$lines" ] || return 1
  ! printf '%s\n' "$lines" | grep -q -v -x -E "FULFILLMENT_DRY_RUN=(true|\"true\"|'true')[[:space:]]*"
}

# witness_key_class FILE -> missing | notfile | empty | placeholder | badchars | short | ok
witness_key_class() {
  local - k
  set +x   # `bash -x preflight.sh` must never trace the key (restored on return by `local -`)
  if [ -L "$1" ]; then echo notfile; return; fi
  if [ ! -e "$1" ]; then echo missing; return; fi
  if [ ! -f "$1" ] || [ ! -r "$1" ]; then echo notfile; return; fi
  # Bytes first: $(cat) would silently drop a NUL, so any byte outside the allowlist, blanks and the
  # <> of the <...> placeholder (NUL, UTF-8, control characters) is refused before the value is looked
  # at; a < or > anywhere but around the whole value is then refused by the allowlist below.
  if [ "$(LC_ALL=C tr -d 'A-Za-z0-9_.=+/<>[:space:]-' <"$1" | wc -c)" -ne 0 ]; then echo badchars; return; fi
  k=$(cat -- "$1")
  # String.prototype.trim(): leading and trailing blanks and line ends.
  k=${k#"${k%%[![:space:]]*}"}; k=${k%"${k##*[![:space:]]}"}
  case "$k" in
    '') echo empty ;;
    [Cc][Hh][Aa][Nn][Gg][Ee]-[Mm][Ee]*|'<'*'>') echo placeholder ;;
    *[!A-Za-z0-9_.=+/-]*) echo badchars ;;
    *) if [ "${#k}" -ge 32 ]; then echo ok; else echo short; fi ;;
  esac
  unset k
}

# ---------------------------------------------------------------------------------------------
section "tonapi key for a live worker (SA L-1, D-60 (2), SECRETS-TONAPI.md 3)"
WITNESS_KEY_FILE="$SECRETS_DIR/ton_witness_api_key"
if [ ! -r "$ENV_DIR/worker.env" ]; then
  # No env file: compose cannot start the worker at all (env_file is required); preflight-access.sh reports it.
  warn "$ENV_DIR/worker.env missing: the tonapi key is not checked against FULFILLMENT_DRY_RUN"
else
  wcls=$(witness_key_class "$WITNESS_KEY_FILE")
  if ! witness_dry_run "$ENV_DIR/worker.env"; then
    case "$wcls" in
      ok) pass "live worker: $WITNESS_KEY_FILE has the shape of a real tonapi key (prove it with 3b: source=staged RESULT=PASSED)" ;;
      placeholder) fail "worker is not a plain FULFILLMENT_DRY_RUN=true (live rule) but $WITNESS_KEY_FILE is still a placeholder: write the real key (SECRETS-TONAPI.md 3) or set FULFILLMENT_DRY_RUN=true" ;;
      missing) fail "worker is not a plain FULFILLMENT_DRY_RUN=true (live rule) but $WITNESS_KEY_FILE is missing (SECRETS-TONAPI.md 3)" ;;
      *) fail "worker is not a plain FULFILLMENT_DRY_RUN=true (live rule) but $WITNESS_KEY_FILE is refused ($wcls): SECRETS-TONAPI.md 3 rewrites it" ;;
    esac
  else
    case "$wcls" in
      ok) pass "dry-run worker: $WITNESS_KEY_FILE has the shape of a real tonapi key" ;;
      placeholder) pass "dry-run worker: $WITNESS_KEY_FILE is the placeholder (replace it with SECRETS-TONAPI.md 3 before FULFILLMENT_DRY_RUN=false)" ;;
      missing) ;;   # reported by the secret-file section (compose refuses to start without it)
      *) warn "dry-run worker: $WITNESS_KEY_FILE is not a usable key ($wcls): a live worker would refuse it (SECRETS-TONAPI.md 3)" ;;
    esac
  fi
  unset wcls
fi
