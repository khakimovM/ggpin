#!/usr/bin/env bash
# ggpin: set (or remove) ONE variable in a root-owned env file (/etc/ggpin/<service>.env) without
# its value ever reaching the screen, the shell history, a command line or a log (P11-S5,
# deploy/vps/SECRETS.md). The value is generated here, typed at a hidden prompt, or read from a
# root-only file; it reaches awk through the environment of that one process, never through argv.
#
# Usage (root):  bash env-set.sh <env-file> <NAME> <source>
#   --random-b64url        48 random bytes, base64url (64 characters): JWT_*, *_PEPPER, webhook secret
#   --tty                  hidden prompt, asked twice (issued values: bot token, TON API key, api_hash)
#   --from-file <path>     the first line of a 0400/0600 root file
#   --from-env-line <file> [SRC]  the value of SRC (default NAME) in a KEY=VALUE file, e.g. a key
#                          CLI's output in /run/ggpin-incoming (last SRC= line wins; the file must
#                          be 0400/0600, any owner: the CLI runs as 10003/10004)
#   --db-url <role> <password-file>    postgresql://<role>:<password>@postgres:5432/ggpin
#   --redis-url <user> <password-file> redis://<user>:<password>@redis:6379
#   --unset                remove every uncommented NAME= line (e.g. a "<...>" placeholder)
#   --check                only check the file (plain NAME=value lines, no control byte); writes nothing
# Written as NAME='value': compose reads a single-quoted env_file value literally (no $ expansion,
# no " # comment", spaces kept), so a value containing ', \ or a control character is refused.
# Exception: compose.env is written as plain NAME=value, because deploy.sh/release-lib.sh read it
# with kv_get and refuse a quoted value (check_env_lines); a value it would misread (a blank, a
# quote, $, #, `) is refused there. Found on the first production deploy, 2026-12-11.
# The first uncommented NAME= line is replaced (later duplicates are dropped), else NAME is appended.
# The file is rewritten atomically (temp file in the same root-owned directory, 0600 root, then mv).
# Prints only "NAME set|removed in <file> (...)". Exit: 0 ok, 1 refused, 2 bad usage.
# (end of usage text)

set -u
export LC_ALL=C
usage() { sed -n '2,/(end of usage text)/p' "$0" | sed -e '/(end of usage text)/d' -e 's/^# \{0,1\}//'; }
die() { echo "env-set: $*" >&2; exit 1; }

