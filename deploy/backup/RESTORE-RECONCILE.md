# ggpin after a restore: what the restore forgot (P11-S9)

**HOLAT: qo‘lda: ega + Claude** (owner's scope cap, 2026-12-06; docs/13 D-81). This file is
guidance only: the owner and Claude reconcile by hand, and block 4 of
[RESTORE-GATE.md](RESTORE-GATE.md) opens with the owner's signed `manual-reconcile` line. The
`restore-reconcile.sh check` path stays in the tree, but it is not trusted yet: the round-8 reviews
found cases it passes wrongly. Until a later round fixes them and this line goes back to
**"automatic"**, check these BY HAND, for every order the old data (block 1b) and 3b name:

- an old order whose payout left (old transfer not BOUNCED/ONCHAIN_FAILED, e.g. BROADCAST with no
  hash, or CONFIRMED) must be DELIVERED now, never REFUNDED/FAILED: else the customer got both;
- an old order that was FAILED/CANCELLED/REFUNDED must not be DELIVERED now: else the money is lost;
- an outgoing transaction with no old hash (crash during broadcast) is matched by wallet seqno and
  amount, never left "unattributable";
- an old DELIVERED order is still DELIVERED; block-2 evidence (`--ton-tx`) belongs to that order;
- a replayed admin TOPUP or positive ADJUSTMENT waits for the bank re-read (never twice);
- no `ton:hint` written after the stop; supplier attempts after the restore point: none, or by hand;
- the `old_lookup` copy and `old-rows-<TS>.txt` really came from block 1b of THIS restore.

Same root shell as RESTORE-GATE.md (security audits D2-H1, R5-M2..M6, R6-M1, r7; code reviews r6,
r7). An order created after the restore point is gone completely, its PURCHASE ledger entry too: the
customer's balance is back up although the TON left. The unit is the **old order**: every outgoing
hot-wallet transaction after the restore point that the restored database does not know is traced
(3b) to the order that paid it in the data from before the restore. That order is either still in
the restored database (block 2 decides it: never an adjustment), or gone: then its net debit is
taken back ONCE, from its old user, whatever number of transactions it had (a bounce and its retry
are one order). Order: RESTORE-GATE.md block 1, **block 1b** (here), block 2, 3a, 3b, the steps,
block 4. Not restored for a lost delivered order (residual risk): its referral bonus and its
cashback coins.

## Block 1b: the old data (after block 1, BEFORE block 2)

The data from before the restore (`<project>_pgdata_before_pitr_<TS>` or `…_before_restore_<TS>`) is
read on a copy by a read-only postgres of the RUNNING postgres's image (`.Image`: the exact image),
without network, capabilities or a writable root, then removed (on every exit). It writes
`/root/old-rows-<TS>.txt` (`sql/restore-old-lookup.sql`: every old transfer, every order changed
after `RP`, supplier attempts after `RP`) and shows each quarantined order's old status and old
transfers: block 2 delivers an order only with ITS OWN transaction.

```bash
(
  set -eo pipefail; umask 077
  : "${G:?same root shell}" "${D:?}" "${C:?}" "${TS:?}" "${RP:?}" "${BACKUP_IMAGE:?}"
  [ -f "/root/restore-gate-$TS.ok" ] || { echo 'STOP: block 1 did not pass'; exit 1; }
  OR=/root/old-rows-$TS.txt LV=${G}_old_lookup_$TS
  gone() { docker rm -fv "$LV" >/dev/null 2>&1 || true; docker volume rm "$LV" >/dev/null 2>&1 || true; rm -f "$OR.tmp"; }
  trap gone EXIT; gone; rm -f "$OR" "/root/old-rows-$TS.none"
  OV=$(docker volume ls -q | grep -xE "${G}_pgdata_before_(pitr|restore)_${TS}" | head -n 1) || OV=''
  if [ -z "$OV" ]; then : >"/root/old-rows-$TS.none"; echo "NO OLD DATA: no ${G}_pgdata_before_*_$TS volume"; exit 3; fi
  pc=$($C ps -q postgres); PGI=$([ -z "$pc" ] || docker inspect -f '{{.Image}}' "$pc")
  [ -n "$PGI" ] || { echo 'STOP: the running postgres and its image not found'; exit 1; }
  RUN="docker run --rm --pull never --network none --security-opt no-new-privileges --cap-drop ALL --pids-limit 256"
  read -r need free <<<"$($RUN --user 0:0 --cap-add DAC_READ_SEARCH -v "$OV:/a:ro" --entrypoint sh "$BACKUP_IMAGE" \
    -c 'echo "$(du -sk /a | cut -f1) $(df -Pk /a | awk "NR == 2 { print \$4 }")"')"
  [ "$free" -gt $((need * 12 / 10 + 1048576)) ] || { echo "STOP: copy needs ${need} KiB (+20 % + 1 GiB), ${free} KiB free"; exit 1; }
  docker volume create "$LV" >/dev/null
  $RUN --user 0:0 --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER -v "$OV:/a:ro" -v "$LV:/b" \
    --entrypoint sh "$BACKUP_IMAGE" -c 'cp -a /a/. /b/'
  docker run -d --name "$LV" --pull never --network none --security-opt no-new-privileges --cap-drop ALL \
    --memory 1g --pids-limit 256 --read-only --tmpfs /tmp --tmpfs /var/run/postgresql:uid=70,gid=70 --user 70:70 \
    -v "$LV:/var/lib/postgresql/data" --entrypoint postgres "$PGI" \
    -c default_transaction_read_only=on -c listen_addresses= -c archive_mode=off >/dev/null
  ok=0; for _ in $(seq 1 60); do if docker exec "$LV" pg_isready -q; then ok=1; break; fi; sleep 1; done
  [ "$ok" = 1 ] || { docker logs --tail 20 "$LV"; echo 'STOP: the old data did not start within 60 s (log above)'; exit 1; }
  docker exec -i "$LV" psql -X -q -v ON_ERROR_STOP=1 -At -F ' ' -v rp="$RP" -U ggpin -d ggpin \
    <"$D/backup/sql/restore-old-lookup.sql" >"$OR.tmp"
  mv "$OR.tmp" "$OR"
  $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -U ggpin -d ggpin -c "SELECT id FROM \"Order\"
    WHERE status IN ('PAID','QUEUED','PROCESSING','HELD','NEEDS_REVIEW') ORDER BY id" >"/root/restore-open-$TS.txt"
  sh "$D/backup/restore-reconcile.sh" view "$OR" "/root/restore-open-$TS.txt"
)
case $? in 0) echo 'old data read (copy removed): now block 2' ;; 3) echo 'no old data: block 2 with --ton-tx only' ;; *) echo 'STOP: see above (the copy is removed)' ;; esac
```

Without old data, block 2 delivers with `--ton-tx` only (the transaction found in the wallet's
history for that order's time, TON amount and Fragment address), never `--fragment-ref`.

## Block 3a: the unknown transactions (after block 2)

Start no earlier than 10 min after block 1 stopped the worker (signed messages stay valid for
`TON_SEND_VALID_SEC`, at most 300 s, plus 5 min margin). Write every outgoing transaction of the hot
wallet after `RP` (explorer, e.g. tonviewer.com) into `/root/restore-chain-tx-<TS>.txt`, one line
each: `<txHash> <extMsgHash or ->`, 64 hex each: the transaction's own hash, and the hash of the
external message that started it, as the worker stores them. First compare one transfer the restored
database knows (`O order:show`: `transferTx`, `transferExtMsgHash`) with the explorer to see which of
its fields carries which value. Block 3a refuses anything else, an empty list of known hashes, a
transaction listed twice, and a list written earlier than 10 min after the stop.

```bash
(
  set -eo pipefail; umask 077
  : "${G:?same root shell}" "${D:?}" "${C:?}" "${TS:?}"
  T=/root/restore-chain-tx-$TS.txt K=/root/restore-known-$TS.txt
  s0=$(sed -n 's/^worker-stopped \([0-9]*\)$/\1/p' "/root/restore-gate-$TS.ok")
  [ -n "$s0" ] || { echo 'STOP: block 1 did not pass'; exit 1; }
  [ "$(date -u +%s)" -ge $((s0 + 600)) ] || { echo "STOP: not before $(date -u -d "@$((s0 + 600))" +%H:%M:%SZ)"; exit 1; }
  if ! { [ -f "$T" ] && [ "$(stat -c %Y "$T")" -ge $((s0 + 600)) ]; }; then echo "STOP: $T missing or written too early"; exit 1; fi
  $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -U ggpin -d ggpin <"$D/backup/sql/restore-known-tx.sql" >"$K"
  sh "$D/backup/restore-reconcile.sh" lost "$K" "$T" "/root/restore-lost-$TS.txt" | tee "/root/restore-3a-$TS.txt"
  cat "/root/restore-lost-$TS.txt"
)
if [ $? = 0 ]; then echo 'unknown transactions above: now block 3b'; else echo 'STOP: see above'; fi
```

## Block 3b: their old orders

Per unknown transaction: the old order, its status, the transfer's status, the user, the order's
net debit in so'm (PURCHASE minus REFUND minus admin partial refunds), whether the order is still in
the restored database, and the step to take. Run it again after every change of the explorer list
(block 4 refuses an older result).

```bash
(
  set -eo pipefail; umask 077
  : "${G:?}" "${D:?}" "${C:?}" "${TS:?}"
  L=/root/restore-lost-$TS.txt OR=/root/old-rows-$TS.txt OL=/root/old-lookup-$TS.txt RR=$D/backup/restore-reconcile.sh
  [ -f "$L" ] || { echo 'STOP: block 3a first'; exit 1; }
  if [ -f "/root/old-rows-$TS.none" ]; then echo 'NO OLD DATA: step 1 without old data'; exit 3; fi
  [ -f "$OR" ] || { echo 'STOP: block 1b first'; exit 1; }
  s0=$(sed -n 's/^worker-stopped \([0-9]*\)$/\1/p' "/root/restore-gate-$TS.ok")
  sh "$RR" ids "$L" "$OR" | sh "$RR" facts-sql "$TS" "$s0" >"$OL.sql"   # ids on psql's stdin
  $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -At -F ' ' -U ggpin -d ggpin <"$OL.sql" >"$OL.facts"
  sh "$RR" annotate "$L" "$OR" "$OL.facts" >"$OL"; rm -f "$OL.sql" "$OL.facts"
  echo 'txHash extMsgHash order old-status transfer-status user debit(som) restored|absent step:'; cat "$OL"
)
case $? in 0) echo 'now the steps below' ;; 3) echo 'no old data: step 1, "without old data"' ;; *) echo 'STOP: see above' ;; esac
```

1. **Each line of `/root/old-lookup-<TS>.txt`, by its step** (`O` as in block 2):
   - `block2`: the order is in the restored database: NOT lost, no adjustment. Still NEEDS_REVIEW:
     back to block 2 (`--ton-tx <txHash>`, its own transaction), then 3a and 3b again. Already
     closed: file line `lost <txHash> order <id> restored`.
   - `adjust`: gone and DELIVERED in the old data: take its net debit back ONCE per ORDER, from
     its old user: `O wallet:adjust --user <user> --amount=-<debit> --key restore_<TS>_<orderId>
--reason "restore <TS>: lost purchase, order <orderId>" --operator …` (OWNER; OTP above the
     threshold; no recipient in the reason; a re-run writes nothing). Block 4 wants exactly that
     user and amount. File line `lost <txHash> order <id> adjusted` for EACH of its lines.
   - `netted`: gone and FAILED, CANCELLED or REFUNDED (or a net debit of 0): the restore already
     gave the money back. No adjustment; `lost <txHash> order <id> netted`.
   - `check`: gone while in flight: Fragment's history decides: delivered → as `adjust`, not
     delivered → as `netted`.
   - `unattributable`: no order in the old data: no adjustment, `lost <txHash> unattributable`;
     the owner follows it up by hand (bot receipt, Fragment history) with the usual `wallet:adjust`.
   - **Without old data** (block 1b said NO OLD DATA): every unknown transaction is matched BY HAND
     to an order (bot receipts, Fragment history, the owner chat's alerts). Still in the restored
     database: block 2 (`restored`). Gone and delivered: `wallet:adjust` as above, its key
     `restore_<TS>_<orderId>`, file line `lost <txHash> order <id> adjusted-manual` (block 4 checks
     the key only). Nothing found: `unattributable`.
2. **Bank top-ups:** do NOT credit them by hand. From block 4 on the bank feed reads the bank chats
   again from its restored cursor: a message matching a top-up request that still exists in the
   restored database is credited by the bank feed as usual; one for a request created after `RP`
   (gone) goes to the review queue (`review:list`, `review:credit` with the user from the bot chat;
   then `user:unfreeze` if the credit froze the user). Block 4 waits until the bank feed has caught up.
3. **Admin money actions after `RP`** (each in the owner chat's adminAction alerts), one file line
   `admin-action <id> <category>` each: look the id up first (`$C exec -T postgres psql -X -At -U
ggpin -d ggpin -c "SELECT id FROM \"AuditLog\" WHERE id = '<id>'"`). Found, or its order gone
   (step 1): `not-applicable`. A credit (`review:credit`, a positive `wallet:adjust`) or a
   `payment:reverse`: `after-bank` (replayed after block 4, once the bank feed's re-read shows
   whether it paid the same money; block 4 refuses it if already in the database). Everything else
   (refunds, negative adjustments): run it again with the same `--key` / id: `replayed` (block 4
   wants it in the database). Every ledger entry written after block 1 must be a restore key, a
   replayed action, a block-2 refund or a referral bonus of a block-2 delivery: block 4 refuses others.
4. The owner writes `/root/restore-reconciled-<TS>` (hashes, ids, counts, role and initials):

```text
restore-point 2026-12-04T12:23:03+00:00
ton-out-after-rp 6 matched 2 lost 4
lost 3f9c0d2e8a7b6c5d4e3f2a1b0c9d8e7f3f9c0d2e8a7b6c5d4e3f2a1b0c9d8e7f order cm4lostorder000000000001 adjusted
lost 7a1b0c9d8e7f3f9c0d2e8a7b6c5d4e3f7a1b0c9d8e7f3f9c0d2e8a7b6c5d4e3f order cm4lostorder000000000001 adjusted
lost 0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f order cm4lostorder000000000002 netted
lost 5e5e0a0b0c0d0e0f5e5e0a0b0c0d0e0f5e5e0a0b0c0d0e0f5e5e0a0b0c0d0e0f order cm4fragmentref00000000003 restored
lost-purchases 2 adjusted 1 netted 1 manual 0 unattributable 0
fragment-after-rp 4
bank-messages-after-rp 2
admin-actions-after-rp 2 replayed 1 not-applicable 0 after-bank 1
admin-action cm4adminrefund0000000001 replayed
admin-action cm4reviewcredit000000002 after-bank
signed-by OWNER MK 2026-12-04T13:10:00Z
```

`lost-purchases` counts ORDERS (adjusted, netted, adjusted-manual) plus unattributable transactions;
`restored` lines are not purchases. `ton-out-after-rp` must equal what 3a prints when block 4 runs
it again (a transaction made known by block 2 meanwhile changes it: 3a, 3b and the file again).
Block 4 also refuses: an old order DELIVERED that is not DELIVERED now; a `--ton-tx` / TON proof of
block 2 that paid ANOTHER order in the old data; an old transfer after `RP` whose transaction is
neither known nor on the explorer list; supplier attempts after `RP` in the old data (by hand:
`manual-reconcile`).
