# shellcheck shell=bash
# Sourced by preflight.sh after preflight-runtime.sh (not run on its own). READ-ONLY. P11-S5 / S6-F:
# each env file uses its OWN Postgres role and Redis user (never the superuser, never another
# service's), holds no other process's secret names, and the installed Redis ACL file is the repo
# template with only the password hashes filled in. No password is printed or kept in a shell
# variable: awk reads it, and only its length, character class and SHA-256 leave the pipe.
# Uses preflight.sh's helpers (pass/warn/fail/section/have) and COMPOSE_FILE, ENV_DIR, SECRETS_DIR.

DEPLOY_DIR=$(dirname "$COMPOSE_FILE")
ACL_FILE="$SECRETS_DIR/redis_users.acl"
ACL_TEMPLATE="$DEPLOY_DIR/env/redis-users.acl.example"
INCOMING_DIR="/run/ggpin-incoming"

# Uncommented variable names of an env file (sorted, unique).
env_names() { sed -n -E 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=.*/\1/p' "$1" | sort -u; }
# The last uncommented NAME=value of an env file (compose: the last one wins), parsed as a URL.
# mode=fields prints "scheme user host port path pwlen pwclass count" (password never printed);
# mode=pw prints the password itself, only ever into a pipe (sha256sum).
url_part() {
  awk -v k="$2" -v mode="$3" '
    /^[[:space:]]*#/ { next }
    { l = $0; sub(/^[[:space:]]+/, "", l) }
    substr(l, 1, length(k) + 1) == k "=" { v = substr(l, length(k) + 2); n++ }
    END {
      if (n == 0) { if (mode == "fields") print "MISSING"; exit }
      sub(/[[:space:]]+$/, "", v)
      if (v ~ /^".*"$/ || v ~ /^\047.*\047$/) v = substr(v, 2, length(v) - 2)
      # ?user=/&password= override the userinfo in pg-connection-string (SA S5E-5): never parsed.
      if (index(v, "?") > 0) { if (mode == "fields") print "QUERY"; exit }
      p = index(v, "://"); if (p == 0) { if (mode == "fields") print "BAD"; exit }
      scheme = substr(v, 1, p - 1); rest = substr(v, p + 3)
      # A '/' in the password moves host/port/path (SA r8 L-B): nothing of it is parsed or printed.
      s = index(rest, "/"); if (s > 0 && index(substr(rest, s), "@") > 0) { if (mode == "fields") print "SLASH"; exit }
      cut = length(rest) + 1; s = index(rest, "/"); q = index(rest, "?")
      if (s > 0) cut = s; if (q > 0 && q < cut) cut = q
      auth = substr(rest, 1, cut - 1); path = substr(rest, cut); sub(/\?.*/, "", path)
      at = 0; for (i = length(auth); i > 0; i--) if (substr(auth, i, 1) == "@") { at = i; break }
      user = ""; pw = ""; hp = auth
      if (at > 0) {
        ui = substr(auth, 1, at - 1); hp = substr(auth, at + 1); c = index(ui, ":")
        if (c == 0) user = ui; else { user = substr(ui, 1, c - 1); pw = substr(ui, c + 1) }
      }
      c = index(hp, ":"); host = hp; port = ""; if (c > 0) { host = substr(hp, 1, c - 1); port = substr(hp, c + 1) }
      if (mode == "pw") { printf "%s", pw; exit }
      cls = "other"; if (pw ~ /^[0-9a-f]+$/) cls = "hex"
      if (pw ~ /[<>]/ || tolower(pw) ~ /^change-me/) cls = "placeholder"
      printf "%s %s %s %s %s %d %s %d\n", scheme, (user == "" ? "-" : user), (host == "" ? "-" : host),
        (port == "" ? "-" : port), (path == "" ? "-" : path), length(pw), cls, n
    }' "$1"
}
# A URL user as it may be printed: a known role name, else <other> (a password typed as the user; CR #4).
shown_user() {
  case "$1" in -|ggpin|ggpin_api|ggpin_fulfillment|ggpin_bankfeed|ggpin_owner|ggpin_backup|api|worker|bankfeed|ops) echo "$1" ;; *) echo "<other>" ;; esac
}
# A host, port, path or flag as it may be printed: plain lower-case token only (SA S5F-5).
shown_tok() { case "$1" in ''|*[!a-z0-9._/-]*) echo "<other>" ;; *) echo "$1" ;; esac; }
pw_sha() { url_part "$1" "$2" pw | sha256sum | cut -c1-64; }
# envfile_value FILE NAME. Not env_value: that is preflight-select.sh's compose.env reader, which
# runtime and roles call after this file is sourced (a redefinition here broke WORKER_IMAGE: CR).
# The last uncommented NAME= value as compose reads it: leading blanks dropped, a '...' or "..."
# value up to its closing quote, an unquoted one up to " #" with trailing blanks dropped.
envfile_value() {
  awk -v k="$2" '
    /^[[:space:]]*#/ { next }
    { l = $0; sub(/^[[:space:]]+/, "", l) }
    substr(l, 1, length(k) + 1) == k "=" { v = substr(l, length(k) + 2); n = 1 }
    END {
      if (!n) exit
      sub(/^[[:space:]]+/, "", v); c = substr(v, 1, 1)
      if (c == "\047" || c == "\"") { v = substr(v, 2); e = index(v, c); if (e) v = substr(v, 1, e - 1) }
      else { sub(/[[:space:]]#.*$/, "", v); sub(/[[:space:]]+$/, "", v) }
      print v
    }' "$1"
}

# ---------------------------------------------------------------------------------------------
section "Env files: own Postgres role and Redis user per service (P11-S6-F, D-77)"
# The rendered postgres environment (preflight-compose.sh), as compose passes it to the server.
su_user=${CF_PG_USER:-}
su_db=${CF_PG_DB:-}
[ -n "$su_user" ] || [ "${PRE_ENV:-0}" = 1 ] || fail "POSTGRES_USER not in the rendered postgres service: the superuser cannot be told apart"
db_hashes=""; redis_hashes=""
while read -r svc want_db want_redis; do
  f="$ENV_DIR/$svc.env"
  if [ ! -r "$f" ]; then warn "$f missing: $svc not checked (compose cannot start $svc without it)"; continue; fi
  read -r fmode fowner <<<"$(stat -c '%a %U' "$f")"
  case "$fmode $fowner" in '600 root'|'400 root') pass "$svc.env $fmode $fowner" ;; *) fail "$svc.env is $fmode $fowner (expected 0600 root: it holds passwords)" ;; esac
  read -r scheme user host port path pwlen cls n <<<"$(url_part "$f" DATABASE_URL fields)"
  if [ "$scheme" = MISSING ] || [ "$scheme" = BAD ] || [ "$scheme" = QUERY ] || [ "$scheme" = SLASH ]; then fail "$svc.env DATABASE_URL ${scheme,,} (no '?' ever; a '/' in the password must be percent-encoded as %2F; expected postgresql://$want_db:<password>@postgres:5432/${su_db:-ggpin})"
  else
    [ "$n" -gt 1 ] && warn "$svc.env sets DATABASE_URL $n times (the last one is used)"
    case "$scheme" in postgresql|postgres) ;; *) fail "$svc.env DATABASE_URL scheme '$(shown_tok "$scheme")'" ;; esac
    if [ -n "$su_user" ] && [ "$user" = "$su_user" ]; then fail "$svc.env DATABASE_URL uses the superuser '$su_user' (never; P11-S6 runtime roles)"
    elif [ "$user" = "$want_db" ]; then pass "$svc.env DATABASE_URL user $user"
    else fail "$svc.env DATABASE_URL user '$(shown_user "$user")', expected $want_db (each service its own role)"; fi
    case "$host:$port" in postgres:-|postgres:5432) ;; *) fail "$svc.env DATABASE_URL host '$(shown_tok "$host"):$(shown_tok "$port")', expected postgres:5432" ;; esac
    [ "$path" = "/${su_db:-ggpin}" ] || fail "$svc.env DATABASE_URL database '$(shown_tok "$path")', expected /${su_db:-ggpin} (pg_hba.conf allows no other)"
    if [ "$cls" = placeholder ]; then fail "$svc.env DATABASE_URL password is still a placeholder"
    elif [ "$pwlen" -lt 32 ]; then fail "$svc.env DATABASE_URL password has $pwlen characters (expected >= 32 random: scram has no attempt limit)"
    else pass "$svc.env DATABASE_URL password set ($pwlen characters, $cls)"; db_hashes="$db_hashes$(pw_sha "$f" DATABASE_URL) $svc
