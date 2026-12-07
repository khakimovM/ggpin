-- Migration p10_promo_checks (phase 10 S2, D-72): the guards of the promo columns added by p10_promo.
-- Raw SQL only. Additive: CHECK constraints, triggers and guard functions; two existing functions are
-- replaced (CREATE OR REPLACE: ggpin_quote_immutable_guard, ggpin_order_status_guard) and one CHECK
-- is re-created with one more kind
-- (LedgerEntry_amount_sign_check: BONUS_CODE). No column, index or row is dropped or changed; the
-- only rows written are the four promo Setting rows (ON CONFLICT DO NOTHING, so a value the owner
-- already set is kept). The S2 review round (CR, SA 2026-11-27) added: the quote-to-code binding,
-- bps 1..500, the bonus code guard and usedCount count, CoinEntry kind -> refType and its reverse
-- guard, the inviter bound before the first order, the button URL and the narrower ranges.
-- Review round 2 added: the redemption time from the DB clock, requiresPurchase, the code expiry
-- bound to the tier's validDays, REVERSAL < 0, no late binding for a user with invitees, and the
-- coin reverse guard split into two triggers with their own WHEN.
--
-- Every guard raises GG001 with a message that names the broken rule (docs/03). The deferred ones run
-- at COMMIT, so a row written later in the same transaction counts. Every function pins its
-- search_path (audit N5).
--
-- NOT here (owner decision 2026-11-27, variant A — a deviation from plan §4 S2): the deferred guard
-- "DELIVERED => OrderReward with matching ledger/coin entries". Every DELIVERED path of phases 5 and 6
-- would fail it until the DELIVERED hook that writes OrderReward exists, so it lands in a separate
-- migration of S3 (`..._p10_rewards_guard`) together with that hook and the db fixtures.

-- ============================================================================================
-- Ledger: BONUS_CODE is a credit
-- ============================================================================================

-- The CHECK of migration 2 (domain_guardrails) word for word, plus BONUS_CODE > 0. "kind"::text keeps
-- the comparison off the enum type; ELSE false still fails closed for a future kind.
-- New CHECKs on the big existing tables (LedgerEntry, Quote, CoinEntry) are added NOT VALID and then
-- validated (review CR #11). Inside this one migration transaction that does not shorten the lock
-- (ADD CONSTRAINT already holds ACCESS EXCLUSIVE until COMMIT); it keeps the two steps separate so a
-- re-run on a large production table can move VALIDATE (SHARE UPDATE EXCLUSIVE) to its own step.
ALTER TABLE "LedgerEntry" DROP CONSTRAINT "LedgerEntry_amount_sign_check";
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amount_sign_check" CHECK (
  CASE "kind"::text
    WHEN 'TOPUP' THEN "amountTiyin" > 0
    WHEN 'REFUND' THEN "amountTiyin" > 0
    WHEN 'REFERRAL_BONUS' THEN "amountTiyin" > 0
    WHEN 'BONUS_CODE' THEN "amountTiyin" > 0
    WHEN 'TOPUP_REVERSAL' THEN "amountTiyin" < 0
    WHEN 'PURCHASE' THEN "amountTiyin" < 0
    WHEN 'REFERRAL_BONUS_REVERSAL' THEN "amountTiyin" < 0
    WHEN 'ADJUSTMENT' THEN "amountTiyin" <> 0
    ELSE false
  END
) NOT VALID;
ALTER TABLE "LedgerEntry" VALIDATE CONSTRAINT "LedgerEntry_amount_sign_check";

-- ============================================================================================
-- Quote: the locked discount
-- ============================================================================================

-- Below the price (a 100% discount cannot write its PURCHASE, see discount_below_full_price), never
-- negative, and 0 without a code.
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_discount_check" CHECK (
  "discountTiyin" >= 0 AND "discountTiyin" < "priceTiyin"
  AND ("discountCodeId" IS NOT NULL OR "discountTiyin" = 0)
) NOT VALID;
ALTER TABLE "Quote" VALIDATE CONSTRAINT "Quote_discount_check";

