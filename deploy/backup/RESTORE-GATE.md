# ggpin after a restore: the gate before `up` (P11-S9)

The second half of [DISASTER.md](DISASTER.md): after a PITR (block 2 done) or a logical dump
restore, in the SAME root shell inside `tmux` (`G`, `D`, `E`, `C`, `TS`, `RP`, `BACKUP_IMAGE` come
from the restore, fd 9 holds the release lock; after an SSH drop see the end of this file). xtrace
(`set -x`) is forbidden in this shell: it would print the Redis passwords. The marker
`/etc/<project>/restore-quarantine` exists since the restore's first line; worker, bankfeed and
proxy stay down until block 4. Any failed step: STOP, the marker stays. Order: block 1,
[RESTORE-RECONCILE.md](RESTORE-RECONCILE.md) block 1b (the old data), block 2 (order quarantine),
RESTORE-RECONCILE.md 3a, 3b and its steps (what the restore forgot), block 4. The local rehearsal
runs all of them with the ops CLI of `main` (PR #20).

## 1. Stop, list, empty the queues

Marker again, worker, bank feed and proxy stopped and checked (the stop time is kept for block 3),
the open orders listed (read-only), and Redis emptied of what describes the time before the
restore: `fulfill-order` jobs and the `wallet:*` cache (user `worker`, the only one with those keys
and `SCAN`), the bank feed's `bank-message` jobs (it reads the bank chats again from its restored
cursor, block 4) and `card-limit` jobs (the per-card limit checks of messages the restore forgot;
the bank feed queues them again for every message it stores), names listed by `worker` and removed
by `bankfeed`, which owns them and has no `SCAN` (deploy/env/redis-users.acl.example). Passwords go
from the service's env file into `REDISCLI_AUTH`, never onto a command line.

```bash
(
  set -eo pipefail; umask 077
  : "${G:?same root shell as the restore}" "${D:?}" "${E:?}" "${C:?}" "${TS:?}" "${RP:?}" "${BACKUP_IMAGE:?}"
  flock -n 9 || exit 1   # the release lock taken by the restore
  date -u +%Y-%m-%dT%H:%M:%SZ | install -m 0600 -o root -g root /dev/stdin "$(dirname "$E")/restore-quarantine"
  declare -p G D E C TS RP BACKUP_IMAGE >"/root/restore-env-$TS"
  $C stop worker bankfeed proxy
  w=$($C ps --status running --status restarting -q worker bankfeed proxy)
  if [ -n "$w" ]; then echo 'STOP: worker, bankfeed or proxy running'; exit 1; fi
  s0=$(date -u +%s)
  echo 'worker, bankfeed and proxy: stopped'
  $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -F ' ' -U ggpin -d ggpin \
    <"$D/backup/sql/restore-orders.sql" >"/root/restore-orders-$TS.txt"
  cat "/root/restore-orders-$TS.txt"
  $C up -d --wait redis
  rcli() { # <user> <sh -c text>, inside the redis container; the password only in its environment
    { set +x; } 2>/dev/null
    REDISCLI_AUTH=$(sed -n "s#^REDIS_URL=redis://$1:##p" "$(dirname "$E")/$1.env" | cut -d@ -f1) \
      $C exec -T -e REDISCLI_AUTH redis sh -c "set -o pipefail; $2"
  }
  W='redis-cli --no-auth-warning --user worker' B='redis-cli --no-auth-warning --user bankfeed'
  [ "$(rcli worker "$W PING")" = PONG ] && [ "$(rcli bankfeed "$B PING")" = PONG ]
  rcli worker "$W --scan --pattern 'bull:fulfill-order:*'" >"/root/fulfill-order-keys-$TS.txt"
  echo "fulfill-order keys before: $(wc -l <"/root/fulfill-order-keys-$TS.txt")"
  rcli worker "$W --scan --pattern 'bull:fulfill-order:*' | xargs -r -n 100 $W UNLINK >/dev/null"
  rcli worker "$W --scan --pattern 'wallet:*' | xargs -r -n 100 $W DEL >/dev/null"
  for q in bank-message card-limit; do
    rcli worker "$W --scan --pattern 'bull:$q:*'" | rcli bankfeed "xargs -r -n 100 $B UNLINK >/dev/null"
  done
  : >"/root/redis-left-$TS.txt"
  for q in fulfill-order bank-message card-limit; do rcli worker "$W --scan --pattern 'bull:$q:*'" >>"/root/redis-left-$TS.txt"; done
  n=$(wc -l <"/root/redis-left-$TS.txt")
  echo "queue keys after: $n"
  [ "$n" -eq 0 ]
  echo "worker-stopped $s0" >"/root/restore-gate-$TS.ok"
)
if [ $? = 0 ]; then echo "quarantine on: now block 2 (--before $RP)"; else echo 'STOP: see above (the marker stays)'; fi
```