"; fi
  fi
  read -r scheme user host port path pwlen cls n <<<"$(url_part "$f" REDIS_URL fields)"
  if [ "$want_redis" = - ]; then
    if [ "$scheme" = MISSING ]; then pass "$svc.env has no REDIS_URL"; else fail "$svc.env has a REDIS_URL ($svc needs none: one copy of a password less)"; fi
  elif [ "$scheme" = MISSING ] || [ "$scheme" = BAD ] || [ "$scheme" = QUERY ] || [ "$scheme" = SLASH ]; then fail "$svc.env REDIS_URL ${scheme,,} (no '?' ever; a '/' in the password must be percent-encoded as %2F; expected redis://$want_redis:<password>@redis:6379)"
  else
    [ "$n" -gt 1 ] && warn "$svc.env sets REDIS_URL $n times (the last one is used)"
    [ "$scheme" = redis ] || fail "$svc.env REDIS_URL scheme '$(shown_tok "$scheme")', expected redis"
    if [ "$user" = "$want_redis" ]; then pass "$svc.env REDIS_URL user $user"; else fail "$svc.env REDIS_URL user '$(shown_user "$user")', expected $want_redis (ACL user of this service)"; fi
    case "$host:$port" in redis:-|redis:6379) ;; *) fail "$svc.env REDIS_URL host '$(shown_tok "$host"):$(shown_tok "$port")', expected redis:6379" ;; esac
    case "$path" in -|/|/0) ;; *) fail "$svc.env REDIS_URL selects DB '$(shown_tok "$path")' (redis.conf has databases 1; SELECT is denied)" ;; esac
    if [ "$cls" = hex ] && [ "$pwlen" -ge 64 ]; then pass "$svc.env REDIS_URL password $pwlen hex characters"
      redis_hashes="$redis_hashes$(pw_sha "$f" REDIS_URL) $want_redis
