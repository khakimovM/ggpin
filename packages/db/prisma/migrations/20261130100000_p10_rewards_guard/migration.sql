-- Migration p10_rewards_guard (phase 10 S3, D-72 (6)): the delivery rewards are written with the
-- delivery. Additive: four new functions, four new deferred constraint triggers, one new column
-- OrderReward."coinUnitTiyin" (NOT NULL without a default: no OrderReward row exists anywhere yet,
-- S3 is the first writer), its CHECK, one new index, and OrderReward_values_check re-created with
-- one more skip reason (BUYER_BLOCKED; the old list is a subset, so no row it accepted is refused).
-- No other table, column, row or existing function is changed. Every guard raises GG001 with a
-- message that names the broken rule (docs/03) and pins its search_path (audit N5).
--
-- This is the guard the owner approved for S2 ("Order.status -> DELIVERED => an OrderReward in the
-- same transaction whose amounts equal the LedgerEntry / CoinEntry rows"); deviation 2026-11-27
-- (variant A) moved it here, next to the applyTransition hook that writes OrderReward, because in
-- S2 alone it would have refused every existing delivery path.
--
-- Timestamp 20261130100000: after p10_promo (20261127...), p11_ledger_links (20261128100000) and the
-- phase 9 S10 migrations (20261129100000, 20261129100100), so it is the last one whichever branch
-- merges first; it reads nothing those add.
--
-- Tables the guards read (p11 roles: the fulfillment and api roles need SELECT on them): "Order",
-- "User" (referredById), "OrderReward", "LedgerEntry", "CoinEntry". Nothing else: no promo table
-- (DiscountCode, BonusCode, Setting...) is read here.
--
-- Existing rows: the triggers fire only on new writes. DELIVERED orders from before this
-- migration have no OrderReward and keep none (no back-fill: their rewards were never promised).

-- ============================================================================================
-- OrderReward: the coin unit snapshot, the reconciler's page index, BUYER_BLOCKED
-- ============================================================================================

-- The COIN_UNIT_TIYIN the delivery converted cashback with (review CR #12, owner 2026-11-30): a
-- reversal on a later admin refund and the guard below read it here, never today's setting.
-- The range mirrors COIN_UNIT_MIN_TIYIN / COIN_UNIT_MAX_TIYIN of packages/shared/src/promo/
-- promo-settings.ts (security review N-1): change both together. The SETTINGS_INVALID path writes
-- PROMO_SETTINGS_DEFAULT.coinUnitTiyin (10 000), inside the range.
ALTER TABLE "OrderReward" ADD COLUMN "coinUnitTiyin" BIGINT NOT NULL;
ALTER TABLE "OrderReward" ADD CONSTRAINT "OrderReward_coin_unit_check"
  CHECK ("coinUnitTiyin" BETWEEN 1000 AND 1000000);

-- The reward step of the order reconciler pages the decisions by (createdAt, id) (fulfillment
-- review M-1); schema.prisma @@index([createdAt, id]).
CREATE INDEX "OrderReward_createdAt_id_idx" ON "OrderReward"("createdAt", "id");

-- p10_promo_checks' CHECK with BUYER_BLOCKED added (owner 2026-11-30, SA L-4: a buyer blocked or
-- purchase-frozen at delivery earns nobody anything), and such a decision grants nothing. Also
-- (security review I-2): every skip reason is the reason the inviter got no bonus, so a decision
-- with one has referralTiyin = 0 (grantDeliveryRewards writes 0n on every path that sets one), and
-- SETTINGS_INVALID converted nothing, so it has no coins either. The other reasons say nothing
-- about the cashback: NO_REFERRER etc. still earn the buyer coins.
ALTER TABLE "OrderReward" DROP CONSTRAINT "OrderReward_values_check";
ALTER TABLE "OrderReward" ADD CONSTRAINT "OrderReward_values_check" CHECK (
  "referralBps" BETWEEN 0 AND 300 AND "cashbackBps" BETWEEN 0 AND 300
  AND "referralTiyin" >= 0 AND "cashbackCoins" >= 0
  AND ("referrerId" IS NULL OR "referrerId" <> "buyerId")
  AND ("referrerId" IS NOT NULL OR "referralTiyin" = 0)
  AND ("skipReason" IS NULL OR "skipReason" IN (
    'NO_REFERRER', 'REFERRER_BLOCKED', 'DAILY_CAP', 'RATE_ZERO', 'SETTINGS_INVALID', 'BUYER_BLOCKED'
  ))
  AND ("skipReason" IS DISTINCT FROM 'BUYER_BLOCKED' OR ("referralTiyin" = 0 AND "cashbackCoins" = 0))
  AND ("skipReason" IS NULL OR "referralTiyin" = 0)
  AND ("skipReason" IS DISTINCT FROM 'SETTINGS_INVALID' OR "cashbackCoins" = 0)
);

-- ============================================================================================
-- Order -> DELIVERED needs its decision, and the decision equals the entries
-- ============================================================================================

-- At COMMIT of the transaction that moved the order to DELIVERED:
-- - an OrderReward of the order exists, for the order's own user;
-- - its inviter, if it names one, is the buyer's inviter (User.referredById, written once);
-- - its bonus is at most referralBps of what was paid (price - discount), floor;
-- - its coins are at most floor(floor(paid x cashbackBps / 10000) / coinUnitTiyin), which equals the
--   shared cashbackCoins (floor(paid x bps / (10000 x unit)): nested floors of positive divisors);
-- - referralTiyin > 0 <=> one LedgerEntry(REFERRAL_BONUS, REFERRAL/<orderId>) of exactly that amount
--   for that inviter; cashbackCoins > 0 <=> one CoinEntry(EARN, ORDER/<orderId>) of exactly those coins
--   for the buyer. A 0 in the decision means no entry at all.
CREATE FUNCTION ggpin_order_delivered_reward_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r public."OrderReward"%ROWTYPE;
  inviter text;
BEGIN
  SELECT * INTO r FROM public."OrderReward" WHERE "orderId" = NEW."id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % became DELIVERED without its OrderReward (delivery rewards are decided in the same transaction)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF r."buyerId" <> NEW."userId" THEN
    RAISE EXCEPTION 'OrderReward of order % names another buyer than the order''s own user', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  SELECT u."referredById" INTO inviter FROM public."User" u WHERE u."id" = NEW."userId";
  IF r."referrerId" IS NOT NULL AND r."referrerId" IS DISTINCT FROM inviter THEN
    RAISE EXCEPTION 'OrderReward of order % names an inviter that is not the buyer''s inviter', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF r."referralTiyin" > (NEW."priceTiyin" - NEW."discountTiyin") * r."referralBps" / 10000 THEN
    RAISE EXCEPTION 'OrderReward of order % grants more than referralBps of what was paid', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF r."cashbackCoins" > (NEW."priceTiyin" - NEW."discountTiyin") * r."cashbackBps" / 10000 / r."coinUnitTiyin" THEN
    RAISE EXCEPTION 'OrderReward of order % grants more cashback coins than cashbackBps of what was paid in its coin unit', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF r."referralTiyin" > 0 THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."LedgerEntry" e
      WHERE e."refType" = 'REFERRAL' AND e."refId" = NEW."id" AND e."kind" = 'REFERRAL_BONUS'
        AND e."userId" = r."referrerId" AND e."amountTiyin" = r."referralTiyin"
    ) THEN
      RAISE EXCEPTION 'Order % is DELIVERED but its REFERRAL_BONUS entry does not equal OrderReward.referralTiyin for the inviter', NEW."id"
        USING ERRCODE = 'GG001';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM public."LedgerEntry" e
    WHERE e."refType" = 'REFERRAL' AND e."refId" = NEW."id" AND e."kind" = 'REFERRAL_BONUS'
  ) THEN
    RAISE EXCEPTION 'Order % has a REFERRAL_BONUS entry although its OrderReward grants none', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  IF r."cashbackCoins" > 0 THEN
    IF NOT EXISTS (
      SELECT 1 FROM public."CoinEntry" c
      WHERE c."refType" = 'ORDER' AND c."refId" = NEW."id" AND c."kind" = 'EARN'
        AND c."userId" = NEW."userId" AND c."coins" = r."cashbackCoins"
    ) THEN
      RAISE EXCEPTION 'Order % is DELIVERED but its cashback EARN entry does not equal OrderReward.cashbackCoins for the buyer', NEW."id"
        USING ERRCODE = 'GG001';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM public."CoinEntry" c
    WHERE c."refType" = 'ORDER' AND c."refId" = NEW."id" AND c."kind" = 'EARN'
  ) THEN
    RAISE EXCEPTION 'Order % has a cashback EARN entry although its OrderReward grants none', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Order_delivered_reward_check" AFTER UPDATE OF "status" ON "Order"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'DELIVERED' AND OLD."status" IS DISTINCT FROM NEW."status")
  EXECUTE FUNCTION ggpin_order_delivered_reward_check();