## 2. Order quarantine (owner, OTP; after block 1 and block 1b)

The API runs for the owner's code (its tg-outbox sends it); the proxy stays down, so nobody orders.
Orders already NEEDS_REVIEW before the restore stay so (outside the scope) and are decided as usual.

```bash
O() { $C exec -e SSH_CONNECTION -e SUDO_USER api node dist/cli/ops-cli.js "$@"; }
if [ -f "/root/restore-gate-$TS.ok" ] && { [ -f "/root/old-rows-$TS.txt" ] || [ -f "/root/old-rows-$TS.none" ]; }; then
  $C up -d --no-deps --wait api &&
    O order:quarantine-after-restore --before "$RP" --reason "restore $TS" --operator "$SUDO_USER"
else echo 'STOP: block 1 or block 1b (RESTORE-RECONCILE.md) did not pass'; fi
```

- `inScope` must equal `quarantine_scope` of `/root/restore-orders-<TS>.txt`. `outsideScope` must
  be 0: if the CLI asks to re-type a number of orders created after `--before`, do NOT type it
  (any other answer refuses): STOP and find out how orders appeared after the restore point.
- `WORKER_RUNNING`: `$C stop worker`, wait 30 s, run again. `WORKER_STATE_UNKNOWN`: `$C up -d
--wait redis`, check it, run again. No override; never start the worker to "fix" either.
- Each order: `O order:show <id>`. It never prints the recipient (`recipient=hidden`); match the
  order with the outside histories by its `createdAt`, the transfer's TON `amount` and `transferTo`
  (the Fragment payment address), the attempt's `ref=` (the Fragment request) and the
  `transferExtMsgHash` / `transferTx`; the recipient itself only in the admin panel's order page.
  - A transfer SIGNED/BROADCAST or an attempt SENDING/SENT/UNKNOWN (in flight at the restore
    point): find its `extMsgHash` in the hot wallet's history (explorer). Executed: `O order:resolve
<id> --delivered --proof '{"kind":"TON_TX","extMsgHash":"…","walletAddress":"0:…","txHash":"…",
"lt":"…","reason":"…"}' --reason … --operator …`. Not executed and `validUntil` passed: the
    MANUAL refund below. `validUntil` still ahead: wait, then decide.
  - Nothing in flight, a Stars/Premium order (paid in TON): block 1b listed its old status and
    old transfers. Delivered after the restore point: `O order:deliver-after-restore <id> --ton-tx
<hash> --reason … --operator …`, ALWAYS with ITS OWN transaction (block 1b's line of that order;
    block 4 refuses a hash that paid another order in the old data); `--fragment-ref` only with old
    data and if no transaction is listed (3b then shows the order as `restored`: no adjustment). Not delivered: `O order:resolve <id> --failed --proof
'{"kind":"MANUAL","evidence":"…","reason":"…"}' --restore-checked --reason … --operator …`.
  - A supplier order (game top-up, attempt adapter not FRAGMENT): the supplier's order history,
    looked up by our order id (the supplier key). Delivered: `O order:resolve <id> --delivered
--proof '{"kind":"MANUAL","evidence":"<supplier> order <ref> delivered","reason":"…"}' --reason …
--operator …`; not delivered: the MANUAL refund above. Block 4 refuses while a supplier route is
    active: a supplier order lost with the restore is not reconciled by block 3 yet.
  - `order:resolve` fails with SQLSTATE `57014` (statement timeout: the api session's 20 s
    `statement_timeout`, docs/06 K8, SA I1): «57014 (statement timeout) → hech narsa yozilmagan,
    qayta ishga tushiring» — its transaction rolled back, nothing was written; run the same command
    again (`O order:show <id>` first if in doubt: the status is unchanged).