"
    else fail "$svc.env REDIS_URL password is not >= 64 hex characters ($pwlen, $cls): Redis does not slow down AUTH (COMPOSE.md)"; fi
  fi
done <<EOF
$ACCESS_MATRIX
EOF
dup=$(printf '%s' "$db_hashes" | awk '{n[$1]++; s[$1] = s[$1] " " $2} END {for (h in n) if (n[h] > 1) print s[h]}')
[ -z "$dup" ] && [ -n "$db_hashes" ] && pass "every service has its own Postgres password"
[ -z "$dup" ] || fail "the same Postgres password in:$dup"
dup=$(printf '%s' "$redis_hashes" | awk '{n[$1]++; s[$1] = s[$1] " " $2} END {for (h in n) if (n[h] > 1) print s[h]}')
[ -z "$dup" ] || fail "the same Redis password for users:$dup"

# ---------------------------------------------------------------------------------------------
section "Env files: no other process's secret names (P11-S5, docs/10; names only, never values)"
for svc in api worker bankfeed migrate; do
  f="$ENV_DIR/$svc.env"; [ -r "$f" ] || continue
  bad=""
  for name in $(env_names "$f"); do
    # libpq PG* / redis-cli REDISCLI_AUTH would pick a role or password beside the URL (SA S5E-5).
    case "$name" in PG*|REDISCLI_AUTH) bad="$bad $name" ;; esac
    # node/libc/TLS/shell steering names; and, once preflight-envfacts.py ran, only allowed names (r6).
    env_name_denied "$name" && bad="$bad $name"
    [ -z "${CFACTS:-}" ] || env_fact ALLOWENV "$svc" "$name" || bad="$bad $name"
    case "$svc" in
      api)
        case " $WORKER_ONLY_NAMES " in *" $name "*) bad="$bad $name" ;; esac
        printf '%s' "$name" | grep -q -E 'MNEMONIC|SEED_?PHRASE|^STEL_|^FRAGMENT_.*COOKIE' && bad="$bad $name"
        printf '%s' "$name" | grep -E "${FULFILLMENT_PREFIXES%)}|BANK_FEED_)" | grep -q -E 'KEY|SECRET|TOKEN|PASS|SSID|HASH|COOKIE|SESSION|AUTH|_ENC$' && bad="$bad $name" ;;
      worker)
        case " $API_ONLY_NAMES " in *" $name "*) bad="$bad $name" ;; esac
        case "$name" in BANK_FEED_*|TOPUP_*|WALLET_ENC_KEY|FRAGMENT_SESSION_ENC_KEY|*_FILE) bad="$bad $name" ;; esac ;;
      bankfeed)
        case " $API_ONLY_NAMES " in *" $name "*) bad="$bad $name" ;; esac
        printf '%s' "$name" | grep -q -E "$FULFILLMENT_PREFIXES" && bad="$bad $name"
        case "$name" in BANK_FEED_ENC_KEY|*_FILE) bad="$bad $name" ;; esac ;;
      migrate) [ "$name" = DATABASE_URL ] || bad="$bad $name" ;;
    esac
  done
  bad=$(for b in $bad; do shown_name "$b"; done | sort -u | tr '\n' ' ' | sed 's/ $//')
  if [ -z "$bad" ]; then pass "$svc.env: no foreign secret names"
  else fail "$svc.env must not set: $bad (not in deploy/env/$svc.env.example, NODE_*/LD_*/*_PROXY..., api: worker secrets; worker/bankfeed: api secrets, the other role's names, inline keys or *_FILE paths; migrate: DATABASE_URL only)"; fi
