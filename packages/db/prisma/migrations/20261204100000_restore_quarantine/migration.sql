-- Migration restore_quarantine (owner decisions 2026-12-04, before launch): the database side of the
-- owner's `order:quarantine-after-restore` and `order:deliver-after-restore` CLIs. After a PITR or
-- dump restore the database stands at a point T; an order that was delivered after T looks PAID,
-- QUEUED, HELD or PROCESSING again and its attempts and TON transfers after T are gone, so the worker
-- would pay it a second time. The quarantine moves every such order to NEEDS_REVIEW with the reason
-- RESTORE_QUARANTINE in one transaction; each one is then decided by an operator: `order:resolve`
-- (FAILED + refund, or DELIVERED with a chain proof) or, for an order that was delivered after T, the
-- restore delivery with the owner's evidence.
--
-- No column, table, index or row is dropped or changed. Order_status_reason_check is re-created with
-- one more reason (RESTORE_QUARANTINE; the list of migration 10 otherwise, NOT VALID + VALIDATE).
--
-- Three existing functions are replaced (CREATE OR REPLACE), each the body of migration 10 word for
-- word plus the marked rule. None of the three is replaced on feat/p10-promo or any other branch;
-- ggpin_order_status_guard, which p10_promo_checks replaces, is NOT touched here, so the branches
-- merge without either losing the other's body:
-- * ggpin_order_edge_allowed: three more edges, PAID / QUEUED / HELD -> NEEDS_REVIEW (PROCESSING ->
--   NEEDS_REVIEW exists). Still the union over all actors of ORDER_TRANSITIONS (a test compares).
-- * ggpin_attempt_guard: an attempt of adapter RESTORE_EVIDENCE may be born for a NEEDS_REVIEW order
--   whose reason is RESTORE_QUARANTINE; every other attempt still needs a PROCESSING order.
-- * ggpin_order_review_audit_check: a quarantined order may leave NEEDS_REVIEW to DELIVERED with the
--   owner's ORDER_RESTORE_DELIVER row instead of an ORDER_REVIEW_RESOLVE one.
--
-- New functions and triggers say WHO may take these ways (the edge function only knows which exist):
-- * Order_quarantine_guard (BEFORE UPDATE): PAID / QUEUED / HELD -> NEEDS_REVIEW only with the reason
--   RESTORE_QUARANTINE; that reason is set only by a move into NEEDS_REVIEW from PAID / QUEUED / HELD /
--   PROCESSING, and once set it is not changed while the status stays (a FAILED review keeps it; it
--   cannot be cleared to slip out of the quarantine).
-- * Order_quarantine_audit_check (DEFERRED, at COMMIT): that move needs the ORDER_RESTORE_QUARANTINE
--   row of the order in the same transaction (actorType CLI, operator role OWNER, otpVerified true,
--   the status it left).
-- * Order_quarantine_exit_check (DEFERRED): an order that HAS an ORDER_RESTORE_QUARANTINE row leaves
--   NEEDS_REVIEW only by an operator: an ORDER_REVIEW_RESOLVE row with resolver = operator, or (to
--   DELIVERED) the owner's ORDER_RESTORE_DELIVER row; never the reconciler, which reads the restored
--   chain rows (an EXPIRED transfer of before T says nothing about a payout after T). A refund
--   (FAILED) needs that row to carry MANUAL evidence, a verified OWNER code and the RESTORE_CHECKED
--   statement (security audit M-1: a later attempt that paid may be gone with the restore).
-- * ggpin_restore_deliver_audit_ok: the shape of an ORDER_RESTORE_DELIVER row (CLI, OWNER, otpVerified,
--   the re-created attempt), and FulfillmentAttempt_restore_evidence_check (DEFERRED): a
--   RESTORE_EVIDENCE attempt commits only CONFIRMED, beside its DELIVERED order and the owner's row.
--   The delivery rule of Order_status_guard (a CONFIRMED attempt, nothing unresolved) still applies.
--
-- The audit rows are a trace, not a boundary, like the review checks of migration 10 (a forged row
-- passes, audit I1): the helpers of @repo/db (quarantineOrderAfterRestore, deliverQuarantinedOrder)
-- and the CLI services bind the owner and the OTP. With the production row-level security
-- (deploy/postgres/grants.sql) the worker roles cannot write either row, so they cannot take these
-- ways at all; the api role inserts only RESTORE_EVIDENCE attempts.
--
-- SQLSTATE GG001 (forbidden state change), like every guard since migration 2. Every function pins
-- its search_path (audit N5). lock_timeout: fail the deploy fast instead of queueing behind traffic.
SET lock_timeout = '5s';