## 4. Open again (last, after RESTORE-RECONCILE.md)

No open order; no transfer in flight (SIGNED/BROADCAST of an open order or still before its
`validUntil`; BOUNCED, CONSUMED_UNMATCHED or ONCHAIN_FAILED of an open order); no active supplier
route. Then the owner's file, `/root/restore-reconciled-<TS>`:

- **Automatic** (RESTORE-RECONCILE.md "HOLAT: automatic"): 3a computed again from the explorer list
  (written at least 10 min after the stop), the old-data copy gone, and with old data 3b's result
  newer than that list; `restore-reconcile.sh check` against 3a, the old data and the database:
  each lost order's category matches its old step, every adjusted order has exactly its
  `restore_<TS>_<orderId>` entry with its old user and old net debit, no old DELIVERED order is
  anything else now, no block-2 evidence paid another order, every ledger entry since the stop is
  explained.
- **Manual** ("HOLAT: qo‘lda: ega + Claude", or a case the check cannot decide): the file is ONE
  line, `manual-reconcile restore-point <RP> signed-by OWNER <initials> <UTC time>`, written by the
  owner after reconciling by hand with Claude (the checklist at the top of RESTORE-RECONCILE.md);
  nothing in that file is checked automatically. **Current mode: manual** (owner, 2026-12-06).

Then the marker goes, the preflight runs (it refuses while the marker exists), the bank feed starts
ALONE and must have caught up (below); only then everything else starts. Any failure writes the
marker FIRST, then stops worker, bankfeed and proxy if they were started.