done
if [ -r "$ENV_DIR/bankfeed.env" ]; then
  dr=$(envfile_value "$ENV_DIR/bankfeed.env" FULFILLMENT_DRY_RUN)
  case "$dr" in ''|true) ;; *) fail "bankfeed.env FULFILLMENT_DRY_RUN='$(shown_tok "$dr")' (only true or unset: this role never sends value)" ;; esac
fi

# ---------------------------------------------------------------------------------------------
section "Env files: pinned values (SA L-4; compared here, only names and hosts are printed)"
# WEB_URL / ADMIN_URL / MINI_APP_URL / TELEGRAM_WEBHOOK_URL point at this deployment's own names (L-4, L-D).
url_host() { printf '%s\n' "$1" | sed -n -E 's#^https://([a-z0-9.-]+)(:443)?(/.*)?$#\1#p'; }   # no port or :443 (CR r9 #8)
for pair in WEB_URL:SITE_DOMAIN ADMIN_URL:ADMIN_DOMAIN MINI_APP_URL:SITE_DOMAIN TELEGRAM_WEBHOOK_URL:API_DOMAIN; do
  k=${pair%%:*}; v=$( [ -r "$ENV_DIR/api.env" ] && envfile_value "$ENV_DIR/api.env" "$k"); [ -n "$v" ] || continue
  want=$(env_value "${pair#*:}" 2>/dev/null); got=$(url_host "$v")
  if [ -n "$want" ] && [ "$got" = "$want" ]; then pass "api.env $k host = compose.env ${pair#*:} ($want)"
  else fail "api.env $k is not https://<compose.env ${pair#*:}> (host '$(shown_tok "$got")', expected '$(shown_tok "$want")')"; fi
done
for svc in api worker bankfeed; do
  v=$( [ -r "$ENV_DIR/$svc.env" ] && envfile_value "$ENV_DIR/$svc.env" LOG_LEVEL)
  case "$v" in ''|info|warn) ;; *) fail "$svc.env LOG_LEVEL='$(shown_tok "$v")' (production: info or warn; debug logs too much)" ;; esac
done
if [ -r "$ENV_DIR/worker.env" ]; then
  po=$(envfile_value "$ENV_DIR/worker.env" TON_MAX_PER_ORDER_NANO); dy=$(envfile_value "$ENV_DIR/worker.env" TON_MAX_DAILY_NANO)
  case "$po:$dy" in
    :) ;;   # both unset: the app's defaults (worker env schema) apply
    *[!0-9:]*|:*|*:) fail "worker.env TON_MAX_PER_ORDER_NANO / TON_MAX_DAILY_NANO not both plain digits" ;;
    *) if [ "${#po}" -le 18 ] && [ "${#dy}" -le 18 ] && [ "$po" -le "$dy" ]; then pass "worker.env TON_MAX_PER_ORDER_NANO <= TON_MAX_DAILY_NANO"
       else fail "worker.env TON_MAX_PER_ORDER_NANO is above TON_MAX_DAILY_NANO (or longer than 18 digits)"; fi ;;
  esac
fi
# Bank bot ids decide whose messages credit wallets: they must equal the owner's pin file, written
# once after the ids were checked in Telegram (README-3.md step 4). Values are compared, not printed.
PIN_BOTS="$ENV_DIR/pins/bank-bots"
if [ -r "$ENV_DIR/bankfeed.env" ]; then
  if [ ! -f "$PIN_BOTS" ]; then fail "$PIN_BOTS missing: the bank bot ids are not pinned (README-3.md step 4)"
  else
    read -r pmode powner <<<"$(stat -c '%a %U' "$PIN_BOTS")"
    case "$pmode $powner" in '600 root'|'400 root') ;; *) fail "$PIN_BOTS is $pmode $powner (expected 0600 root)" ;; esac
    for k in BANK_FEED_HUMO_BOT_ID BANK_FEED_UZCARD_BOT_ID; do
      pv=$(envfile_value "$PIN_BOTS" "$k")   # exactly one line, 5-15 digits, equal (SA r8 L-C)
      if [ "$(grep -c "^$k=" "$PIN_BOTS")" = 1 ] && printf '%s
