-- Migration 12 (phase 11, S6-C follow-up; code review M1, security audit H-1/H-2, owner 2026-11-27
-- "Migratsiyaga ruxsat"): a credit in the wallet ledger is bound to the record that caused it.
-- Until now the database said "REFUNDED needs its REFUND entry" (Order_refund_ledger_check) and
-- "PURCHASE is the debit of its order" (LedgerEntry_purchase_order_check), but nothing stopped a
-- TOPUP that points at no payment, or a REFUND for an order that was never refunded. With the
-- production roles (deploy/postgres/grants.sql) one worker may write exactly one kind of credit, so
-- these checks are what makes a stolen worker connection unable to mint money. Raw SQL, plus one
-- new review kind in schema.prisma (CARD_LIMIT, end of this file). Additive: four functions, five
-- constraint triggers, one partial unique index and one enum value; no column or row is touched. The triggers fire on new rows only, so rows
-- written before this migration are not re-checked.
--
-- Every check is DEFERRED to COMMIT, like the other ledger checks (a row written later in the same
-- transaction counts), runs with the caller's rights (SECURITY INVOKER, the default) and a pinned
-- search_path, and raises GG001 (GG006 for the card cap) naming the broken rule:
--   * every new TOPUP entry is the credit of one CONFIRMED payment: refType PAYMENT, refId the
--     payment, the payment's own user and exactly its amount. The matcher (worker) and the owner's
--     review credit (api) both write Payment(CONFIRMED) and then LedgerEntry(TOPUP,
--     PAYMENT/<paymentId>) for the same amount in one transaction. "At most one TOPUP per payment"
--     is the unique (refType, refId, kind) index; "at most one CONFIRMED payment per request" is
--     the new partial unique index below.
--   * every new REFUND entry with refType ORDER is the refund of a REFUNDED order of its own user
--     for exactly what it cost (price - discount). Admin partial refunds use ADMIN_ACTION/<AuditLog
--     id> (docs/03) and are not touched here.
--   * an order moves DELIVERED -> REFUNDED only with an owner's ORDER_REFUND audit row for it,
--     written by the same transaction. order-state.ts gives that edge to `admin` only (D-23): the
--     owner from the admin panel (actorType ADMIN) or from the owner CLI (actorType CLI, D-46). A
--     worker writes SYSTEM rows only (grants.sql), so it cannot take a delivered order's money back
--     to the wallet. "Same transaction" is the row's xmin: a row written inside a savepoint has
--     another xid and is not counted, which fails closed. The action name is the shared constant
--     ORDER_REFUND_AUDIT_ACTION (packages/shared/src/orders/order-effects-plan.ts; a unit test in
--     packages/db holds this literal to it), which the p9 S10 refunds write.
--   * (owner 2026-11-29, security audit M-1 (2)) an AUTOMATIC credit (a CONFIRMED P2P_CARD payment
--     without a review: the matcher's) never takes its card past the card's lifetime receive limit:
--     the CONFIRMED P2P_CARD money of the card (automatic AND review credits) stays at or below
--     TopupCard.receiveLimitTiyin, else GG006. A review credit (reviewId set) is the owner's own
--     decision and is not refused ("operator qo'lda yozadi"); it still counts in the sum. The card
--     of a payment is its bank message's card (every P2P payment has one, Payment_p2p_check), else
--     its intent's. The matcher checks the same sum first and sends such money to review (kind
--     CARD_LIMIT, owner 2026-11-29, a late payment too), so this
--     is the second line: a race or a forged worker write is refused at COMMIT, and the matcher's
--     job then fails closed (review, card paused, alert; FailClosedService), so no message is lost.
--     The check takes the card's advisory lock (topupCardLockKey, the matcher already holds it: the
--     lock is re-entrant), so two automatic credits of one card are counted one after the other.
--     That holds only under READ COMMITTED: a transaction in REPEATABLE READ or SERIALIZABLE is
--     refused (GG006, security audit C2-1 / C2-1r, P11-S6 rounds 6-7).
-- session_replication_role = replica switches these off like every trigger (test fixtures only).

-- At most one CONFIRMED payment per top-up request. The intent state machine already makes this
-- true in code (a payment moves its intent to PAID, and PAID has no exit), so no row can clash; the
-- index states it where the TOPUP check above relies on it.
CREATE UNIQUE INDEX "Payment_intentId_confirmed_key" ON "Payment" ("intentId")
  WHERE "status" = 'CONFIRMED' AND "intentId" IS NOT NULL;

CREATE FUNCTION ggpin_ledger_topup_payment_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."refType" IS DISTINCT FROM 'PAYMENT' OR NOT EXISTS (
    SELECT 1 FROM public."Payment" p
    WHERE p."id" = NEW."refId" AND p."userId" = NEW."userId"
      AND p."amountTiyin" = NEW."amountTiyin" AND p."status" = 'CONFIRMED'
  ) THEN
    RAISE EXCEPTION 'LedgerEntry % is a TOPUP that is not the credit of a CONFIRMED payment of its own user (refType PAYMENT, refId the payment, its amount)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "LedgerEntry_topup_payment_check" AFTER INSERT ON "LedgerEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind" = 'TOPUP')
  EXECUTE FUNCTION ggpin_ledger_topup_payment_check();

