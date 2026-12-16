-- Migration attempt_supplier_order_id (D-108 (3), (4), 2026-12-15): an attempt remembers the order id
-- the SUPPLIER gave it, for suppliers without an idempotency key (BuyPin): that id is the only thing
-- that says which of their orders is ours. Additive only: one nullable column, one CHECK, two
-- indexes and one new trigger on "FulfillmentAttempt". No existing row, function, trigger or other
-- table is changed; the rules of ggpin_attempt_guard() stay as they are.
--
-- * supplierOrderId: NULL until the supplier's answer (or its order list) names the order. The
--   attempt is committed SENDING first (docs/06), so it is born without one.
-- * UNIQUE (adapter, supplierOrderId): one supplier order belongs to one attempt, ever. Two attempts
--   claiming one id (an ambiguous lookup) cannot both be followed. NULLs stay allowed.
-- * INDEX (adapter, createdAt): the rolling 24 h spend of a supplier and the search for other
--   attempts an order in the supplier's list could belong to.
-- * ggpin_attempt_supplier_guard(), BEFORE INSERT OR UPDATE (it runs after FulfillmentAttempt_guard,
--   by name):
--     1. the id is written once, on an attempt that is and stays in flight (SENDING, SENT, UNKNOWN);
--     2. response.supplierStatus, the supplier's final "not delivered", is written once, together
--        with FAILED, and must name this very attempt: the same adapter and the same stored id. An
--        attempt without an id can therefore never carry one;
--     3. an attempt that HAS an id becomes FAILED (which is what lets its order be refunded) only
--        with that answer, or while its order is NEEDS_REVIEW, where resolveNeedsReview() demands a
--        bound proof and its audit row.
--   ERRCODE GG001, as every guard of this table.
--
-- Locking: the column has no default, so ADD COLUMN does not rewrite the table. The CHECK scan and
-- the two index builds block writes to this one small table (one row per payout attempt) for a
-- moment; readers are never blocked by the builds. lock_timeout makes the deploy fail fast instead
-- of queueing behind (and in front of) live traffic. Grants: both runtime roles hold table-level
-- rights on "FulfillmentAttempt", which cover a new column.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "FulfillmentAttempt" ADD COLUMN "supplierOrderId" TEXT;

ALTER TABLE "FulfillmentAttempt" ADD CONSTRAINT "FulfillmentAttempt_supplier_order_id_check" CHECK (
  "supplierOrderId" IS NULL OR char_length("supplierOrderId") BETWEEN 1 AND 128
);

-- CreateIndex
CREATE INDEX "FulfillmentAttempt_adapter_createdAt_idx" ON "FulfillmentAttempt"("adapter", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FulfillmentAttempt_adapter_supplierOrderId_key" ON "FulfillmentAttempt"("adapter", "supplierOrderId");

CREATE FUNCTION ggpin_attempt_supplier_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  final_answer jsonb := NEW."response" -> 'supplierStatus';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."supplierOrderId" IS NOT NULL OR final_answer IS NOT NULL THEN
      RAISE EXCEPTION '% is created without a supplier order id or a supplier status', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."supplierOrderId" IS DISTINCT FROM OLD."supplierOrderId" THEN
    IF OLD."supplierOrderId" IS NOT NULL THEN
      RAISE EXCEPTION '% supplierOrderId is written once', TG_TABLE_NAME USING ERRCODE = 'GG001';
    END IF;
    IF OLD."status" NOT IN ('SENDING', 'SENT', 'UNKNOWN')
       OR NEW."status" NOT IN ('SENDING', 'SENT', 'UNKNOWN') THEN
      RAISE EXCEPTION '% supplierOrderId is written only on an attempt in flight (% -> %)',
        TG_TABLE_NAME, OLD."status", NEW."status" USING ERRCODE = 'GG001';
    END IF;
  END IF;

  IF final_answer IS DISTINCT FROM (OLD."response" -> 'supplierStatus') THEN
    -- Every comparison is null-safe: a missing key is a refusal, never an unknown that passes.
    IF (OLD."response" -> 'supplierStatus') IS NOT NULL
       OR OLD."status" NOT IN ('SENDING', 'SENT', 'UNKNOWN')
       OR NEW."status" <> 'FAILED'
       OR NEW."supplierOrderId" IS NULL
       OR (final_answer ->> 'kind') IS DISTINCT FROM 'SUPPLIER_STATUS'
       OR (final_answer ->> 'adapter') IS DISTINCT FROM NEW."adapter"
       OR (final_answer ->> 'supplierOrderId') IS DISTINCT FROM NEW."supplierOrderId"
       OR COALESCE(final_answer ->> 'status', '') NOT IN ('FAILED', 'REFUNDED') THEN
      RAISE EXCEPTION '% supplierStatus must be the final answer about this attempt''s own order',
        TG_TABLE_NAME USING ERRCODE = 'GG001';
    END IF;
  END IF;

  IF NEW."status" = 'FAILED' AND OLD."status" <> 'FAILED'
     AND NEW."supplierOrderId" IS NOT NULL AND final_answer IS NULL THEN
    -- Read without a lock, as ggpin_attempt_guard() does: whoever moves the attempt holds the order.
    IF NOT EXISTS (
      SELECT 1 FROM public."Order" o WHERE o."id" = NEW."orderId" AND o."status" = 'NEEDS_REVIEW'
    ) THEN
      RAISE EXCEPTION '% with a supplier order fails only on the supplier''s own final answer',
        TG_TABLE_NAME USING ERRCODE = 'GG001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "FulfillmentAttempt_supplier_guard" BEFORE INSERT OR UPDATE ON "FulfillmentAttempt"
  FOR EACH ROW EXECUTE FUNCTION ggpin_attempt_supplier_guard();