-- A quote with a discount code is bound to that code (review CR #3, SA M-1): the code is the quote
-- owner's, still unused and unexpired when the quote is made, and the discount is what the code
-- gives: 1 .. min(the code's cap, price x bps / 10000 rounded down). A code with 0 discount is
-- refused (the purchase would spend the code for nothing). The order then copies the quote's
-- discount exactly (Order_status_guard), so the order is bound to the code through its quote.
-- Only INSERT: Quote_immutable_guard refuses any later change of the code or the discount.
CREATE FUNCTION ggpin_quote_discount_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  code record;
BEGIN
  IF NEW."discountCodeId" IS NULL THEN
    RETURN NEW; -- Quote_discount_check keeps the discount at 0
  END IF;
  SELECT c."userId", c."usedOrderId", c."expiresAt", c."bps", c."maxDiscountTiyin" INTO code
  FROM public."DiscountCode" c WHERE c."id" = NEW."discountCodeId";
  IF NOT FOUND THEN
    RETURN NEW; -- a code that does not exist is the foreign key's business
  END IF;
  IF code."userId" <> NEW."userId" OR code."usedOrderId" IS NOT NULL
     OR code."expiresAt" <= timezone('UTC', clock_timestamp()) THEN
    RAISE EXCEPTION '% discountCodeId must be an unused, unexpired code of the quote''s own user', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."discountTiyin" < 1 OR NEW."discountTiyin" > LEAST(
       code."maxDiscountTiyin",
       floor(NEW."priceTiyin"::numeric * code."bps" / 10000)::bigint
     ) THEN
    RAISE EXCEPTION '% discountTiyin must be 1 .. min(the code''s maxDiscountTiyin, priceTiyin x bps / 10000 rounded down)', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Quote_discount_guard" BEFORE INSERT ON "Quote"
  FOR EACH ROW EXECUTE FUNCTION ggpin_quote_discount_guard();

-- The function of migration 10 (p5_orders_fulfillment_checks) word for word, plus the discountTiyin
-- line and the word "discount" in the message; the trigger "Quote_immutable_guard" keeps calling it.
CREATE OR REPLACE FUNCTION ggpin_quote_immutable_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."skuId" IS DISTINCT FROM OLD."skuId"
     OR NEW."productId" IS DISTINCT FROM OLD."productId"
     OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
     OR NEW."recipient" IS DISTINCT FROM OLD."recipient"
     OR NEW."providerRef" IS DISTINCT FROM OLD."providerRef"
     OR NEW."costCurrency" IS DISTINCT FROM OLD."costCurrency"
     OR NEW."costMinor" IS DISTINCT FROM OLD."costMinor"
     OR NEW."fxRateId" IS DISTINCT FROM OLD."fxRateId"
     OR NEW."costSnapshotId" IS DISTINCT FROM OLD."costSnapshotId"
     OR NEW."priceTiyin" IS DISTINCT FROM OLD."priceTiyin"
     OR NEW."maxCostMinor" IS DISTINCT FROM OLD."maxCostMinor"
     OR NEW."discountCodeId" IS DISTINCT FROM OLD."discountCodeId"
     OR NEW."discountTiyin" IS DISTINCT FROM OLD."discountTiyin"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" THEN
    RAISE EXCEPTION '% the quoted price, discount, cost, recipient, providerRef, expiry and createdAt are immutable', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt" THEN
    RAISE EXCEPTION '% usedAt is set once and cannot be cleared or changed', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF OLD."usedAt" IS NULL AND NEW."usedAt" IS NOT NULL AND timezone('UTC', clock_timestamp()) > NEW."expiresAt" THEN
    RAISE EXCEPTION '% an expired quote cannot be used', TG_TABLE_NAME USING ERRCODE = 'GG001';
  END IF;
  RETURN NEW;
END;
$$;

-- ============================================================================================
-- Order: the discount is the quote's, and a code is used by the order it discounts
-- ============================================================================================

-- The function of migration 10 word for word except the discount: the order carries exactly the
-- quote's discountTiyin (no longer "any amount when the quote has a code"), and a quote with a code
-- gives an order only to the code's own user (plan p5 R4-4). The trigger "Order_status_guard" keeps
-- calling it.
CREATE OR REPLACE FUNCTION ggpin_order_status_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  review_exit boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PAID' THEN
      RAISE EXCEPTION '% is created PAID, not %', TG_TABLE_NAME, NEW."status" USING ERRCODE = 'GG001';
    END IF;
    -- An order is born undelivered (Z1: deliveredAt is stamped only by the move to DELIVERED) and its
    -- creation time is the database's, like an attempt's and a transfer's (L8): the caller's is ignored.
    IF NEW."deliveredAt" IS NOT NULL THEN
      RAISE EXCEPTION '% is created without deliveredAt (it is set by the move to DELIVERED)', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    NEW."createdAt" := timezone('UTC', now());
    -- A quote that does not exist is the foreign key's business (it raises a clearer error).
    -- Every column the quote fixed must be the order's too (audit Z4): owner, product, sku, quantity,
    -- recipient, providerRef, price, cost, ceiling and FX snapshot, and since phase 10 the discount the
    -- quote locked (Quote.discountTiyin; 0 without a code, CHECK Quote_discount_check). A quote with a
    -- discount code gives an order only to the code's own user.
    IF EXISTS (SELECT 1 FROM public."Quote" q WHERE q."id" = NEW."quoteId") AND NOT EXISTS (
      SELECT 1 FROM public."Quote" q
      WHERE q."id" = NEW."quoteId"
        AND q."userId" = NEW."userId"
        AND q."productId" = NEW."productId"
        AND q."skuId" IS NOT DISTINCT FROM NEW."skuId"
        AND q."quantity" = NEW."quantity"
        AND q."recipient" = NEW."recipient"
        AND q."providerRef" IS NOT DISTINCT FROM NEW."providerRef"
        AND q."priceTiyin" = NEW."priceTiyin"
        AND q."costCurrency" = NEW."costCurrency"
        AND q."costMinor" = NEW."costMinor"
        AND q."maxCostMinor" = NEW."maxCostMinor"
        AND q."fxRateId" = NEW."fxRateId"
        AND q."discountTiyin" = NEW."discountTiyin"
        AND (q."discountCodeId" IS NULL OR EXISTS (
          SELECT 1 FROM public."DiscountCode" c
          WHERE c."id" = q."discountCodeId" AND c."userId" = NEW."userId"
        ))
    ) THEN
      RAISE EXCEPTION '% must equal its quote (user, product, sku, quantity, recipient, providerRef, price, cost, ceiling, fx rate, discount; a discount code of its own user)', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    -- Nor is an order created from a quote that has expired (audit R4-3), judged by the clock at the
    -- moment of the write like the quote's own usedAt guard (Y5). A backstop: the purchase path checks
    -- the expiry first and marks the quote used in the same transaction.
    IF EXISTS (
      SELECT 1 FROM public."Quote" q
      WHERE q."id" = NEW."quoteId" AND timezone('UTC', clock_timestamp()) > q."expiresAt"
    ) THEN
      RAISE EXCEPTION '% cannot be created from an expired quote', TG_TABLE_NAME USING ERRCODE = 'GG001';
    END IF;
    RETURN NEW;
  END IF;
  -- deliveredAt (audit Z1) is stamped once, by the move to DELIVERED below, and never changes:
  -- not on a DELIVERED order (it keeps its delivery time through a later refund), and not written on
  -- an order that is not DELIVERED.
  IF NOT (NEW."status" = 'DELIVERED' AND OLD."status" <> 'DELIVERED')
     AND NEW."deliveredAt" IS DISTINCT FROM OLD."deliveredAt" THEN
    RAISE EXCEPTION '% deliveredAt is set only by the move to DELIVERED and never changes', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."status" = OLD."status" THEN
    RETURN NEW;
  END IF;
  IF NOT ggpin_order_edge_allowed(OLD."status", NEW."status") THEN
    RAISE EXCEPTION '% status % -> % is not allowed', TG_TABLE_NAME, OLD."status", NEW."status"
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."status" IN ('FAILED', 'HELD', 'CANCELLED') OR (NEW."status" = 'REFUNDED' AND OLD."status" <> 'DELIVERED') THEN
    review_exit := (OLD."status" = 'NEEDS_REVIEW' AND NEW."status" = 'FAILED')
      OR (OLD."status" = 'FAILED' AND NEW."status" = 'REFUNDED');
    IF EXISTS (
      SELECT 1 FROM public."FulfillmentAttempt" a
      WHERE a."orderId" = NEW."id" AND a."status" IN ('SENDING', 'SENT', 'UNKNOWN', 'CONFIRMED')
    )
    OR EXISTS (
      SELECT 1 FROM public."TonTransfer" t JOIN public."FulfillmentAttempt" a ON a."id" = t."attemptId"
      WHERE a."orderId" = NEW."id" AND t."status" <> 'EXPIRED'
        AND NOT (review_exit AND t."status" IN ('ONCHAIN_FAILED', 'BOUNCED', 'CONSUMED_UNMATCHED'))
    ) THEN
      RAISE EXCEPTION '% % -> % is refused: a payout of the order may have gone out',
        TG_TABLE_NAME, OLD."status", NEW."status"
        USING ERRCODE = 'GG001';
    END IF;
  END IF;
  IF OLD."status" = 'DELIVERED' AND NEW."status" = 'REFUNDED' AND (
    EXISTS (
      SELECT 1 FROM public."FulfillmentAttempt" a
      WHERE a."orderId" = NEW."id" AND a."status" IN ('SENDING', 'SENT', 'UNKNOWN')
    )
    OR EXISTS (
      SELECT 1 FROM public."TonTransfer" t JOIN public."FulfillmentAttempt" a ON a."id" = t."attemptId"
      WHERE a."orderId" = NEW."id" AND t."status" IN ('SIGNED', 'BROADCAST', 'CONSUMED_UNMATCHED', 'BOUNCED')
    )
  ) THEN
    RAISE EXCEPTION '% DELIVERED -> REFUNDED is refused: a payout of the order is still unresolved or bounced',
      TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."status" = 'DELIVERED' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."FulfillmentAttempt" a WHERE a."orderId" = NEW."id" AND a."status" = 'CONFIRMED'
    )
    OR EXISTS (
      SELECT 1 FROM public."FulfillmentAttempt" a
      WHERE a."orderId" = NEW."id" AND a."status" IN ('SENDING', 'SENT', 'UNKNOWN')
    )
    OR EXISTS (
      SELECT 1 FROM public."TonTransfer" t JOIN public."FulfillmentAttempt" a ON a."id" = t."attemptId"
      WHERE a."orderId" = NEW."id" AND t."status" NOT IN ('CONFIRMED', 'EXPIRED', 'ONCHAIN_FAILED')
    ) THEN
      RAISE EXCEPTION '% % -> DELIVERED is refused: it needs a CONFIRMED attempt, no unresolved attempt and no live or bounced transfer',
        TG_TABLE_NAME, OLD."status"
        USING ERRCODE = 'GG001';
    END IF;
    NEW."deliveredAt" := timezone('UTC', now());
  END IF;
  RETURN NEW;
END;
$$;

-- An order made from a quote with a discount code marks that code used by itself in the same
-- transaction (DiscountCode.usedOrderId = the order). Deferred: the purchase writes the order first
-- and then the code (the foreign key needs the order).
CREATE FUNCTION ggpin_order_discount_code_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  code_id text;
BEGIN
  SELECT q."discountCodeId" INTO code_id FROM public."Quote" q WHERE q."id" = NEW."quoteId";
  IF code_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public."DiscountCode" c WHERE c."id" = code_id AND c."usedOrderId" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'Order % is created from a quote with a discount code but the code is not marked used by it (DiscountCode.usedOrderId)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Order_discount_code_check" AFTER INSERT ON "Order"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION ggpin_order_discount_code_check();

-- ============================================================================================
-- Discount tiers and codes
-- ============================================================================================

-- The cap is positive (a cap of 0 would take the coins and give no discount; owner decision
-- 2026-11-27); a code lives 1..365 days (shared `.min(1)`, review SA L-4).
ALTER TABLE "DiscountTier" ADD CONSTRAINT "DiscountTier_promo_check" CHECK (
  "maxDiscountTiyin" > 0 AND "validDays" BETWEEN 1 AND 365
);
ALTER TABLE "DiscountCode" ADD CONSTRAINT "DiscountCode_max_discount_check" CHECK (
  "maxDiscountTiyin" > 0
);
-- A tier gives 0.01% .. 5%: referral + cashback + the biggest tier stay within PROMO_TOTAL_MAX_BPS =
-- 500 (D-72 (10), @repo/shared promo-settings), so no single tier may pass it; 0 would sell a code
-- that discounts nothing. The older, wider CHECKs (DiscountTier_values_check, DiscountCode_bps_check
-- of discount_below_full_price) stay as they are; these are added next to them.
ALTER TABLE "DiscountTier" ADD CONSTRAINT "DiscountTier_bps_range_check" CHECK (
  "bps" BETWEEN 1 AND 500
);
ALTER TABLE "DiscountCode" ADD CONSTRAINT "DiscountCode_bps_range_check" CHECK (
  "bps" BETWEEN 1 AND 500
);

-- A code copies its tier (bps, cap) and is born unused. Afterwards only usedOrderId moves:
--   * NULL -> an order: a PAID order (the purchase marks the code in its own transaction) of the code
--     owner, made from a quote of this very code;
--   * an order -> NULL: only when that order is REFUNDED and was never DELIVERED (D-72 (8): an
--     automatic FAILED/CANCELLED refund gives the code back; an admin refund of a delivered order
--     does not). deliveredAt is stamped by the move to DELIVERED and never changes afterwards, also
--     through a refund (Order_status_guard, migration 10), so "deliveredAt IS NULL" means "never
--     delivered";
--   * an order -> another order: never.
-- A code is never deleted: its coins were spent (CoinEntry SPEND points at it).
CREATE FUNCTION ggpin_discount_code_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DiscountCode % is never deleted: coins were spent on it', OLD."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."usedOrderId" IS NOT NULL THEN
      RAISE EXCEPTION '% is created unused (usedOrderId is set by the order that uses it)', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    -- A tier that does not exist is the foreign key's business.
    IF EXISTS (SELECT 1 FROM public."DiscountTier" t WHERE t."id" = NEW."tierId") AND NOT EXISTS (
      SELECT 1 FROM public."DiscountTier" t
      WHERE t."id" = NEW."tierId" AND t."bps" = NEW."bps"
        AND t."maxDiscountTiyin" = NEW."maxDiscountTiyin"
    ) THEN
      RAISE EXCEPTION '% must copy its tier (bps, maxDiscountTiyin)', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    -- The validity is the tier's (review round 2, CR #3, SA R2-6): by the DB clock, in the future and
    -- at most validDays ahead, plus one minute for the caller's clock and the request time.
    IF EXISTS (
      SELECT 1 FROM public."DiscountTier" t
      WHERE t."id" = NEW."tierId" AND (
        NEW."expiresAt" <= timezone('UTC', clock_timestamp())
        OR NEW."expiresAt" > timezone('UTC', clock_timestamp())
             + make_interval(days => t."validDays") + interval '1 minute'
      )
    ) THEN
      RAISE EXCEPTION '% expiresAt must be in the future and at most the tier''s validDays ahead', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."userId" IS DISTINCT FROM OLD."userId"
     OR NEW."tierId" IS DISTINCT FROM OLD."tierId"
     OR NEW."bps" IS DISTINCT FROM OLD."bps"
     OR NEW."maxDiscountTiyin" IS DISTINCT FROM OLD."maxDiscountTiyin"
     OR NEW."code" IS DISTINCT FROM OLD."code"
     OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION '% the code (id, user, tier, bps, maxDiscountTiyin, code, expiresAt, createdAt) is immutable', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."usedOrderId" IS DISTINCT FROM OLD."usedOrderId" THEN
    IF OLD."usedOrderId" IS NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public."Order" o JOIN public."Quote" q ON q."id" = o."quoteId"
        WHERE o."id" = NEW."usedOrderId" AND o."status" = 'PAID' AND o."userId" = NEW."userId"
          AND q."discountCodeId" = NEW."id"
      ) THEN
        RAISE EXCEPTION '% usedOrderId must be a PAID order of the code owner made from a quote of this code', TG_TABLE_NAME
          USING ERRCODE = 'GG001';
      END IF;
    ELSIF NEW."usedOrderId" IS NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public."Order" o
        WHERE o."id" = OLD."usedOrderId" AND o."status" = 'REFUNDED' AND o."deliveredAt" IS NULL
      ) THEN
        RAISE EXCEPTION '% usedOrderId is given back only for a REFUNDED order that was never DELIVERED', TG_TABLE_NAME
          USING ERRCODE = 'GG001';
      END IF;
    ELSE
      RAISE EXCEPTION '% usedOrderId never moves from one order to another', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "DiscountCode_guard" BEFORE INSERT OR UPDATE OR DELETE ON "DiscountCode"
  FOR EACH ROW EXECUTE FUNCTION ggpin_discount_code_guard();