```bash
Q=$(dirname "$E")/restore-quarantine
(
  set -eo pipefail; umask 077
  : "${G:?}" "${D:?}" "${E:?}" "${C:?}" "${TS:?}" "${RP:?}"
  flock -n 9 || exit 1
  F=/root/restore-reconciled-$TS T=/root/restore-chain-tx-$TS.txt RR=$D/backup/restore-reconcile.sh done=0 up=0
  trap 'set +e; if [ "$done" != 1 ]; then date -u +%Y-%m-%dT%H:%M:%SZ | install -m 0600 -o root -g root /dev/stdin "$Q"
    [ "$up" = 0 ] || $C stop worker bankfeed proxy || echo "WARN: stop failed: run $C stop worker bankfeed proxy"; fi' EXIT
  sq() { $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -U ggpin -d ggpin -c "$1"; }
  OPEN="'PAID','QUEUED','PROCESSING','HELD','NEEDS_REVIEW'"
  n=$(sq "SELECT count(*) FROM \"Order\" WHERE status IN ($OPEN)")
  t=$(sq "SELECT count(*) FROM \"TonTransfer\" t LEFT JOIN \"FulfillmentAttempt\" a ON a.id = t.\"attemptId\"
    LEFT JOIN \"Order\" o ON o.id = a.\"orderId\" WHERE (t.status IN ('SIGNED','BROADCAST') AND (o.status IN ($OPEN) OR t.\"validUntil\" > now()))
    OR (t.status IN ('BOUNCED','CONSUMED_UNMATCHED','ONCHAIN_FAILED') AND o.status IN ($OPEN))")
  r=$(sq "SELECT count(*) FROM \"ProductRoute\" r JOIN \"Product\" p ON p.id = r.\"productId\" WHERE p.\"isActive\" AND r.\"isEnabled\" AND r.adapter <> 'FRAGMENT'")
  if [ "$n" != 0 ] || [ "$t" != 0 ] || [ "$r" != 0 ]; then echo "STOP: $n open orders, $t open TON transfers, $r active supplier routes"; exit 1; fi
  s0=$(sed -n 's/^worker-stopped \([0-9]*\)$/\1/p' "/root/restore-gate-$TS.ok")
  [ -n "$s0" ] || { echo 'STOP: block 1 did not pass'; exit 1; }
  [ -f "$F" ] || { echo "STOP: $F missing (RESTORE-RECONCILE.md, step 4)"; exit 1; }
  if grep -q '^manual-reconcile' "$F"; then
    [ "$(grep -c . "$F")" = 1 ] && [ "$(cut -d' ' -f1-4 "$F")" = "manual-reconcile restore-point $RP signed-by" ] &&
      grep -qxE 'manual-reconcile restore-point [^ ]+ signed-by OWNER [A-Z]{1,4} [0-9][0-9T:Z-]*' "$F" \
      || { echo "STOP: want ONE line: manual-reconcile restore-point $RP signed-by OWNER <initials> <time>"; exit 1; }
    echo "MANUAL reconciliation (owner + Claude, no automatic check): $(cat "$F")"
  else
    if ! { [ -f "$T" ] && [ "$(stat -c %Y "$T")" -ge $((s0 + 600)) ]; }; then echo "STOP: $T missing or older than the stop + 10 min"; exit 1; fi
    if docker volume inspect "${G}_old_lookup_$TS" >/dev/null 2>&1; then echo "STOP: the old-data copy ${G}_old_lookup_$TS is still there"; exit 1; fi
    M=none
    if docker volume ls -q | grep -qxE "${G}_pgdata_before_(pitr|restore)_${TS}"; then M=old
      [ "$(stat -c %Y "/root/old-lookup-$TS.txt" 2>/dev/null || echo 0)" -ge "$(stat -c %Y "$T")" ] \
        || { echo 'STOP: old data exists and old-lookup is missing or older than the explorer list: block 3b again'; exit 1; }
    fi
    $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -U ggpin -d ggpin <"$D/backup/sql/restore-known-tx.sql" >"/root/restore-known-$TS.txt"
    sh "$RR" lost "/root/restore-known-$TS.txt" "$T" "/root/restore-lost-$TS.txt" >"/root/restore-3a-$TS.txt"
    awk '$1 == "lost" && $3 == "order" { print $4 } $1 == "admin-action" { print $2 }' "$F" |
      sh "$RR" facts-sql "$TS" "$s0" >"/root/restore-db-$TS.sql"   # ids on psql's stdin, never one argument
    $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -F ' ' -U ggpin -d ggpin <"/root/restore-db-$TS.sql" >"/root/restore-db-$TS.txt"
    sh "$RR" check /root/ "$TS" "$RP" "$M"
  fi
  rm -f "$Q"
  bash "$D/vps/preflight.sh" --env-dir "$(dirname "$E")" --project "$G" || { echo 'STOP: preflight'; exit 1; }
  b0=$(date -u +%s) up=1 prev=0 pc=-1 ok=0
  $C up -d --no-deps --wait bankfeed   # alone: it reads the bank chats again from its cursor
  { set +x; } 2>/dev/null; A=$(sed -n 's#^REDIS_URL=redis://api:##p' "$(dirname "$E")/api.env" | cut -d@ -f1)
  # The heartbeat marks a finished poll, but one poll reads at most PAGE_CAP messages per chat: caught
  # up = no message without an outcome AND no new message between two heartbeats after b0.
  for _ in $(seq 1 60); do
    hb=$(REDISCLI_AUTH=$A $C exec -T -e REDISCLI_AUTH redis redis-cli --no-auth-warning --user api GET bankfeed:heartbeat)
    b=$(sq "SELECT count(*) FROM \"BankMessage\" m LEFT JOIN \"BankMessageOutcome\" x ON x.\"bankMessageId\" = m.id WHERE x.id IS NULL
      AND (m.\"createdAt\" >= to_timestamp($b0) AT TIME ZONE 'UTC' OR m.\"tgDate\" > '$RP'::timestamptz AT TIME ZONE 'UTC')")
    c=$(sq "SELECT count(*) FROM \"BankMessage\" WHERE \"createdAt\" >= to_timestamp($b0) AT TIME ZONE 'UTC'")
    if [ "$b" = 0 ] && [ "${hb:-0}" -gt $((b0 * 1000)) ]; then
      if [ "$prev" -gt 0 ] && [ "$hb" -gt "$prev" ] && [ "$c" = "$pc" ]; then ok=1; break; fi
      prev=$hb pc=$c
    else prev=0 pc=-1; fi
    sleep 10
  done
  [ "$ok" = 1 ] || { echo "STOP: the bank feed did not catch up in 10 min ($b messages without an outcome)"; exit 1; }
  $C up -d
  $C up -d --no-deps --wait worker api proxy
  done=1
  for x in restore-orders-$TS.txt fulfill-order-keys-$TS.txt redis-left-$TS.txt restore-known-$TS.txt old-rows-$TS.txt \
    old-rows-$TS.none old-lookup-$TS.txt restore-open-$TS.txt restore-db-$TS.sql restore-db-$TS.txt manifest-dump-$TS.tsv \
    manifest-restored-$TS.tsv dump-name-$TS restore-gate-$TS.ok restore-env-$TS; do rm -f "/root/$x"; done
)
if [ $? = 0 ]; then echo "open again; keep /root/restore-reconciled-$TS and /root/restore-chain-tx-$TS.txt"
elif [ -e "$Q" ]; then echo 'STOP: see above (the marker is back; worker, bankfeed and proxy stopped if they had started)'
else echo "STOP AND ALERT: the marker $Q is NOT back: write it by hand now, then $C stop worker bankfeed proxy"; fi
```