[ $# -ge 3 ] || { usage >&2; exit 2; }
FILE=$1; NAME=$2; MODE=$3; shift 3
case "$NAME" in [A-Z]*) ;; *) die "NAME must look like FOO_BAR" ;; esac
case "$NAME" in *[!A-Z0-9_]*) die "NAME must look like FOO_BAR" ;; esac
case "$FILE" in /*) ;; *) die "<env-file> must be an absolute path" ;; esac
[ "$(id -u)" -eq 0 ] || die "run as root (the env files are 0600 root)"
DIR=$(dirname "$FILE")
{ [ -d "$DIR" ] && [ ! -L "$DIR" ]; } || die "directory $DIR missing or a symlink"
# Only root may create or swap files in it: else the temp file or the target could be replaced.
case "$(stat -c '%U %A' "$DIR")" in root\ d????-??-?) ;; *) die "$DIR must be owned by root and not group/other-writable" ;; esac
[ -L "$FILE" ] && die "$FILE is a symlink: refused"
[ ! -e "$FILE" ] || [ -f "$FILE" ] || die "$FILE is not a regular file"
# SA r8 M-A, CR r9 #4/#5: compose also reads `export NAME=`, `NAME: v`, `NAME = v` (last wins) and ends
# an unquoted value at " #", while this script and preflight read NAME= only. Such a file is refused;
# only line numbers are printed, never a value. The same literal as ENV_LINE_RE in preflight-select.sh.
# SA r10 F1: a quoted value ends the line (only blanks after it); no multi-line quotes.
ENV_LINE_RE='^([[:space:]]*|#.*|[A-Z][A-Z0-9_]*=("([^"\\]|\\.)*"[[:space:]]*|'"'"'[^'"'"']*'"'"'[[:space:]]*|([^[:space:]'"'"'"][^[:space:]]*([[:space:]]+[^[:space:]#][^[:space:]]*)*[[:space:]]*)?))$'
if [ -e "$FILE" ]; then
  # SA r10 F2: a NUL or another control byte (tab and newline aside) makes grep see "binary": refused.
  [ "$(tr -d '\t\n\040-\176\200-\377' < "$FILE" | wc -c)" -eq 0 ] || die "$FILE holds a NUL or control byte: rewrite it"
  odd=$(grep -a -n -v -E "$ENV_LINE_RE" "$FILE"); rc=$?
  [ "$rc" -le 1 ] || die "$FILE could not be read (grep exit $rc): nothing written"
  odd=$(printf '%s\n' "$odd" | sed '/^$/d' | cut -d: -f1 | paste -sd, -)
  [ -z "$odd" ] || die "$FILE line(s) $odd are not NAME=value, # comment or blank (or end in an unquoted ' #'): rewrite them first"
fi
# --check: only the checks above (README-3 pin step: the file is plain before a pin is taken from it).
[ "$MODE" = --check ] && { [ -f "$FILE" ] || die "$FILE missing"; echo "env-set: $FILE: plain NAME=value lines"; exit 0; }

# Refuses a secret file others may read. Called in THIS shell (never inside $(...), where die
# would only end the subshell and the value would still be used).
secret_file() {
  { [ -f "$1" ] && [ ! -L "$1" ]; } || die "$1 is not a regular file"
  case "$(stat -c '%a %U' "$1")" in '400 root'|'600 root') ;; *) die "$1 must be 0400/0600 root" ;; esac
}
# The first line of a file, without CR/LF (after secret_file).
first_line() { head -n 1 "$1" | tr -d '\r\n'; }
hex_ok() { case "$1" in *[!0-9a-f]*|'') return 1 ;; esac; [ "${#1}" -ge "$2" ]; }

TMP=""; TTY_MODE=0
cleanup() {
  [ "$TTY_MODE" -eq 1 ] && stty echo < /dev/tty 2>/dev/null
  [ -n "$TMP" ] && rm -f "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM          # exit runs the EXIT trap: echo back on, temp file removed
hidden() {
  # No prompt without -echo: a value typed into an echoing terminal is on screen (CR #7).
  stty -echo < /dev/tty || die "cannot switch terminal echo off: nothing asked"
  printf '%s' "$1" > /dev/tty
  IFS= read -r REPLY < /dev/tty; stty echo < /dev/tty; printf '\n' > /dev/tty
}

VAL=""
case "$MODE" in
  --random-b64url)
    command -v openssl >/dev/null || die "openssl missing (apt install openssl)"
    VAL=$(openssl rand -base64 48 | tr -d '\r\n=' | tr '+/' '-_') ;;
  --tty)
    [ -t 0 ] || die "--tty needs an interactive terminal"
    TTY_MODE=1
    hidden "$NAME (hidden): "; VAL=$REPLY
    hidden "again (hidden): "
    [ "$VAL" = "$REPLY" ] || die "the two entries differ: nothing written"
    REPLY= ;;
  --from-file)
    [ $# -eq 1 ] || { usage >&2; exit 2; }
    secret_file "$1"; VAL=$(first_line "$1") ;;
  --from-env-line)
    [ $# -ge 1 ] || { usage >&2; exit 2; }
    src=${2:-$NAME}
    case "$src" in [A-Z]*) ;; *) die "SRC must look like FOO_BAR" ;; esac
    case "$src" in *[!A-Z0-9_]*) die "SRC must look like FOO_BAR" ;; esac
    { [ -f "$1" ] && [ ! -L "$1" ]; } || die "$1 is not a regular file"
    case "$(stat -c '%a' "$1")" in 400|600) ;; *) die "$1 must be 0400/0600 (others must not read a sealed blob)" ;; esac
    VAL=$(sed -n "s/^$src=//p" "$1" | tail -n 1 | tr -d '\r') ;;
  --db-url)
    [ $# -eq 2 ] || { usage >&2; exit 2; }
    case "$1" in ggpin_owner|ggpin_api|ggpin_fulfillment|ggpin_bankfeed) ;; *) die "unknown role $1" ;; esac
    secret_file "$2"; pw=$(first_line "$2"); hex_ok "$pw" 32 || die "$2: expected >= 32 lowercase hex characters (openssl rand -hex 32)"
    # Two parts: the scanner's url-credentials rule would read one literal as a leaked password.
    VAL="postgresql://$1:$pw"; VAL="$VAL@postgres:5432/ggpin"; pw= ;;
  --redis-url)
    [ $# -eq 2 ] || { usage >&2; exit 2; }
    case "$1" in api|worker|bankfeed) ;; *) die "unknown Redis user $1" ;; esac
    secret_file "$2"; pw=$(first_line "$2"); hex_ok "$pw" 64 || die "$2: expected >= 64 lowercase hex characters (openssl rand -hex 32)"
    VAL="redis://$1:$pw"; VAL="$VAL@redis:6379"; pw= ;;
  --unset)
    [ $# -eq 0 ] || { usage >&2; exit 2; } ;;
  *) usage >&2; exit 2 ;;
esac

UNSET=0; [ "$MODE" = --unset ] && UNSET=1
if [ "$UNSET" -eq 0 ]; then
  [ -n "$VAL" ] || die "empty value: nothing written"
  case "$VAL" in *"<"*">"*|change-me*) die "the value is still a placeholder: nothing written" ;; esac
  case "$VAL" in *[[:cntrl:]]*) die "the value contains a control character: nothing written" ;; esac
  case "$VAL" in *"'"*) die "the value contains a single quote (it is written as NAME='value'): nothing written" ;; esac
  # Compose keeps a \ literal inside '...', but other readers of the file (shells, dotenv libraries)
  # may not: no issued secret needs one (SA L-B).
  case "$VAL" in *\\*) die "the value contains a backslash: nothing written" ;; esac
fi

# compose.env: unquoted (see the usage text), so only values that need no quoting.
PLAIN=0; [ "$(basename -- "$FILE")" = compose.env ] && PLAIN=1
if [ "$UNSET" -eq 0 ] && [ "$PLAIN" -eq 1 ]; then
  # C locale: [:graph:] is 0x21-0x7E only, so non-ASCII (e.g. a trailing NBSP compose would trim) is refused too.
  case "$VAL" in *[![:graph:]]*|*[\"\$#\`]*) die "compose.env takes plain NAME=value: printable ASCII without a blank, \", \$, # or a backtick: nothing written" ;; esac
fi

# A missing file is read as empty and created only by the final mv (no pre-created file to race).
SRC_FILE=$FILE; [ -e "$FILE" ] || SRC_FILE=/dev/null
removed=$(awk -v k="$NAME" '
  /^[[:space:]]*#/ { next }
  { l = $0; sub(/^[[:space:]]+/, "", l) }
  substr(l, 1, length(k) + 1) == k "=" { n++ }
  END { print n + 0 }' "$SRC_FILE")
umask 077
TMP=$(mktemp "$DIR/.env-set.XXXXXX") || die "cannot create a temp file"
GGPIN_ENV_VALUE=$VAL awk -v k="$NAME" -v unset="$UNSET" -v plain="$PLAIN" '
  BEGIN { v = ENVIRON["GGPIN_ENV_VALUE"]; q = (plain == 1) ? "" : sprintf("%c", 39) }
  /^[[:space:]]*#/ { print; next }
  { l = $0; sub(/^[[:space:]]+/, "", l) }
  substr(l, 1, length(k) + 1) == k "=" { if (!unset && !done) { print k "=" q v q; done = 1 }; next }
  { print }
  END { if (!unset && !done) print k "=" q v q }
' "$SRC_FILE" > "$TMP" || die "rewrite failed: $FILE unchanged"
chown root:root "$TMP" || die "cannot chown the temp file"
chmod 0600 "$TMP" || die "cannot chmod the temp file"
mv -f "$TMP" "$FILE" || die "cannot replace $FILE"
TMP=""
if [ "$UNSET" -eq 1 ]; then echo "$NAME removed in $FILE ($removed line(s))"
else echo "$NAME set in $FILE (${#VAL} characters)"; fi
VAL=
