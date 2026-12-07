-- Migration 13 (phase 5, S8 round 2; security audit M-2, owner 2026-11-30 "ha"): one payment link
-- is paid once. A Fragment link's payload (with its request id) belongs to one purchase; the same
-- payload in two live ORDER transfers would pay one link twice, and Fragment would deliver once.
-- The worker checks this in the SENDING commit under the order lock (duplicate-payload.ts); this
-- index is the fence for two orders that race past that check: the second signing transaction
-- fails on it and nothing is broadcast (the TON module holds that order, DUPLICATE_PAYLOAD).
--
-- Partial, raw SQL (Prisma cannot declare a partial index; schema.prisma only has a comment):
--   * ORDER transfers only: the testnet self-test (SELFTEST) may repeat its payload;
--   * EXPIRED and ONCHAIN_FAILED do not count here, so a new attempt of the SAME order may sign
--     the same payload again (the signing gate decides that for the order's own earlier payouts).
--     ANOTHER order never may, whatever the status: the worker's check blocks every other order's
--     transfer or attempt with this payload (an EXPIRED one may still be found late); this index
--     is only the fence for two first signings racing past that check.
-- Additive: no column or row is touched. Rows written before this migration are indexed too; no
-- environment holds two live ORDER transfers with one payload (production has none yet).
CREATE UNIQUE INDEX "TonTransfer_order_payloadHash_active_key"
  ON "TonTransfer" ("payloadHash")
  WHERE "purpose" = 'ORDER' AND "status" NOT IN ('EXPIRED', 'ONCHAIN_FAILED');
