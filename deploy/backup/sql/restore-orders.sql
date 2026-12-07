-- Orders to decide by hand after ANY Postgres restore (P11-S9, DISASTER.md "Before up"; security
-- audit D-H1). Read-only. An order delivered after the restore point looks PAID, QUEUED, PROCESSING
-- or HELD again here, and its TonTransfer/attempt rows may be gone: started again, the worker would
-- pay it a second time. Every row below is checked against the hot wallet's on-chain history and
-- the Fragment history (the restore quarantine, `order:quarantine-after-restore`, then
-- `order:resolve`). psql -X -q -v ON_ERROR_STOP=1 -At -F ' ' as the superuser over the local socket.
BEGIN TRANSACTION READ ONLY;

SELECT 'non_final_total', count(*)
FROM "Order"
WHERE "status" IN ('PAID', 'QUEUED', 'PROCESSING', 'HELD', 'NEEDS_REVIEW');

-- What order:quarantine-after-restore will park (PAID, QUEUED, HELD, PROCESSING): its inScope.
SELECT 'quarantine_scope', count(*)
FROM "Order"
WHERE "status" IN ('PAID', 'QUEUED', 'HELD', 'PROCESSING');

SELECT 'by_status', "status", count(*)
FROM "Order"
WHERE "status" IN ('PAID', 'QUEUED', 'PROCESSING', 'HELD', 'NEEDS_REVIEW')
GROUP BY "status"
ORDER BY "status"::text;

-- One line per open order: number, id, status, created, user, amount paid (price - discount, tiyin),
-- product, cost, the newest attempt's status and the newest TON transfer's status/seqno/tx/extMsgHash/
-- validUntil (if any). No recipient: the file holds no customer data beyond ids (security audit L1).
SELECT 'order', o."number", o."id", o."status", to_char(o."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
       o."userId", o."priceTiyin" - o."discountTiyin", o."productId", o."costCurrency", o."costMinor",
       coalesce(a."status"::text, '-'), coalesce(t."status"::text, '-'), coalesce(t."seqno"::text, '-'),
       coalesce(t."txHash", '-'), coalesce(t."extMsgHash", '-'),
       coalesce(to_char(t."validUntil", 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '-')
FROM "Order" o
LEFT JOIN LATERAL (
  SELECT fa."id", fa."status" FROM "FulfillmentAttempt" fa
  WHERE fa."orderId" = o."id" ORDER BY fa."createdAt" DESC, fa."id" DESC LIMIT 1
) a ON true
LEFT JOIN LATERAL (
  SELECT tt."status", tt."seqno", tt."txHash", tt."extMsgHash", tt."validUntil" FROM "TonTransfer" tt
  JOIN "FulfillmentAttempt" fb ON fb."id" = tt."attemptId"
  WHERE fb."orderId" = o."id" ORDER BY tt."createdAt" DESC, tt."id" DESC LIMIT 1
) t ON true
WHERE o."status" IN ('PAID', 'QUEUED', 'PROCESSING', 'HELD', 'NEEDS_REVIEW')
ORDER BY o."createdAt", o."id";

-- TON transfers still in flight (SIGNED, BROADCAST of an open order or before validUntil), and BOUNCED / CONSUMED_UNMATCHED / ONCHAIN_FAILED ones
-- of an order that is not final (a historic one of a final order is settled): the final gate's count.
SELECT 'ton_transfer_open', tt."id", tt."purpose", coalesce(fa."orderId", '-'), tt."status", tt."seqno",
       tt."amountNanoTon", tt."toAddress", coalesce(tt."txHash", '-'),
       to_char(tt."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
FROM "TonTransfer" tt
LEFT JOIN "FulfillmentAttempt" fa ON fa."id" = tt."attemptId"
LEFT JOIN "Order" od ON od."id" = fa."orderId"
WHERE (tt."status" IN ('SIGNED', 'BROADCAST')
       AND (od."status" IN ('PAID', 'QUEUED', 'PROCESSING', 'HELD', 'NEEDS_REVIEW') OR tt."validUntil" > now()))
   OR (tt."status" IN ('BOUNCED', 'CONSUMED_UNMATCHED', 'ONCHAIN_FAILED')
       AND od."status" IN ('PAID', 'QUEUED', 'PROCESSING', 'HELD', 'NEEDS_REVIEW'))
ORDER BY tt."createdAt", tt."id";

COMMIT;