CREATE FUNCTION ggpin_ledger_refund_order_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."Order" o
    WHERE o."id" = NEW."refId" AND o."userId" = NEW."userId"
      AND o."priceTiyin" - o."discountTiyin" = NEW."amountTiyin" AND o."status" = 'REFUNDED'
  ) THEN
    RAISE EXCEPTION 'LedgerEntry % is an ORDER REFUND that is not the refund of a REFUNDED order of its own user (refId the order, amount price - discount)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "LedgerEntry_refund_order_check" AFTER INSERT ON "LedgerEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind" = 'REFUND' AND NEW."refType" = 'ORDER')
  EXECUTE FUNCTION ggpin_ledger_refund_order_check();

CREATE FUNCTION ggpin_order_delivered_refund_audit_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" a
    WHERE a."targetType" = 'Order' AND a."targetId" = NEW."id" AND a."action" = 'ORDER_REFUND'
      AND a."actorType" IN ('ADMIN', 'CLI')
      AND a.xmin = pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'Order % left DELIVERED for REFUNDED without the owner''s ORDER_REFUND audit row of the same transaction', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Order_delivered_refund_audit_check" AFTER UPDATE OF "status" ON "Order"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."status" = 'DELIVERED' AND NEW."status" = 'REFUNDED')
  EXECUTE FUNCTION ggpin_order_delivered_refund_audit_check();

-- The card cap of automatic credits (see the header). Two sums, each on an index: the payments of
-- the card's bank messages (BankMessage (cardId, tgDate), Payment.bankMessageId unique) and, for a
-- payment without a message (none exists today: Payment_p2p_check), those of its intents.
CREATE FUNCTION ggpin_payment_card_cap_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  card_id TEXT;
  card_limit BIGINT;
  confirmed NUMERIC;
BEGIN
  -- Security audit C2-1 / C2-1r (P11-S6 rounds 6-7): the sum below must see every credit committed
  -- before the advisory lock was granted. Only READ COMMITTED does: it takes a new snapshot per
  -- statement (after the lock). REPEATABLE READ and SERIALIZABLE keep the snapshot of the
  -- transaction's first statement; SSI catches the overlap only when BOTH credits are SERIALIZABLE,
  -- so a SERIALIZABLE credit beside a READ COMMITTED one would miss it. A session that chose
  -- another level (a compromised role can) is refused. No honest writer uses one (Prisma default).
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Payment % is confirmed outside READ COMMITTED; the card cap refuses it',
      NEW."id"
      USING ERRCODE = 'GG006';
  END IF;
  SELECT COALESCE(
    (SELECT bm."cardId" FROM public."BankMessage" bm WHERE bm."id" = NEW."bankMessageId"),
    (SELECT i."cardId" FROM public."PaymentIntent" i WHERE i."id" = NEW."intentId"))
    INTO card_id;
  IF card_id IS NULL THEN
    RAISE EXCEPTION 'Payment % is an automatic P2P_CARD credit without a card', NEW."id"
      USING ERRCODE = 'GG006';
  END IF;
  -- The key of lockTopupCard (packages/db card-lock.ts): automatic credits of one card in turn.
  PERFORM pg_advisory_xact_lock(hashtext('topup-card:' || card_id));
  SELECT t."receiveLimitTiyin" INTO card_limit FROM public."TopupCard" t WHERE t."id" = card_id;
  SELECT
    (SELECT COALESCE(sum(p."amountTiyin"), 0)
       FROM public."BankMessage" bm JOIN public."Payment" p ON p."bankMessageId" = bm."id"
      WHERE bm."cardId" = card_id AND p."provider" = 'P2P_CARD' AND p."status" = 'CONFIRMED')
    + (SELECT COALESCE(sum(p."amountTiyin"), 0)
       FROM public."PaymentIntent" i JOIN public."Payment" p ON p."intentId" = i."id"
      WHERE i."cardId" = card_id AND p."bankMessageId" IS NULL
        AND p."provider" = 'P2P_CARD' AND p."status" = 'CONFIRMED')
    INTO confirmed;
  IF card_limit IS NULL OR confirmed > card_limit THEN
    -- Ids only, never the sums (docs/03 rule N2: the app logs this text as it is).
    RAISE EXCEPTION 'Payment % would take card % past its receive limit (confirmed P2P money > receiveLimitTiyin)',
      NEW."id", card_id
      USING ERRCODE = 'GG006';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Payment_card_cap_check" AFTER INSERT ON "Payment"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."provider" = 'P2P_CARD' AND NEW."status" = 'CONFIRMED' AND NEW."reviewId" IS NULL)
  EXECUTE FUNCTION ggpin_payment_card_cap_check();

-- No code confirms a payment after INSERT today (the reversal goes CONFIRMED -> CANCELLED); a later
-- provider flow that does is held to the same cap.
CREATE CONSTRAINT TRIGGER "Payment_card_cap_update_check" AFTER UPDATE OF "status" ON "Payment"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM 'CONFIRMED' AND NEW."provider" = 'P2P_CARD'
    AND NEW."status" = 'CONFIRMED' AND NEW."reviewId" IS NULL)
  EXECUTE FUNCTION ggpin_payment_card_cap_check();

-- The matcher's review for money the card cap above would refuse (owner 2026-11-29). Nothing in
-- this migration uses the value: PostgreSQL cannot use a value added by ADD VALUE in the
-- transaction that added it, and the matcher only writes it after this migration committed.
ALTER TYPE "PaymentReviewKind" ADD VALUE 'CARD_LIMIT';
