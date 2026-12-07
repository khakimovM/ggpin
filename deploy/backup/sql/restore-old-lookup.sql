-- The old data's view (P11-S9, RESTORE-RECONCILE.md block 1b; code review r6 3 and r7, security
-- audits R6-M1 and r7 M-3, L-3, L-6). Runs ONLY on a read-only copy of the data from before the
-- restore (the `*_before_pitr_<TS>` / `*_before_restore_<TS>` volume), never on the live database,
-- BEFORE block 2 (the owner sees each quarantined order's old payouts before deciding it).
-- psql -X -q -v ON_ERROR_STOP=1 -At -F ' ' -v rp=<restore point, ISO 8601> as the superuser.
-- Lines (no recipient, no TON amount, no name):
--   T <txHash|-> <extMsgHash> <order|-> <order status|-> <transfer status> <user|-> <net debit> pre|post
--     every TON transfer; post = changed after the restore point
--   O <order> <status> <user> <net debit>    every order changed after the restore point
--   S <n>                                    supplier attempts after the restore point
-- Net debit in tiyin = what the order took from the wallet and kept: minus its PURCHASE and REFUND
-- entries (ORDER/<id>), minus its admin partial refunds (REFUND on ADMIN_ACTION/<AuditLog.id> of an
-- ORDER_REFUND audit row on the order, as admin-dashboard.repository.ts sums them). A refunded order
-- nets to 0. A read-only transaction creates nothing, so the sum is a CTE in each query.
BEGIN TRANSACTION READ ONLY;

WITH net AS (
  SELECT o."id", -coalesce((SELECT sum(e."amountTiyin") FROM "LedgerEntry" e
                            WHERE e."refType" = 'ORDER' AND e."refId" = o."id"
                              AND e."kind" IN ('PURCHASE', 'REFUND')), 0)
                 - coalesce((SELECT sum(l."amountTiyin") FROM "LedgerEntry" l
                             JOIN "AuditLog" a ON a."id" = l."refId"
                             WHERE l."kind" = 'REFUND' AND l."refType" = 'ADMIN_ACTION'
                               AND a."action" = 'ORDER_REFUND' AND a."targetType" = 'Order'
                               AND a."targetId" = o."id"), 0) AS "debit"
  FROM "Order" o
)
SELECT 'T', coalesce(lower(t."txHash"), '-'), lower(t."extMsgHash"), coalesce(o."id", '-'),
       coalesce(o."status"::text, '-'), t."status", coalesce(o."userId", '-'), coalesce(n."debit", 0),
       CASE WHEN t."updatedAt" > ((:'rp')::timestamptz AT TIME ZONE 'UTC') THEN 'post' ELSE 'pre' END
FROM "TonTransfer" t
LEFT JOIN "FulfillmentAttempt" a ON a."id" = t."attemptId"
LEFT JOIN "Order" o ON o."id" = a."orderId"
LEFT JOIN net n ON n."id" = o."id"
ORDER BY t."createdAt", t."id";

WITH net AS (
  SELECT o."id", -coalesce((SELECT sum(e."amountTiyin") FROM "LedgerEntry" e
                            WHERE e."refType" = 'ORDER' AND e."refId" = o."id"
                              AND e."kind" IN ('PURCHASE', 'REFUND')), 0)
                 - coalesce((SELECT sum(l."amountTiyin") FROM "LedgerEntry" l
                             JOIN "AuditLog" a ON a."id" = l."refId"
                             WHERE l."kind" = 'REFUND' AND l."refType" = 'ADMIN_ACTION'
                               AND a."action" = 'ORDER_REFUND' AND a."targetType" = 'Order'
                               AND a."targetId" = o."id"), 0) AS "debit"
  FROM "Order" o WHERE o."updatedAt" > ((:'rp')::timestamptz AT TIME ZONE 'UTC')
)
SELECT 'O', o."id", o."status", o."userId", n."debit"
FROM "Order" o JOIN net n ON n."id" = o."id"
ORDER BY o."id";

SELECT 'S', count(*) FROM "FulfillmentAttempt" a
WHERE a."createdAt" > ((:'rp')::timestamptz AT TIME ZONE 'UTC')
  AND a."adapter"::text NOT IN ('FRAGMENT', 'RESTORE_EVIDENCE');

COMMIT;