' "$pv" | grep -qx -E '[0-9]{5,15}' && [ "$(envfile_value "$ENV_DIR/bankfeed.env" "$k")" = "$pv" ]; then pass "bankfeed.env $k = the owner's pin"
      else fail "bankfeed.env $k differs from $PIN_BOTS, or the pin is not one $k=<5-15 digits> line (another bot could credit wallets)"; fi
    done
  fi
fi
for d in "$INCOMING_DIR" /run/ggpin-pw /run/ggpin-bundle; do
  if [ -d "$d" ] && [ -n "$(ls -A "$d" 2>/dev/null)" ]; then
    fail "$d is not empty: a sealed blob, password file or offline bundle (deploy/vps/SECRETS.md, README-3.md) was not moved and shredded"
  fi
done

# ---------------------------------------------------------------------------------------------
section "Host secret tree $ENV_DIR: root 0700, no symlink, every file 0400/0600 (SA L-4)"
if [ -d "$ENV_DIR" ]; then
  read -r emode eowner <<<"$(stat -c '%a %U' "$ENV_DIR")"
  if [ "$emode $eowner" = "700 root" ]; then pass "$ENV_DIR 700 root"
  else fail "$ENV_DIR is $emode $eowner (expected 0700 root: sudo chown root:root $ENV_DIR && sudo chmod 0700 $ENV_DIR)"; fi
  loose=$(find "$ENV_DIR" -xdev \( -type l -o \( -type f ! -perm 0400 ! -perm 0600 \) -o \( -type d ! -perm 0700 \) \
    -o ! \( -type f -o -type d -o -type l \) \) -printf '%M %u %p\n' 2>&1) || loose="$loose (find failed)"
  if [ -z "$loose" ]; then pass "$ENV_DIR: no symlink, files 0400/0600, directories 0700"
  else
    printf '%s\n' "$loose" | head -n 10 | sed 's/^/      /'
    fail "$ENV_DIR has $(printf '%s\n' "$loose" | grep -c .) symlink/loose entr(y/ies) (compose.env too: sudo chmod 0600 $ENV_DIR/compose.env)"
  fi