-- ============================================================================================
-- The edges: migration 10's function plus PAID / QUEUED / HELD -> NEEDS_REVIEW
-- ============================================================================================

CREATE OR REPLACE FUNCTION ggpin_order_edge_allowed(from_status "OrderStatus", to_status "OrderStatus")
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE from_status
    WHEN 'PAID' THEN to_status IN ('QUEUED', 'CANCELLED', 'NEEDS_REVIEW')
    WHEN 'QUEUED' THEN to_status IN ('PROCESSING', 'CANCELLED', 'NEEDS_REVIEW')
    WHEN 'PROCESSING' THEN to_status IN ('DELIVERED', 'FAILED', 'HELD', 'NEEDS_REVIEW')
    WHEN 'HELD' THEN to_status IN ('QUEUED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW')
    WHEN 'NEEDS_REVIEW' THEN to_status IN ('DELIVERED', 'FAILED')
    WHEN 'DELIVERED' THEN to_status = 'REFUNDED'
    WHEN 'FAILED' THEN to_status = 'REFUNDED'
    WHEN 'CANCELLED' THEN to_status = 'REFUNDED'
    ELSE false
  END
$$;

-- ============================================================================================
-- The reason: must equal ORDER_STATUS_REASONS in @repo/shared (a test compares them)
-- ============================================================================================

ALTER TABLE "Order" DROP CONSTRAINT "Order_status_reason_check";
ALTER TABLE "Order" ADD CONSTRAINT "Order_status_reason_check" CHECK (
  "statusReason" IS NULL OR "statusReason" IN (
    'PRICE_ABOVE_MAX', 'LIMIT_PER_ORDER', 'LIMIT_DAILY', 'LOW_BALANCE', 'NO_ADAPTER',
    'RECIPIENT_CHANGED', 'RECIPIENT_GONE', 'ADAPTER_ERROR', 'CONFIRM_TIMEOUT', 'HELD_EXPIRED',
    'RESTORE_QUARANTINE'
  )
) NOT VALID;
ALTER TABLE "Order" VALIDATE CONSTRAINT "Order_status_reason_check";

-- ============================================================================================
-- Who: only the restore quarantine takes the new edges, and only it sets its reason
-- ============================================================================================

-- BEFORE UPDATE, beside Order_status_guard (which still judges the edge itself). A status left alone
-- with the reason changed to RESTORE_QUARANTINE is refused as well: the reason is the quarantine's
-- mark, and the exit check below trusts it.
CREATE FUNCTION ggpin_order_quarantine_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" = 'NEEDS_REVIEW' AND OLD."status" IN ('PAID', 'QUEUED', 'HELD')
     AND NEW."statusReason" IS DISTINCT FROM 'RESTORE_QUARANTINE' THEN
    RAISE EXCEPTION '% % -> NEEDS_REVIEW is the restore quarantine''s alone (statusReason RESTORE_QUARANTINE)',
      TG_TABLE_NAME, OLD."status"
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."statusReason" = 'RESTORE_QUARANTINE'
     AND OLD."statusReason" IS DISTINCT FROM 'RESTORE_QUARANTINE'
     AND NOT (NEW."status" = 'NEEDS_REVIEW' AND OLD."status" IN ('PAID', 'QUEUED', 'HELD', 'PROCESSING')) THEN
    RAISE EXCEPTION '% statusReason RESTORE_QUARANTINE is set only by the restore quarantine''s move into NEEDS_REVIEW',
      TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  -- Review M1: the mark is not taken off while the status stays (clearing it on a quarantined
  -- NEEDS_REVIEW order would hand the order back to the reconciler). It leaves with the status:
  -- DELIVERED clears it, FAILED and the refund keep it.
  IF OLD."statusReason" = 'RESTORE_QUARANTINE' AND NEW."status" = OLD."status"
     AND NEW."statusReason" IS DISTINCT FROM OLD."statusReason" THEN
    RAISE EXCEPTION '% statusReason RESTORE_QUARANTINE is not changed while the status stays',
      TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Order_quarantine_guard" BEFORE UPDATE ON "Order"
  FOR EACH ROW EXECUTE FUNCTION ggpin_order_quarantine_guard();

