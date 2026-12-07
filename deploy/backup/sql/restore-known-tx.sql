-- Every TON hash the restored database knows as OUR payout (P11-S9, RESTORE-RECONCILE.md block 3a;
-- code review B1, security audit R6-M1): an outgoing hot-wallet transaction whose txHash or
-- extMsgHash is not in this list is unknown to the database, and block 3b looks for its order in
-- the old data. No time filter: a transaction after the restore point can belong to a transfer
-- signed before it, to an order closed in block 2 by `order:resolve` (every proof that names our
-- own transaction: TON_TX, TON_BOUNCED, TON_NOT_DEBITED), by `order:deliver-after-restore --ton-tx`
-- (RESTORE_EVIDENCE attempt `ton:<hash>`), or to an owner `ton:hint` (AuditLog TON_TX_HINT on a
-- TonTransfer by the CLI, as the worker reads them).
-- Deliberately NOT taken: `returnTxHash` (TON_BOUNCED) is the incoming bounce, not a payout; and
-- `consumingTxHash` (TON_UNMATCHED_RESOLVED) is a transaction that used OUR seqno without being our
-- message: exactly the kind of payout this list must leave unknown (it may be a lost purchase).
-- Read-only; one lowercase hex hash per line (anything else is dropped, so it stays unknown).
-- psql -X -q -v ON_ERROR_STOP=1 -At as the superuser.
BEGIN TRANSACTION READ ONLY;

SELECT DISTINCT h FROM (
  SELECT lower(t."txHash") AS h FROM "TonTransfer" t WHERE t."txHash" IS NOT NULL
  UNION ALL
  SELECT lower(t."extMsgHash") FROM "TonTransfer" t
  UNION ALL
  SELECT lower(substr(a."externalRef", 5)) FROM "FulfillmentAttempt" a
  WHERE a."adapter" = 'RESTORE_EVIDENCE' AND a."externalRef" LIKE 'ton:%'
  UNION ALL
  SELECT lower(l."after" -> 'proof' ->> 'txHash') FROM "AuditLog" l
  WHERE l."action" = 'ORDER_REVIEW_RESOLVE'
  UNION ALL
  SELECT lower(l."after" -> 'proof' ->> 'extMsgHash') FROM "AuditLog" l
  WHERE l."action" = 'ORDER_REVIEW_RESOLVE'
  UNION ALL
  SELECT lower(l."after" ->> 'txHash') FROM "AuditLog" l
  WHERE l."action" = 'TON_TX_HINT' AND l."targetType" = 'TonTransfer' AND l."actorType" = 'CLI'
) k
WHERE h ~ '^[0-9a-f]{64}$'
ORDER BY h;

COMMIT;