-- ============================================================================================
-- The other way round: no reward without a delivered order and its decision
-- ============================================================================================

-- An OrderReward is the decision of a delivered order of its own buyer, written by the very
-- transaction that delivered it. `deliveredAt` (stamped by Order_status_guard on the move to
-- DELIVERED with timezone('UTC', now()) into a timestamp(3) column, never changed afterwards)
-- rather than the status, so a refund later in the same transaction does not matter; and it must
-- equal THIS transaction's now() at the same precision (security review M-1), so no later
-- transaction can add a decision (and with it a bonus or coins) to an order delivered before.
-- now() is the transaction's start, the same at COMMIT as when the status guard ran.
CREATE FUNCTION ggpin_order_reward_delivered_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."Order" o
    WHERE o."id" = NEW."orderId" AND o."userId" = NEW."buyerId" AND o."deliveredAt" IS NOT NULL
      AND o."deliveredAt" = timezone('UTC', now())::timestamp(3)
  ) THEN
    RAISE EXCEPTION 'OrderReward % is not the decision of an order its buyer got delivered in this transaction', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "OrderReward_delivered_check" AFTER INSERT ON "OrderReward"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION ggpin_order_reward_delivered_check();

-- A REFERRAL_BONUS entry is the bonus an OrderReward decided: REFERRAL/<orderId>, the decision's
-- inviter, its exact amount. Nothing else may credit a referral bonus (no hand-written one: an admin
-- correction is an ADJUSTMENT with its audit row).
CREATE FUNCTION ggpin_ledger_referral_bonus_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."refType" <> 'REFERRAL' OR NOT EXISTS (
    SELECT 1 FROM public."OrderReward" r
    WHERE r."orderId" = NEW."refId" AND r."referrerId" = NEW."userId"
      AND r."referralTiyin" = NEW."amountTiyin"
  ) THEN
    RAISE EXCEPTION 'LedgerEntry % is a REFERRAL_BONUS that is not the bonus an OrderReward decided (REFERRAL/<orderId>, its inviter, its amount)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "LedgerEntry_referral_bonus_check" AFTER INSERT ON "LedgerEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind"::text = 'REFERRAL_BONUS')
  EXECUTE FUNCTION ggpin_ledger_referral_bonus_check();

-- A cashback EARN (refType ORDER; the bonus-code EARN/BONUS has its own guard in p10_promo_checks) is
-- the cashback an OrderReward decided: the buyer, exactly its coins. Its own WHEN, so a bonus-code
-- EARN or a SPEND never reads OrderReward (review round 2 rule: one trigger per refType).
CREATE FUNCTION ggpin_coin_entry_cashback_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."OrderReward" r
    WHERE r."orderId" = NEW."refId" AND r."buyerId" = NEW."userId"
      AND r."cashbackCoins" = NEW."coins"
  ) THEN
    RAISE EXCEPTION 'CoinEntry % is a cashback EARN that is not the cashback an OrderReward decided (its buyer, its coins)', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "CoinEntry_cashback_check" AFTER INSERT ON "CoinEntry"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."kind"::text = 'EARN' AND NEW."refType" = 'ORDER')
  EXECUTE FUNCTION ggpin_coin_entry_cashback_check();
