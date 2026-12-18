# shellcheck shell=bash
# Sourced by preflight.sh last (not run on its own). READ-ONLY. P11-S6-F checks against the RUNNING
# stack: the secret names each container really sees; and, with --expect-running, verify-roles (the
# superuser over the container's local socket, catalog queries only, in a read-only transaction), the
# ACL DRYRUN matrix through the `ops` user (nothing runs, nothing is logged), the ACL LOG (must be
# empty since Redis started) and the Postgres log since it started (no permission denied / RLS /
# authentication failure). Uses GGPIN_CONTAINERS (preflight-select.sh), DEPLOY_DIR, su_user, su_db,
# WORKER_ONLY_NAMES, API_ONLY_NAMES, FULFILLMENT_PREFIXES (preflight-access.sh).

OPS_PASSWORD_FILE="$ENV_DIR/redis_ops_password"
svc_container() { printf '%s' "$GGPIN_CONTAINERS" | awk -v s="$1" '$2 == s {print $1; exit}'; }
# stdin NAME=value lines -> "NAME <sha256 of the whole line>": no value leaves this function.
line_hashes() { local l; while IFS= read -r l; do printf '%s %s\n' "${l%%=*}" "$(printf '%s' "$l" | sha256sum | cut -c1-64)"; done; }

# ---------------------------------------------------------------------------------------------
section "Running containers (every one on the host): environment NAMES only (P11-S5, SA S5D-5)"
# ggpin containers by their service rule; any other container gets the strictest one ("foreign"):
# a stray container with a wallet or bot secret is as bad as a ggpin one.
if have docker; then
  # A failed docker ps lists nothing: unproven, not clean (CR #6).
  live_names=$(docker ps --format '{{.Names}}' 2>/dev/null) || { fail "docker ps failed: running containers' environment names unproven"; live_names=""; }
  while read -r cname; do
    [ -n "$cname" ] || continue
    svc=$(printf '%s' "$GGPIN_CONTAINERS" | awk -v c="$cname" '$1 == c {print $2; exit}')
    case "$svc" in ''|-) svc=foreign ;; esac
    # Every container has PATH at least: no names means inspect failed, which proves nothing.
    names=$(docker inspect -f '{{range .Config.Env}}{{index (split . "=") 0}}{{println}}{{end}}' "$cname" 2>/dev/null | sort -u)
    if [ -z "$names" ]; then fail "$cname ($svc): environment names not readable (docker inspect failed): unproven"; continue; fi
    # A NAME=value line the image itself sets (PATH, NODE_VERSION, PGDATA, ...) with the SAME value is
    # not compose's (SA L-1: compared by sha256 of the whole line; values stay in this pipe). Every
    # other name must pass the deny rule and, for a ggpin service, the allowlist of envfacts (r6).
    full='{{range .Config.Env}}{{println .}}{{end}}'
    cid=$(docker inspect -f '{{.Image}}' "$cname" 2>/dev/null)
    chash=$(docker inspect -f "$full" "$cname" 2>/dev/null | sed '/^$/d' | line_hashes)
    ihash=$(docker image inspect -f "$full" "$cid" 2>/dev/null | sed '/^$/d' | line_hashes)
    if [ -z "$ihash" ]; then fail "$cname ($svc): its image's environment not readable: unproven"; continue; fi
    # The exemption holds only for the image compose renders for this service (SA L-1).
    same=1
    if [ "$svc" != foreign ] && [ -n "${CFACTS:-}" ]; then
      rid=$(docker image inspect -f '{{.Id}}' "$(printf '%s\n' "$CFACTS" | awk -F'\t' -v s="$svc" '$1 == "IMAGE" && $2 == s {print $3; exit}')" 2>/dev/null)
      if [ -z "$rid" ] || [ "$rid" != "$cid" ]; then
        same=0; fail "$cname ($svc) does not run the image compose renders for $svc: its image environment is not trusted"
      fi
    fi
    bad=""
    for name in $names; do
      if env_name_bad "$svc" "$name"; then bad="$bad $(shown_name "$name")"
      elif [ "$same" = 1 ] && printf '%s\n' "$ihash" | grep -qx -F -- "$(printf '%s\n' "$chash" | awk -v n="$name" '$1 == n' | head -n 1)"; then :
      elif env_name_denied "$name" && ! env_fact REPOENV "$svc" "$name"; then bad="$bad $(shown_name "$name")"
      elif [ -n "${CFACTS:-}" ] && [ "$svc" != foreign ] && ! env_fact ALLOWENV "$svc" "$name"; then bad="$bad $(shown_name "$name")"; fi
    done
    if [ -z "$bad" ]; then pass "$cname ($svc): no foreign secret name in its environment"
    else fail "$cname ($svc) environment has:$bad"; fi
  done <<EOF