-- A code is bought: the same transaction spends the tier's price in coins, from the code owner,
-- referencing the code (CoinEntry SPEND, refType DISCOUNT_CODE, refId = the code, coins = -priceCoins).
CREATE FUNCTION ggpin_discount_code_spend_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."CoinEntry" e JOIN public."DiscountTier" t ON t."id" = NEW."tierId"
    WHERE e."refType" = 'DISCOUNT_CODE' AND e."refId" = NEW."id" AND e."kind" = 'SPEND'
      AND e."userId" = NEW."userId" AND e."coins" = -t."priceCoins"
  ) THEN
    RAISE EXCEPTION 'DiscountCode % is created without its coin SPEND (refType DISCOUNT_CODE, the tier price, its own user)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "DiscountCode_spend_check" AFTER INSERT ON "DiscountCode"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION ggpin_discount_code_spend_check();

-- ============================================================================================
-- OrderReward: an append-only decision with sane numbers
-- ============================================================================================

-- Rates within PROMO_RATE_MAX_BPS = 300 (D-72 (10): referral and cashback each at most 3%), the
-- skip reasons of plan §4 S3 (Q12) only.
ALTER TABLE "OrderReward" ADD CONSTRAINT "OrderReward_values_check" CHECK (
  "referralBps" BETWEEN 0 AND 300 AND "cashbackBps" BETWEEN 0 AND 300
  AND "referralTiyin" >= 0 AND "cashbackCoins" >= 0
  AND ("referrerId" IS NULL OR "referrerId" <> "buyerId")
  AND ("referrerId" IS NOT NULL OR "referralTiyin" = 0)
  AND ("skipReason" IS NULL OR "skipReason" IN (
    'NO_REFERRER', 'REFERRER_BLOCKED', 'DAILY_CAP', 'RATE_ZERO', 'SETTINGS_INVALID'
  ))
);