Kept: the reconciliation file, the explorer list, the lost list and the 3a line (hashes, ids,
counts, role). The order lists, old rows, old-lookup and database facts (customer data) are deleted
at the end. Then the owner replays the `after-bank` admin actions (RESTORE-RECONCILE.md, step 3)
and goes through the review queue (`review:list`) of the bank feed's re-read.

### Back out (block 4)

- STOP before `rm -f "$Q"`: nothing changed; fix the file or the database (block 2 / 3), run block
  4 again.
- STOP at the preflight: the marker is back, nothing started; fix the cause, run block 4 again.
- STOP after a start (bank feed not caught up, `up` or `--wait` failed): the trap wrote the marker,
  then stopped worker, bankfeed and proxy (the monitor shows the quarantine, never a breach with
  everything running). Read `$C logs bankfeed` / `$C ps`; messages of the re-read that wait for a
  decision are in `review:list`; fix the cause and run block 4 again (it checks everything anew;
  an order created in the seconds the proxy was up is a real one: STOP on it, decide it as in
  block 2).
- To abandon the restored data instead: DISASTER.md "Back out" and the `*_before_*` volumes; then
  `docker volume rm "${G}_old_lookup_$TS"` (if a block stopped before its cleanup) and `rm -f
/root/*-"$TS" /root/*-"$TS".*` (customer data of this restore).

### After an SSH drop

Everything runs in `tmux new -s restore` (DISASTER.md); `tmux attach -t restore` brings the same
shell back with its variables and fd 9. If that shell is gone: open a new root shell
(`sudo --preserve-env=SSH_CONNECTION -s`, then tmux), `. /root/restore-env-<TS>` (block 1 wrote
it), `exec 9>"/var/lib/$G/releases/lock" && flock -n 9` (refused: a deploy holds it; deploy.sh
refuses during the quarantine, so wait for it to end), and run the unfinished block again: blocks
1, 1b, 3a, 3b and 4 are safe to repeat; block 2 and the CLI steps are idempotent (same keys and ids).