$live_names
EOF
  # A one-off key container (SECRETS.md 3) that is still there holds the worker's keys and a TTY.
  kt=$(docker ps -a --filter name=ggpin-keytool --format '{{.Names}} {{.Status}}' 2>&1) || kt="docker ps failed: $kt"
  if [ -z "$kt" ]; then pass "no ggpin-keytool container left over"
  else fail "left over key container: $kt (sudo docker rm -f ggpin-keytool; SECRETS.md 3)"; fi
fi

if [ "$EXPECT_RUNNING" -ne 1 ]; then
  warn "verify-roles, ACL DRYRUN, ACL LOG and the Postgres log scan run only with --expect-running"
  return 0
fi

# ---------------------------------------------------------------------------------------------
section "verify-roles (superuser, local socket, read-only transaction; F-6, S6-F V-1)"
pg=$(svc_container postgres)
vr_dir="$DEPLOY_DIR/postgres/verify-roles"
vr_files=("$vr_dir"/*.sql)
if [ -z "$pg" ]; then fail "no running postgres container: verify-roles not run"
elif [ ! -r "$vr_dir/99-verdict.sql" ] || [ ! -r "${vr_files[0]}" ]; then fail "$vr_dir/*.sql missing (deploy/ not copied to $DEPLOY_DIR?)"
else
  # Every file in name order (LC_ALL=C) in ONE psql session with ON_ERROR_STOP=1: the verdict file
  # fails a run in which a part did not run. default_transaction_read_only: nothing can be written.
  vr_out=$(cat "${vr_files[@]}" | docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on' "$pg" \
    psql -X -q -v ON_ERROR_STOP=1 -U "${su_user:-ggpin}" -d "${su_db:-ggpin}" 2>&1)
  vr_rc=$?
  printf '%s\n' "$vr_out" | grep -E 'verify-roles|ERROR|FATAL' | sed -E 's/^psql:[^ ]* (NOTICE|ERROR): +//; s/^/      /' | head -n 40
  if [ "$vr_rc" -eq 0 ] && printf '%s\n' "$vr_out" | grep -q 'verify-roles: OK'; then
    pass "verify-roles: $(printf '%s\n' "$vr_out" | sed -n -E 's/.*verify-roles: (OK \([0-9]+ checks\)).*/\1/p' | tail -n 1) (${#vr_files[@]} files, one session)"
  else fail "verify-roles failed (psql exit $vr_rc): the live roles, grants, RLS or pg_hba.conf differ from the repo"; fi
fi

# ---------------------------------------------------------------------------------------------
section "Postgres log since the container started: no permission denied, RLS or login failure (L-7)"
if [ -n "$pg" ]; then
  started=$(docker inspect -f '{{.State.StartedAt}}' "$pg" 2>/dev/null)
  # The compose healthcheck (pg_isready as the superuser over 127.0.0.1) is rejected on purpose
  # by pg_hba.conf every 10 s (I-2): that one line is expected, any other reject is not.
  # docker logs mixes the container's stderr in, so its own failure is caught by the exit status.
  if [ -z "$started" ] || ! logs=$(docker logs --since "$started" "$pg" 2>&1); then
    fail "postgres log not read (docker inspect/logs failed): denials unproven"; hits=unread
  else
    hits=$(printf '%s\n' "$logs" \
      | grep -E 'permission denied|row-level security|must be owner|password authentication failed|no pg_hba.conf entry|pg_hba.conf rejects|role "[^"]*" does not exist' \
      | grep -v -E 'pg_hba.conf rejects connection for host "127\.0\.0\.1", user "ggpin", database "ggpin"')
    logs=""
  fi
  if [ "$hits" = unread ]; then :
  elif [ -z "$hits" ]; then pass "postgres log since $started: clean"
  else
    printf '%s\n' "$hits" | cut -c1-200 | head -n 10 | sed 's/^/      /'
    fail "postgres log since $started: $(printf '%s\n' "$hits" | grep -c .) denied/failed line(s) (a role lacks a grant, or someone tries passwords)"
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Redis: ACL DRYRUN matrix through ops (R1-R11 form; nothing runs) and ACL LOG (must be empty)"
rc_name=$(svc_container redis)
if [ -z "$rc_name" ]; then fail "no running redis container: ACL not checked"
elif [ ! -r "$OPS_PASSWORD_FILE" ]; then fail "$OPS_PASSWORD_FILE missing: ops cannot log in (deploy/vps/README-3.md step 3)"
else
  read -r omode oowner <<<"$(stat -c '%a %U' "$OPS_PASSWORD_FILE")"
  [ "$omode $oowner" = "400 root" ] || fail "$OPS_PASSWORD_FILE is $omode $oowner (expected 0400 root)"
  # A = must be allowed (OK), D = must be denied. Keys follow packages/shared/src/redis-key-owners.ts.
  matrix='D bankfeed HSET bull:fulfill-order:meta opts.maxLenEvents 1
D bankfeed LPUSH bull:fulfill-order:wait x
D bankfeed EVAL "return 1" 1 bull:fulfill-order:x
D worker SET bankfeed:heartbeat 1
D worker SET bankfeed:process-heartbeat 1
D worker GET bankfeed:heartbeat
D api SET bankfeed:heartbeat 1
D api DEL bankfeed:process-heartbeat
A api GET bankfeed:heartbeat
A api EXISTS bankfeed:process-heartbeat
D worker SET worker:watchdog:last-seen 1
D bankfeed SET worker:watchdog:last-seen 1
D worker LPUSH bull:bank-message:wait x
D bankfeed LPUSH bull:price-sync:wait x
D worker SET wallet:u1 999
D worker GET wallet:u1
D bankfeed SET wallet:u1 999
D bankfeed GET wallet:u1
A worker DEL wallet:u1
A bankfeed DEL wallet:u1
D api SCAN 0
D bankfeed SCAN 0
A worker SCAN 0 MATCH lock:order:*
D api SET lock:order:o1 1
D api SET lock:ton-wallet 1
D api SET lock:bank-feed 1
D default GET x
D healthcheck GET x
A healthcheck PING
D ops GET x
A api HSET bull:notify:meta opts.maxLenEvents 1
A api HSET bull:notify-fulfillment:meta opts.maxLenEvents 1
A api HSET bull:notify-bankfeed:meta opts.maxLenEvents 1
A api LPUSH bull:fulfill-order:wait x
A api LPUSH bull:tg-outbox:wait x
A api INCR adm:login-fail:x
A api GETDEL adm:login-fail:x
A api SET adm:login-cleanup 1 EX 600 NX
A api SET adm:session-ip:s:x 1 EX 60 NX
A api INCR adm:alert:login-flood:1
D api GET adm:unlisted
D worker DEL adm:login-fail:x
D bankfeed DEL adm:login-fail:x
A api GETRANGE adapter:health:BUYPIN 0 63
D api SET adapter:health:BUYPIN x
D api DEL adapter:health:BUYPIN
D bankfeed GET adapter:health:BUYPIN
A worker SET adapter:health:BUYPIN x
A worker HSET bull:notify-fulfillment:meta opts.maxLenEvents 1
D worker HSET bull:notify-bankfeed:meta opts.maxLenEvents 1
D worker HSET bull:notify:meta opts.maxLenEvents 1
A worker LMOVE bull:fulfill-order:wait bull:fulfill-order:active RIGHT LEFT
A worker SET worker:heartbeat 1
A worker SET lock:ton-wallet 1
A bankfeed HSET bull:notify-bankfeed:meta opts.maxLenEvents 1
D bankfeed HSET bull:notify-fulfillment:meta opts.maxLenEvents 1
D bankfeed HSET bull:notify:meta opts.maxLenEvents 1
A bankfeed SET bankfeed:process-heartbeat 1
A bankfeed SET lock:bank-feed 1'
  for u in api worker bankfeed; do
    for c in 'KEYS *' 'FLUSHALL' 'CONFIG GET *' 'FUNCTION LOAD x' 'SCRIPT FLUSH' 'RANDOMKEY' 'SELECT 1' 'ACL LOG'; do
      matrix="$matrix
D $u $c"
    done
  done
  cmds=$(printf '%s\n' "$matrix" | sed 's/^[AD] /ACL DRYRUN /')
  # The password reaches redis-cli only through this pipe (no argument, no environment variable).
  out=$({ printf 'AUTH ops '; tr -d '\r\n' < "$OPS_PASSWORD_FILE"; printf '\n%s\n' "$cmds"; } \
    | docker exec -i "$rc_name" redis-cli 2>&1)
  if [ "$(printf '%s\n' "$out" | head -n 1)" != OK ]; then
    fail "ops could not log in to Redis (wrong $OPS_PASSWORD_FILE or ACL hash): matrix not run"
  else
    nbad=0; ntot=0
    while IFS='|' read -r want reply; do
      ntot=$((ntot + 1)); u=$(printf '%s' "$want" | cut -d' ' -f2); exp=${want%% *}; what=${want#? }
      case "$exp:$reply" in
        A:OK) ;;
        D:"User $u has no permissions"*) ;;
        *) nbad=$((nbad + 1)); fail "ACL DRYRUN $what -> '${reply:0:120}' (expected $([ "$exp" = A ] && echo allowed || echo denied))" ;;
      esac
    done <<EOF