-- The audit row of the move, in the same transaction (DEFERRED: a row written later counts). The
-- owner CLI writes it (D-46: a CLI row has no actorId; the operator is in `after`).
CREATE FUNCTION ggpin_order_quarantine_audit_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" l
    WHERE l."targetType" = 'Order' AND l."targetId" = NEW."id"
      AND l."action" = 'ORDER_RESTORE_QUARANTINE'
      AND l."actorType" = 'CLI'
      AND l."after" -> 'operator' ->> 'role' = 'OWNER'
      AND l."after" -> 'otpVerified' = 'true'::jsonb
      AND l."after" ->> 'from' = OLD."status"::text
  ) THEN
    RAISE EXCEPTION 'Order % entered the restore quarantine without its ORDER_RESTORE_QUARANTINE audit row (owner CLI, OTP)',
      NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Order_quarantine_audit_check" AFTER UPDATE OF "status" ON "Order"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (
    OLD."status" IS DISTINCT FROM NEW."status"
    AND NEW."status" = 'NEEDS_REVIEW'
    AND NEW."statusReason" = 'RESTORE_QUARANTINE'
  )
  EXECUTE FUNCTION ggpin_order_quarantine_audit_check();

-- The owner's restore delivery of an order (`order:deliver-after-restore`): its ORDER_RESTORE_DELIVER
-- row, written by the owner CLI with a verified code, naming the re-created attempt when one is
-- given. STABLE: it reads AuditLog. One place for the three checks below that accept it.
CREATE FUNCTION ggpin_restore_deliver_audit_ok(order_id text, attempt_id text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."AuditLog" l
    WHERE l."targetType" = 'Order' AND l."targetId" = order_id
      AND l."action" = 'ORDER_RESTORE_DELIVER'
      AND l."actorType" = 'CLI'
      AND l."after" -> 'operator' ->> 'role' = 'OWNER'
      AND l."after" -> 'otpVerified' = 'true'::jsonb
      AND (attempt_id IS NULL OR l."after" ->> 'attemptId' = attempt_id)
  )
$$;

-- An order the quarantine parked (it has an ORDER_RESTORE_QUARANTINE row; review M1: the row, not the
-- reason, which an UPDATE could otherwise touch) leaves review only by an operator's decision: an
-- operator's resolution (resolveNeedsReview writes `after.resolver` = 'operator' for the owner CLI and
-- an OWNER of the admin panel, 'reconciler' for the reconcile job), or the owner's restore delivery
-- (to DELIVERED only). An order leaves NEEDS_REVIEW once, so a row written earlier is this episode's.
CREATE FUNCTION ggpin_order_quarantine_exit_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" q
    WHERE q."targetType" = 'Order' AND q."targetId" = NEW."id" AND q."action" = 'ORDER_RESTORE_QUARANTINE'
  ) THEN
    RETURN NULL;
  END IF;
  -- Security audit M-1: a refund (FAILED) needs the owner's MANUAL evidence with a verified code and
  -- the RESTORE_CHECKED statement; the restore may have erased a later attempt that DID pay, so the
  -- automatic proofs (TON_NOT_SENT ...), which read only the surviving rows, do not count here.
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" l
    WHERE l."targetType" = 'Order' AND l."targetId" = NEW."id"
      AND l."action" = 'ORDER_REVIEW_RESOLVE'
      AND l."after" ->> 'resolver' = 'operator'
      AND (NEW."status" <> 'FAILED' OR (
        l."after" -> 'proof' ->> 'kind' = 'MANUAL'
        AND l."after" -> 'otpVerified' = 'true'::jsonb
        AND l."after" -> 'operator' ->> 'role' = 'OWNER'
        AND l."after" -> 'acknowledgements' ? 'RESTORE_CHECKED'))
  ) AND NOT (NEW."status" = 'DELIVERED' AND ggpin_restore_deliver_audit_ok(NEW."id", NULL)) THEN
    RAISE EXCEPTION 'Order % left the restore quarantine without an operator''s ORDER_REVIEW_RESOLVE or the owner''s ORDER_RESTORE_DELIVER audit row',
      NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Order_quarantine_exit_check" AFTER UPDATE OF "status" ON "Order"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."status" = 'NEEDS_REVIEW' AND NEW."status" IS DISTINCT FROM OLD."status")
  EXECUTE FUNCTION ggpin_order_quarantine_exit_check();