CREATE TRIGGER "OrderReward_append_only" BEFORE UPDATE OR DELETE ON "OrderReward"
  FOR EACH ROW EXECUTE FUNCTION ggpin_forbid_mutation();

-- ============================================================================================
-- User: the inviter is written once
-- ============================================================================================

-- bindReferrer sets it with a CAS (WHERE referredById IS NULL); afterwards it never changes or clears,
-- so a later "rebind" cannot move the referral income to somebody else (plan §6). The binding itself
-- happens only before the user's first order (review SA L-2): the API binds a brand-new user in the
-- sign-up transaction, so an inviter can never be attached to a buyer who already shops.
-- A user who already invited somebody is not bound either (review round 2, SA R2-4): that is how a
-- late binding would close a cycle (A invites B, then B becomes A's inviter). The inviter's row is
-- locked FOR SHARE, so two crossing bindings (A -> B and B -> A at once) serialise: the second one
-- waits, then sees the first one's invitee and is refused (or Postgres breaks the deadlock).
-- Residual (docs/03): a User INSERT that already carries referredById is not checked here.
CREATE FUNCTION ggpin_user_referrer_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD."referredById" IS NOT NULL AND NEW."referredById" IS DISTINCT FROM OLD."referredById" THEN
    RAISE EXCEPTION '% referredById is written once (NULL -> an inviter) and never changes', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF OLD."referredById" IS NULL AND NEW."referredById" IS NOT NULL THEN
    PERFORM 1 FROM public."User" u WHERE u."id" = NEW."referredById" FOR SHARE;
    IF EXISTS (SELECT 1 FROM public."Order" o WHERE o."userId" = NEW."id") THEN
      RAISE EXCEPTION '% referredById is bound only before the user''s first order', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    IF EXISTS (SELECT 1 FROM public."User" u WHERE u."referredById" = NEW."id") THEN
      RAISE EXCEPTION '% referredById is not bound for a user who already invited others', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_referrer_write_once" BEFORE UPDATE OF "referredById" ON "User"
  FOR EACH ROW EXECUTE FUNCTION ggpin_user_referrer_guard();

-- ============================================================================================
-- Bonus codes: a redemption and its reward exist only together
-- ============================================================================================

CREATE TRIGGER "BonusRedemption_append_only" BEFORE UPDATE OR DELETE ON "BonusRedemption"
  FOR EACH ROW EXECUTE FUNCTION ggpin_forbid_mutation();

-- The redemption time is the DB clock, never the caller's (review round 2, CR #2, SA R2-2): the
-- expiry check below compares it, so a back-dated createdAt cannot redeem an expired code. The same
-- pattern as Order.deliveredAt (migration 10), with clock_timestamp() like the other promo time checks
-- (review round 3, CR #3, SA R3-1).
CREATE FUNCTION ggpin_bonus_redemption_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW."createdAt" := timezone('UTC', clock_timestamp());
  RETURN NEW;
END;
$$;

CREATE TRIGGER "BonusRedemption_stamp" BEFORE INSERT ON "BonusRedemption"
  FOR EACH ROW EXECUTE FUNCTION ggpin_bonus_redemption_stamp();

-- Against a typing slip of the owner (review SA M-2): D-72 names no upper bound, so 1 mln so'm per
-- use, and the same value in coins (1 coin = 100 so'm, D-72 (4)): 10 000. hint is the last 2
-- characters of the code (docs/09 "Bonus kodlar"); label is a short internal name (1..100).
ALTER TABLE "BonusCode" ADD CONSTRAINT "BonusCode_promo_check" CHECK (
  ("rewardTiyin" IS NULL OR "rewardTiyin" <= 100000000)
  AND ("rewardCoins" IS NULL OR "rewardCoins" <= 10000)
  AND char_length("hint") = 2
  AND char_length("label") BETWEEN 1 AND 100 AND btrim("label") <> ''
);

-- What a code gives and who made it never changes after creation (a redemption already paid out
-- the old value), usedCount only grows, and a code is never deleted (redemptions point at it).
-- maxUses, expiresAt, isActive, label and requiresPurchase stay editable by the owner (docs/09).
CREATE FUNCTION ggpin_bonus_code_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'BonusCode % is never deleted (deactivate it instead)', OLD."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."codeHash" IS DISTINCT FROM OLD."codeHash"
     OR NEW."hint" IS DISTINCT FROM OLD."hint"
     OR NEW."rewardType" IS DISTINCT FROM OLD."rewardType"
     OR NEW."rewardTiyin" IS DISTINCT FROM OLD."rewardTiyin"
     OR NEW."rewardCoins" IS DISTINCT FROM OLD."rewardCoins"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION '% the code (id, codeHash, hint, reward, createdById, createdAt) is immutable', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  IF NEW."usedCount" < OLD."usedCount" THEN
    RAISE EXCEPTION '% usedCount never decreases', TG_TABLE_NAME USING ERRCODE = 'GG001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "BonusCode_guard" BEFORE UPDATE OR DELETE ON "BonusCode"
  FOR EACH ROW EXECUTE FUNCTION ggpin_bonus_code_guard();

-- usedCount counts redemptions exactly: at COMMIT the code's redemptions equal its usedCount.
-- Checked from both sides (a redemption insert, and a code insert or usedCount update), so neither a
-- redemption without the increment, nor an increment without a redemption, nor a code born with a
-- usedCount commits. Read at COMMIT, the current
-- row (not NEW: one transaction may update twice). Races (READ COMMITTED, the default): the redeem
-- transaction increments usedCount with an UPDATE that row-locks the code, so a second redeem of the
-- same code waits for the first COMMIT and then sees its redemption and its count; each COMMIT
-- therefore sees count = usedCount. The redeem service must use READ COMMITTED (a REPEATABLE READ
-- snapshot would miss the other redemption and fail closed, not open).
CREATE FUNCTION ggpin_bonus_code_count_matches(code_id text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT (SELECT count(*) FROM public."BonusRedemption" r WHERE r."codeId" = code_id)
       = (SELECT b."usedCount" FROM public."BonusCode" b WHERE b."id" = code_id);
$$;

CREATE FUNCTION ggpin_bonus_code_used_count_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT ggpin_bonus_code_count_matches(NEW."id") THEN
    RAISE EXCEPTION 'BonusCode % usedCount does not equal its redemptions (one redemption per use)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "BonusCode_used_count_check" AFTER INSERT OR UPDATE OF "usedCount" ON "BonusCode"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION ggpin_bonus_code_used_count_check();

-- A redemption commits with the reward of its code, to its own user, referencing the redemption:
-- WALLET_TIYIN -> LedgerEntry(BONUS_CODE, BONUS/<id>, rewardTiyin); COINS -> CoinEntry(EARN,
-- BONUS/<id>, rewardCoins). The code was active and unexpired when the redemption was made, and the
-- code's usedCount counts it (review CR #2, SA M-2). A code with requiresPurchase is redeemed only by a
-- user with a delivered purchase (D-72 (9) "at least 1 delivered purchase"; review round 2, SA R2-3).
-- A delivered purchase is an order with deliveredAt that is not REFUNDED (review round 3, CR #2, main
-- session): a fully refunded order is no purchase; after a partial refund the order stays DELIVERED
-- (p9 S10 Q1=B) and counts.
CREATE FUNCTION ggpin_bonus_redemption_reward_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."BonusCode" b
    WHERE b."id" = NEW."codeId" AND b."isActive"
      AND (b."expiresAt" IS NULL OR b."expiresAt" > NEW."createdAt")
  ) THEN
    RAISE EXCEPTION 'BonusRedemption % is for a code that is inactive or expired', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF EXISTS (SELECT 1 FROM public."BonusCode" b WHERE b."id" = NEW."codeId" AND b."requiresPurchase")
     AND NOT EXISTS (
       SELECT 1 FROM public."Order" o WHERE o."userId" = NEW."userId"
         AND o."deliveredAt" IS NOT NULL AND o."status" <> 'REFUNDED'
     ) THEN
    RAISE EXCEPTION 'BonusRedemption % needs a delivered purchase of its user (requiresPurchase)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF NOT ggpin_bonus_code_count_matches(NEW."codeId") THEN
    RAISE EXCEPTION 'BonusRedemption % is not counted by its code (usedCount must equal the redemptions)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."BonusCode" b
    WHERE b."id" = NEW."codeId" AND (
      (b."rewardType" = 'WALLET_TIYIN' AND EXISTS (
        SELECT 1 FROM public."LedgerEntry" l
        WHERE l."refType" = 'BONUS' AND l."refId" = NEW."id" AND l."kind" = 'BONUS_CODE'
          AND l."userId" = NEW."userId" AND l."amountTiyin" = b."rewardTiyin"
      ))
      OR (b."rewardType" = 'COINS' AND EXISTS (
        SELECT 1 FROM public."CoinEntry" e
        WHERE e."refType" = 'BONUS' AND e."refId" = NEW."id" AND e."kind" = 'EARN'
          AND e."userId" = NEW."userId" AND e."coins" = b."rewardCoins"
      ))
    )
  ) THEN
    RAISE EXCEPTION 'BonusRedemption % is created without the reward of its code (refType BONUS, its own user, the code''s amount)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "BonusRedemption_reward_check" AFTER INSERT ON "BonusRedemption"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION ggpin_bonus_redemption_reward_check();

-- And the other way round: so'm credited as BONUS_CODE is always the reward of a redemption of the
-- entry's own user, for a so'm code, for exactly its amount (like LedgerEntry_purchase_order_check).
CREATE FUNCTION ggpin_ledger_bonus_code_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."refType" IS DISTINCT FROM 'BONUS' OR NOT EXISTS (
    SELECT 1 FROM public."BonusRedemption" r JOIN public."BonusCode" b ON b."id" = r."codeId"
    WHERE r."id" = NEW."refId" AND r."userId" = NEW."userId"
      AND b."rewardType" = 'WALLET_TIYIN' AND b."rewardTiyin" = NEW."amountTiyin"
  ) THEN
    RAISE EXCEPTION 'LedgerEntry % is a BONUS_CODE credit that is not the reward of a redemption of its own user (refType BONUS, refId the redemption, the code''s amount)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "LedgerEntry_bonus_code_check" AFTER INSERT ON "LedgerEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind"::text = 'BONUS_CODE')
  EXECUTE FUNCTION ggpin_ledger_bonus_code_check();

-- ============================================================================================
-- Coins: every entry names what caused it (review CR #1, SA L-1)
-- ============================================================================================

-- kind -> refType, as docs/03 lists them: EARN = cashback ORDER/<orderId> or bonus code
-- BONUS/<redemptionId>; SPEND = DISCOUNT_CODE/<codeId>; REVERSAL = ORDER/<orderId> (full refund) or
-- ADMIN_ACTION/<AuditLog.id> (partial); ADJUSTMENT = ADMIN_ACTION. EXPIRE is refused for now (owner
-- decision 2026-11-27): coins do not expire (D-72 (4)) and nothing writes it; a later expiry brings
-- its refType and replaces this CHECK in its own migration.
ALTER TABLE "CoinEntry" ADD CONSTRAINT "CoinEntry_ref_type_check" CHECK (
  CASE "kind"::text
    WHEN 'EARN' THEN "refType" IN ('ORDER', 'BONUS')
    WHEN 'SPEND' THEN "refType" = 'DISCOUNT_CODE'
    WHEN 'REVERSAL' THEN "refType" IN ('ORDER', 'ADMIN_ACTION')
    WHEN 'ADJUSTMENT' THEN "refType" = 'ADMIN_ACTION'
    ELSE false
  END
) NOT VALID;
ALTER TABLE "CoinEntry" VALIDATE CONSTRAINT "CoinEntry_ref_type_check";

-- A reversal takes coins back (review round 2, SA R2-1): the cashback of a refunded order, in full or
-- in part. The old CoinEntry_coins_sign_check (domain_guardrails) also let a REVERSAL be positive, for
-- an undone SPEND; nothing undoes a SPEND (D-72 (8) gives the code back, not the coins).
ALTER TABLE "CoinEntry" ADD CONSTRAINT "CoinEntry_reversal_sign_check" CHECK (
  "kind"::text <> 'REVERSAL' OR "coins" < 0
) NOT VALID;
ALTER TABLE "CoinEntry" VALIDATE CONSTRAINT "CoinEntry_reversal_sign_check";

-- The other way round from BonusRedemption_reward_check and DiscountCode_spend_check: a coin EARN of a
-- bonus code is the reward of a COINS redemption of the entry's own user, for exactly its coins; a
-- SPEND is the price of a discount code of the entry's own user. EARN/ORDER (cashback) is checked in
-- S3 together with OrderReward. Two triggers, each with its own WHEN (review round 2, CR #1, SA R2-5):
-- a cashback EARN/ORDER fires neither, so the fulfillment role (p11) never needs to read the promo
-- tables. A WHEN clause is evaluated before the function runs; an IF inside one function is not
-- enough, because a plpgsql IF is one query and Postgres checks the rights on every table it names.
CREATE FUNCTION ggpin_coin_entry_bonus_earn_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."BonusRedemption" r JOIN public."BonusCode" b ON b."id" = r."codeId"
    WHERE r."id" = NEW."refId" AND r."userId" = NEW."userId"
      AND b."rewardType" = 'COINS' AND b."rewardCoins" = NEW."coins"
  ) THEN
    RAISE EXCEPTION 'CoinEntry % is a BONUS EARN that is not the reward of a coin redemption of its own user', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "CoinEntry_bonus_earn_check" AFTER INSERT ON "CoinEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind"::text = 'EARN' AND NEW."refType" = 'BONUS')
  EXECUTE FUNCTION ggpin_coin_entry_bonus_earn_check();

CREATE FUNCTION ggpin_coin_entry_spend_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."DiscountCode" c JOIN public."DiscountTier" t ON t."id" = c."tierId"
    WHERE c."id" = NEW."refId" AND c."userId" = NEW."userId" AND NEW."coins" = -t."priceCoins"
  ) THEN
    RAISE EXCEPTION 'CoinEntry % is a SPEND that is not the price of a discount code of its own user', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "CoinEntry_spend_check" AFTER INSERT ON "CoinEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind"::text = 'SPEND')
  EXECUTE FUNCTION ggpin_coin_entry_spend_check();

-- ============================================================================================
-- Broadcast: a known status, an https button
-- ============================================================================================

ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_status_check" CHECK (
  "status" IN ('DRAFT', 'SENDING', 'DONE', 'CANCELLED')
);
-- docs/09 "Rassilka": the button is a text and an https link (review SA I-3).
ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_button_url_check" CHECK (
  "buttonUrl" IS NULL OR "buttonUrl" ~ '^https://'
);

-- ============================================================================================
-- Promo settings (D-72 (3), (4)): the shape of PromoSettingsSchema (@repo/shared) — bps as JSON
-- numbers, tiyin as JSON strings. A db e2e test runs this block and parses the rows with the schema.
-- ============================================================================================

-- BEGIN promo settings
INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES
  ('REFERRAL_BPS', '100'::jsonb, CURRENT_TIMESTAMP),
  ('CASHBACK_BPS', '50'::jsonb, CURRENT_TIMESTAMP),
  ('COIN_UNIT_TIYIN', '"10000"'::jsonb, CURRENT_TIMESTAMP),
  ('REFERRAL_DAILY_CAP_TIYIN', '"10000000"'::jsonb, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
-- END promo settings