$(paste -d'|' <(printf '%s\n' "$matrix") <(printf '%s\n' "$out" | sed 1d))
EOF
    [ "$nbad" -eq 0 ] && pass "ACL DRYRUN matrix: $ntot/$ntot as expected (R1-R11 form, api reaches all three notify queues)"
  fi
  # ACL LOG since Redis started: a denial a role really hit, or a failed login (WRONGPASS).
  log=$({ printf 'AUTH ops '; tr -d '\r\n' < "$OPS_PASSWORD_FILE"; printf '\nACL LOG 128\n'; } \
    | docker exec -i "$rc_name" redis-cli 2>&1)
  entries=$(printf '%s\n' "$log" | sed 1d | awk 'NR % 2 == 1 { k = $0; next } { v[k] = $0 }
    k == "timestamp-last-updated" { printf "user=%s reason=%s context=%s object=%s count=%s age=%ss\n", v["username"], v["reason"], v["context"], v["object"], v["count"], v["age-seconds"] }')
  # Unread is not empty: without a successful ops login the log proves nothing.
  # redis-cli prints nothing after OK for an empty log; any other output must parse into entries.
  rest=$(printf '%s\n' "$log" | sed 1d | sed '/^$/d')
  if [ "$(printf '%s\n' "$log" | head -n 1)" != OK ]; then fail "ACL LOG not read (ops login failed): denials unproven"
  elif [ -n "$rest" ] && [ -z "$entries" ]; then fail "ACL LOG answer not understood ($(printf '%s' "$rest" | head -n 1 | cut -c1-80)): denials unproven"
  elif [ -z "$entries" ]; then pass "ACL LOG empty since Redis started"
  else
    printf '%s\n' "$entries" | head -n 10 | sed 's/^/      /'
    fail "ACL LOG has $(printf '%s\n' "$entries" | grep -c .) entr(y/ies): a role hit NOPERM or a login failed (COMPOSE.md \"Redis users\"; never ACL LOG RESET to hide it)"
  fi
fi