-- ============================================================================================
-- The restore delivery: an order delivered after the restore point, proven by the owner's evidence
-- ============================================================================================

-- Migration 10's function, plus one more way out of NEEDS_REVIEW to DELIVERED: the owner's
-- ORDER_RESTORE_DELIVER row, and only for an order that the restore quarantine parked (OLD reason
-- RESTORE_QUARANTINE). Nothing else changes; the trigger "Order_review_audit_check" keeps calling it.
-- Not replaced on any other branch (feat/p10-promo included).
CREATE OR REPLACE FUNCTION ggpin_order_review_audit_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" a
    WHERE a."targetType" = 'Order' AND a."targetId" = NEW."id" AND a."action" = 'ORDER_REVIEW_RESOLVE'
  ) AND NOT (
    NEW."status" = 'DELIVERED' AND OLD."statusReason" = 'RESTORE_QUARANTINE'
    AND ggpin_restore_deliver_audit_ok(NEW."id", NULL)
  ) THEN
    RAISE EXCEPTION 'Order % left NEEDS_REVIEW without its ORDER_REVIEW_RESOLVE audit row', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

-- Migration 10's attempt guard, word for word except the INSERT rule (marked below): the restore
-- delivery re-creates the payout record the restore lost as ONE attempt of adapter RESTORE_EVIDENCE.
-- Not replaced on any other branch (feat/p10-promo included).
CREATE OR REPLACE FUNCTION ggpin_attempt_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'SENDING' THEN
      RAISE EXCEPTION '% is created SENDING, not %', TG_TABLE_NAME, NEW."status"
        USING ERRCODE = 'GG001';
    END IF;
    -- Restore delivery (owner 2026-12-04): a RESTORE_EVIDENCE attempt is the one attempt born for an
    -- order that is not PROCESSING, and only for a restore-quarantined order (NEEDS_REVIEW, reason
    -- RESTORE_QUARANTINE); FulfillmentAttempt_restore_evidence_check demands at COMMIT that it ends
    -- CONFIRMED beside the DELIVERED order and the owner's ORDER_RESTORE_DELIVER row. Every other
    -- attempt keeps the PROCESSING rule, and a PROCESSING order never gets a RESTORE_EVIDENCE one.
    IF NEW."adapter" = 'RESTORE_EVIDENCE' THEN
      PERFORM 1 FROM public."Order" o
        WHERE o."id" = NEW."orderId" AND o."status" = 'NEEDS_REVIEW'
          AND o."statusReason" = 'RESTORE_QUARANTINE'
        FOR SHARE;
      IF NOT FOUND AND EXISTS (SELECT 1 FROM public."Order" o WHERE o."id" = NEW."orderId") THEN
        RAISE EXCEPTION '% RESTORE_EVIDENCE is created only for a restore-quarantined order', TG_TABLE_NAME
          USING ERRCODE = 'GG001';
      END IF;
    ELSE
      PERFORM 1 FROM public."Order" o
        WHERE o."id" = NEW."orderId" AND o."status" = 'PROCESSING'
        FOR SHARE;
      -- An order that does not exist is the foreign key's business (it raises a clearer error).
      IF NOT FOUND AND EXISTS (SELECT 1 FROM public."Order" o WHERE o."id" = NEW."orderId") THEN
        RAISE EXCEPTION '% can only be created for an order that is PROCESSING', TG_TABLE_NAME
          USING ERRCODE = 'GG001';
      END IF;
    END IF;
    NEW."createdAt" := timezone('UTC', now());
    RETURN NEW;
  END IF;
  IF NEW."orderId" IS DISTINCT FROM OLD."orderId"
     OR NEW."attemptNo" IS DISTINCT FROM OLD."attemptNo"
     OR NEW."adapter" IS DISTINCT FROM OLD."adapter"
     OR NEW."request" IS DISTINCT FROM OLD."request"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION '% order, attemptNo, adapter, request and createdAt are immutable', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  -- The reference of the payout is written once (the first write is the SENDING commit), and only
  -- while the attempt is alive: a FAILED or CONFIRMED attempt is a closed claim.
  IF NEW."externalRef" IS DISTINCT FROM OLD."externalRef" THEN
    IF OLD."externalRef" IS NOT NULL THEN
      RAISE EXCEPTION '% externalRef is written once', TG_TABLE_NAME USING ERRCODE = 'GG001';
    END IF;
    IF OLD."status" NOT IN ('SENDING', 'SENT', 'UNKNOWN') THEN
      RAISE EXCEPTION '% externalRef cannot be written on a % attempt', TG_TABLE_NAME, OLD."status"
        USING ERRCODE = 'GG001';
    END IF;
  END IF;
  IF NEW."status" <> OLD."status" THEN
    IF NOT ggpin_attempt_edge_allowed(OLD."status", NEW."status") THEN
      RAISE EXCEPTION '% status % -> % is not allowed', TG_TABLE_NAME, OLD."status", NEW."status"
        USING ERRCODE = 'GG001';
    END IF;
    -- "Failed" claims that nothing was paid: it needs the transfer, if any, to be provably EXPIRED.
    -- The exception (owner decision A4) is a transfer that failed on the chain (ONCHAIN_FAILED), was
    -- bounced (BOUNCED) or lost its seqno to an unknown transaction (CONSUMED_UNMATCHED): such an
    -- attempt may be closed only while its order is NEEDS_REVIEW, i.e. inside resolveNeedsReview,
    -- whose owner-only proof decides it. The order is read without a lock (the helper already holds
    -- it; the order guard checks the rest).
    IF NEW."status" = 'FAILED' AND EXISTS (
      SELECT 1 FROM public."TonTransfer" t
      WHERE t."attemptId" = NEW."id" AND t."status" <> 'EXPIRED'
        AND NOT (
          t."status" IN ('ONCHAIN_FAILED', 'BOUNCED', 'CONSUMED_UNMATCHED')
          AND EXISTS (
            SELECT 1 FROM public."Order" o WHERE o."id" = NEW."orderId" AND o."status" = 'NEEDS_REVIEW'
          )
        )
    ) THEN
      RAISE EXCEPTION '% cannot fail while its TON transfer is not EXPIRED', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- A RESTORE_EVIDENCE attempt exists only as the owner's restore delivery: at COMMIT it is CONFIRMED,
-- its order is DELIVERED, and the owner's ORDER_RESTORE_DELIVER row names it. A path that creates
-- one and stops (or fakes the delivery without the owner's row) cannot commit. Its externalRef (the
-- evidence key) is unique per adapter (FulfillmentAttempt_adapter_externalRef_key): one piece of
-- evidence delivers one order.
CREATE FUNCTION ggpin_attempt_restore_evidence_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."FulfillmentAttempt" a JOIN public."Order" o ON o."id" = a."orderId"
    WHERE a."id" = NEW."id" AND a."status" = 'CONFIRMED' AND o."status" = 'DELIVERED'
  ) OR NOT ggpin_restore_deliver_audit_ok(NEW."orderId", NEW."id") THEN
    RAISE EXCEPTION 'FulfillmentAttempt % (RESTORE_EVIDENCE) needs to be CONFIRMED with its DELIVERED order and the owner''s ORDER_RESTORE_DELIVER row',
      NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "FulfillmentAttempt_restore_evidence_check" AFTER INSERT ON "FulfillmentAttempt"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."adapter" = 'RESTORE_EVIDENCE')
  EXECUTE FUNCTION ggpin_attempt_restore_evidence_check();