fi
# The offline bundle is made in /run/ggpin-bundle (RAM, checked above) and handed out from
# /run/user/<uid> (SECRETS.md 5); /root, /home, /tmp and /var/tmp are where a copy gets left by hand.
# Left anywhere it rides along in every snapshot / provider backup (RAM copies until reboot): FAIL.
# Names: b-<date>.bin / b-<date>.sha256 (neutral, SA S5D-9) and the pre-round-4 ggpin-secrets-*.
for d in /root /run/user/* /home/* /tmp /var/tmp; do for b in "$d"/b-20[0-9][0-9]-[0-9][0-9]-[0-9][0-9].* "$d"/ggpin-secrets-*; do
  [ -e "$b" ] && fail "$b is still on the VPS: copy it to the two USB sticks, then shred -fu $b (SECRETS.md 5)"
done; done

# ---------------------------------------------------------------------------------------------
section "Redis ACL file $ACL_FILE: the template with only the hashes filled in (P11-S6-F lint)"
if [ ! -r "$ACL_FILE" ]; then
  warn "$ACL_FILE not readable: ACL not linted"
else
  # One normalised form for both files: every #<64 hex> or #<placeholder> becomes #H.
  norm() { sed -E 's/#(<[^>]*>|[0-9a-f]{64})/#H/g' "$1"; }
  if grep -q -E '^[[:space:]]*(#|$)' "$ACL_FILE"; then fail "$ACL_FILE has a blank or comment line (Redis 7.4 refuses to load it)"; fi
  if [ -r "$ACL_TEMPLATE" ]; then
    diffu=$(diff <(norm "$ACL_TEMPLATE") <(norm "$ACL_FILE") | sed -n -E 's/^[<>] user ([^ ]+).*/\1/p' | sort -u | tr '\n' ' ')
    if [ -z "$diffu" ]; then pass "every user line equals $ACL_TEMPLATE apart from the hashes"
    else fail "user line(s) differ from $ACL_TEMPLATE: $diffu(rights changed by hand?)"; fi
  else
    fail "$ACL_TEMPLATE missing: the installed ACL cannot be compared with the repo"
  fi
  # Token by token, no regex intervals: Ubuntu's mawk panics on {64} (seen in the S6-F test).
  lint=$(awk '
    {
      u = $2; nh = 0; clear = 0; pat = 0; wild = 0; cat = 0; resetch = 0; nodang = 0; noadm = 0; off = 0; on = 0; noall = 0
      if ($1 != "user") { print "FAIL a line that is not `user ...`"; next }
      for (i = 3; i <= NF; i++) {
        t = $i; c = substr(t, 1, 1); sub(/^\(/, "", t); sub(/\)$/, "", t)
        if (c == "#") { h = substr(t, 2); if (length(h) == 64 && h !~ /[^0-9a-f]/) nh++; else print "FAIL " u ": a malformed #hash" }
        if (c == ">" || t == "nopass") clear = 1
        if (t ~ /^(~|%|&)/) pat = 1
        if (t == "~*" || t == "%R~*" || t == "%W~*" || t == "%RW~*" || t == "&*" || t == "allkeys" || t == "allchannels") wild = 1
        if (t == "+@dangerous" || t == "+@admin" || t == "+@pubsub") wild = 1
        if (substr(t, 1, 2) == "+@") cat = 1
        if (t == "resetchannels") resetch = 1
        if (t == "-@dangerous") nodang = 1
        if (t == "-@admin") noadm = 1
        if (t == "off") off = 1
        if (t == "on") on = 1
        if (t == "-@all") noall = 1
      }
      if (u == "default") { if (!off || on || clear || nh > 0 || !noall) print "FAIL default is not `off ... -@all` without a password"; next }
      if (u == "healthcheck") { if (pat || cat || $NF != "+ping" || !noall) print "FAIL healthcheck may run PING and nothing else"; next }
      if (nh != 1) print "FAIL " u ": not exactly one #<sha256> password hash"
      if (clear) print "FAIL " u ": a clear-text password (>) or nopass"
      if (u == "ops") { if (pat || cat) print "FAIL ops may hold no key, channel or command category"; next }
      if (u == "api" || u == "worker" || u == "bankfeed") {
        if (wild) print "FAIL " u ": wildcard keys/channels or a dangerous category"
        if (!resetch || !nodang || !noadm) print "FAIL " u ": resetchannels, -@dangerous or -@admin missing"
        next
      }
      print "FAIL unknown user " u
    }' "$ACL_FILE") || lint="FAIL the ACL lint itself failed (awk exit status): unproven is not safe"
  lint=$(printf '%s\n' "$lint" | sed '/^$/d' | sort -u)
  # A here-document, not a pipe: fail() must run in this shell to count.
  while read -r _ msg; do [ -n "$msg" ] && fail "$ACL_FILE: $msg"; done <<EOF
$lint
EOF
  [ -n "$lint" ] || pass "ACL rights: default off, healthcheck PING only, ops ACL DRYRUN/LOG only, no wildcard for api/worker/bankfeed"
  for u in default healthcheck ops api worker bankfeed; do
    grep -q -E "^user $u " "$ACL_FILE" || fail "$ACL_FILE has no user $u"
  done
  hashes=$(sed -n -E 's/^user ([a-z]+) .*#([0-9a-f]{64}).*/\2 \1/p' "$ACL_FILE")
  dup=$(printf '%s\n' "$hashes" | awk 'NF {n[$1]++; s[$1] = s[$1] " " $2} END {for (h in n) if (n[h] > 1) print s[h]}')
  [ -z "$dup" ] || fail "$ACL_FILE: the same password hash for:$dup"
  # REDIS_URL password <-> ACL hash: proves the env file and the ACL were made from the same file.
  while read -r h u; do
    [ -n "$u" ] || continue
    want=$(printf '%s\n' "$hashes" | awk -v u="$u" '$2 == u {print $1; exit}')
    if [ "$h" = "$want" ]; then pass "REDIS_URL password of $u matches its ACL hash"
    else fail "REDIS_URL password of $u does not match the ACL hash of user $u (Redis would answer WRONGPASS)"; fi
  done <<EOF
$redis_hashes
EOF
fi
