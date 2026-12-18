-- ggpin runtime privileges (P11-S6, F-6): every table / column / sequence grant of the three
-- runtime roles and the row-level security of LedgerEntry, AuditLog, Payment, FulfillmentAttempt,
-- CoinEntry and FxRate.
-- PRODUCTION ONLY.
--
-- Applied by ggpin_owner (the owner of every table) in the one-shot migrate container, right after
-- `prisma migrate deploy` (apps/worker/Dockerfile, stage `migrate`):
--   prisma migrate deploy && prisma db execute --file /app/deploy/postgres/grants.sql
-- `prisma db execute` sends this file as ONE script, so no psql meta-command may appear here.
-- Idempotent and declarative: everything is revoked first, then granted from this file only, in one
-- transaction (a failure changes nothing). No ALTER DEFAULT PRIVILEGES on purpose: a new table gets
-- NO runtime access until a line here decides it, and the guard below fails the migrate step for a
-- table this file does not know (verify-roles.sql holds the second, independent copy of the matrix).
--
-- Roles (roles.sql): ggpin_api = api container + ops CLI; ggpin_fulfillment = worker,
-- WORKER_ROLE=fulfillment; ggpin_bankfeed = worker, WORKER_ROLE=bankfeed.
-- Evidence for every line (file:line, trigger functions): plan p11-s6 §2 / c-matrix.md.
--
-- Two PostgreSQL rules shape the matrix:
-- * SELECT ... FOR UPDATE / FOR SHARE needs UPDATE on at least one column of the locked table
--   (docs/16 sql-select "The Locking Clause"), also when the lock is taken inside a trigger.
-- * Trigger functions are SECURITY INVOKER: the role whose INSERT/UPDATE fires a trigger needs
--   SELECT on every table the function reads (and UPDATE where it locks FOR SHARE).
-- Foreign-key checks run as the table owner and need no grant.

BEGIN;
-- Fail fast instead of queueing every application query behind an ACCESS EXCLUSIVE lock (ENABLE
-- ROW LEVEL SECURITY / CREATE POLICY) while the running app holds row locks; rerun the migrate.
SET LOCAL lock_timeout = '5s';
-- Take the three RLS tables first, in the order the application writes them (code review n3, #2):
-- Payment (matcher / review credit / reversal) -> LedgerEntry -> AuditLog. An application
-- transaction that already holds a later one and waits for an earlier one can still deadlock with
-- this script: the same order does not guarantee anything, it only makes that less likely. On a
-- deadlock or the lock_timeout below the whole script rolls back and the migrate step is rerun
-- (S6-F runbook).
-- FulfillmentAttempt (restore delivery, owner 2026-12-04) is written before the ledger and the audit row.
-- CoinEntry (phase 10, D-79) is written after the ledger entry of the same delivery.
-- FxRate (security audit M-1, K1) comes first: an order insert holds its rate row (foreign key)
-- before the ledger entry, and `fx:set` writes the rate before its audit row.
LOCK TABLE "FxRate", "Payment", "FulfillmentAttempt", "LedgerEntry", "CoinEntry", "AuditLog"
  IN ACCESS EXCLUSIVE MODE;

-- ---- Guard ---------------------------------------------------------------------------------------
DO $guard$
DECLARE
  known_tables CONSTANT text[] := ARRAY[
    '_prisma_migrations', 'AdminSession', 'AdminUser', 'AuditLog', 'BankFeedAccount',
    'BankFeedAuthorization', 'BankFeedCursor', 'BankMessage', 'BankMessageOutcome',
    'BankMessageText', 'Banner', 'BonusCode', 'BonusRedemption', 'Broadcast', 'Category', 'CoinEntry',
    'CostSnapshot', 'DiscountCode', 'DiscountTier', 'FragmentSession', 'FulfillmentAttempt',
    'FxJumpLimit', 'FxRate', 'LedgerEntry', 'LoginRequest', 'MediaAsset', 'Order', 'OrderEvent',
    'OrderReward', 'Payment',
    'PaymentIntent', 'PaymentReview', 'Product', 'ProductRoute', 'Quote', 'Setting', 'Sku',
    'SupplierCredential', 'SupplierCredentialCheck',
    'TonTransfer', 'TopupCard', 'User', 'Voucher', 'Wallet', 'WalletSnapshot', 'WebSession'];
  known_sequences CONSTANT text[] := ARRAY['Order_number_seq'];
  problem text;
BEGIN
  IF current_user <> 'ggpin_owner' THEN
    RAISE EXCEPTION 'grants.sql must run as ggpin_owner (the table owner), not %', current_user;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_db_role_setting s
    JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
    WHERE s.setrole = 0 AND d.datname = current_database() AND 'ggpin.env=dev' = ANY (s.setconfig)
  ) THEN
    RAISE EXCEPTION 'database % carries the dev marker: grants.sql is for production only',
      current_database();
  END IF;

  -- A relation nobody decided about: add its grants below AND to verify-roles.sql.
  SELECT string_agg(format('%s (relkind %s)', c.relname, c.relkind), ', ' ORDER BY c.relname)
    INTO problem
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND ((c.relkind IN ('r', 'p', 'v', 'm', 'f') AND c.relname <> ALL (known_tables))
      OR (c.relkind = 'S' AND c.relname <> ALL (known_sequences)));
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'grants.sql has no privilege decision for: %', problem;
  END IF;

  SELECT string_agg(k, ', ') INTO problem
  FROM unnest(known_tables || known_sequences) AS k
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = k);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'grants.sql names relations that do not exist (update it): %', problem;
  END IF;

  -- GRANT by a non-owner only warns ("no privileges were granted"); refuse instead.
  SELECT string_agg(c.relname, ', ') INTO problem
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    AND c.relowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'ggpin_owner');
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'relations not owned by ggpin_owner: %', problem;
  END IF;
END
$guard$;

-- ---- Start from nothing -------------------------------------------------------------------------
-- Revoking a table privilege also revokes the same privilege on each of its columns.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, ggpin_api, ggpin_fulfillment, ggpin_bankfeed;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, ggpin_api, ggpin_fulfillment, ggpin_bankfeed;

-- ---- ggpin_api ----------------------------------------------------------------------------------
-- Users, sessions, catalog reads, quotes, orders, top-up intents, the admin review/refund/credit
-- paths and the notify renderer. Never: FragmentSession, the bank-feed account/cursor tables,
-- BankMessageOutcome (nothing in apps/api reads them).
GRANT SELECT, INSERT, UPDATE ON "User", "Quote", "Order", "PaymentIntent", "Payment", "TopupCard",
  "WebSession", "LoginRequest" TO ggpin_api;
-- LoginRequest rows are the one auth record the api deletes: dead admin login links and codes a day
-- after they expired (K15, docs/10; deleteExpiredBefore in admin-login-request.repository.ts). The
-- statement keeps USED and DENIED rows; the sessions themselves and AuditLog have no DELETE.
GRANT DELETE ON "LoginRequest" TO ggpin_api;
GRANT SELECT, INSERT ON "FxRate", "OrderEvent", "LedgerEntry", "AuditLog" TO ggpin_api;
-- The owner's 24 h jump limit of the live TON rate (admin panel): append-only, 500..3000 bps by
-- its CHECK, one row per audit row by its foreign key. It is not in "Setting", which the api only
-- reads.
GRANT SELECT, INSERT ON "FxJumpLimit" TO ggpin_api;
-- Supplier API keys (D-120): the panel appends a chain row (a sealed key it cannot open, or a
-- revoke) and reads the worker's checks. Never UPDATE / DELETE (triggers refuse them too).
GRANT SELECT, INSERT ON "SupplierCredential" TO ggpin_api;
GRANT SELECT ON "SupplierCredentialCheck" TO ggpin_api;
GRANT SELECT, UPDATE ON "FulfillmentAttempt", "PaymentReview" TO ggpin_api;
-- The restore delivery of the ops CLI (order:deliver-after-restore, owner 2026-12-04, review B1)
-- re-creates ONE confirmed attempt of adapter RESTORE_EVIDENCE: the row-level policy below lets the
-- api insert that adapter only (the migration restore_quarantine binds it to the owner's audit row).
GRANT INSERT ON "FulfillmentAttempt" TO ggpin_api;
GRANT SELECT ON "Category", "Product", "Sku", "Voucher", "CostSnapshot", "TonTransfer",
  "WalletSnapshot", "BankMessage", "BankMessageText", "ProductRoute" TO ggpin_api;
-- Voucher (D-115): the api opens a bought gift-card code for the owner of its order, stamps
-- "revealedAt" once, and an admin marks a bad code INVALID. Never INSERT (only the worker buys),
-- never the code, its hash, its key version or its links (ggpin_voucher_guard refuses them too).
GRANT UPDATE ("status", "revealedAt", "updatedAt") ON "Voucher" TO ggpin_api;
-- Wallet: created with the user; locked FOR UPDATE by lockWallet (UPDATE on one harmless column).
GRANT SELECT, INSERT ON "Wallet" TO ggpin_api;
GRANT UPDATE ("createdAt") ON "Wallet" TO ggpin_api;
-- Admin catalog (p9 S8a, admin-catalog-write.*.ts): only the fields the panel edits (categoryFields,
-- productFields, skuFields, routeFields) + Prisma's @updatedAt, never id / slug / keys / adapter /
-- deliveryType / inputSchema / isAuto / allowCustomQty / minQty / maxQty; they also carry the FOR NO
-- KEY UPDATE locks. A new package (createSku) is a whole row.
GRANT UPDATE ("nameUz", "nameRu", "sort", "updatedAt") ON "Category" TO ggpin_api;
GRANT UPDATE ("nameUz", "nameRu", "descriptionUz", "descriptionRu", "helpUz", "helpRu",
  "regionBadge", "imageUrl", "isActive", "isFeatured", "sort", "updatedAt") ON "Product" TO ggpin_api;
GRANT INSERT ON "Sku" TO ggpin_api;
GRANT UPDATE ("tab", "labelUz", "labelRu", "quantity", "supplierSku", "markupBps",
  "minMarginTiyin", "fixedPriceTiyin", "isActive", "sort", "updatedAt") ON "Sku" TO ggpin_api;
GRANT UPDATE ("priority", "isEnabled", "updatedAt") ON "ProductRoute" TO ggpin_api;
-- MediaAsset (D-105, modules/media + admin-media.*.ts): the admin upload inserts (ON CONFLICT DO
-- NOTHING on the sha256 key needs no UPDATE), the public /media read selects. Never UPDATE or DELETE.
GRANT SELECT, INSERT ON "MediaAsset" TO ggpin_api;
-- Broadcast (D-72 (11), D-106; modules/admin/broadcast + notifications/broadcast): the panel creates
-- a draft (INSERT), edits it, tests, starts and cancels it; the send job moves its cursor, counters,
-- photo file_id and status. Never "id", "createdById" or "createdAt"; never DELETE. The FOR UPDATE
-- row lock of every write rides on these columns.
GRANT SELECT, INSERT ON "Broadcast" TO ggpin_api;
GRANT UPDATE ("textUz", "textRu", "audience", "status", "sentCount", "failCount", "blockedCount",
  "buttonTextUz", "buttonTextRu", "buttonUrl", "cursorUserId", "testSentAt", "startedAt",
  "finishedAt", "imageSha256", "photoFileId", "updatedAt") ON "Broadcast" TO ggpin_api;
-- Banner (docs/04 «Bannerlar»; modules/admin/banners + catalog): the panel adds, edits and deletes a
-- store banner (content, not money: the audit row keeps the before image), the public catalog reads
-- the active ones. Never "id" or "createdAt". The FOR UPDATE row lock rides on these columns.
GRANT SELECT, INSERT, DELETE ON "Banner" TO ggpin_api;
GRANT UPDATE ("titleUz", "titleRu", "textUz", "textRu", "buttonTextUz", "buttonTextRu", "href",
  "imageSha256", "icon", "theme", "sortOrder", "isActive", "updatedAt") ON "Banner" TO ggpin_api;
-- AdminUser (p9 S1/S9a, admin-users.repository.ts; the ops CLI runs as this role too): the panel's
-- and the CLI's new admin (create), deactivate / reactivate / role (CLI), name / role / isActive of
-- a non-OWNER row (panel updateNonOwner) and Prisma's @updatedAt. Never "telegramId" or "id": an
-- admin's identity is fixed once created. The FOR UPDATE / FOR SHARE locks (lockActiveOwners,
-- lockById, lockForLogin, audit-actor.repository.ts, review-resolver.ts) ride on these columns.
GRANT SELECT, INSERT ON "AdminUser" TO ggpin_api;
GRANT UPDATE ("name", "role", "isActive", "updatedAt") ON "AdminUser" TO ggpin_api;
-- AdminSession (p9 S1, admin-session.repository.ts; D-78 (19)): login = create, touch = "lastUsedAt",
-- logout / revoke = "revokedAt", + Prisma's "updatedAt". Never DELETE, never a later change of
-- "tokenHash", "adminId", "expiresAt", "ip" or "userAgent".
GRANT SELECT, INSERT ON "AdminSession" TO ggpin_api;
GRANT UPDATE ("lastUsedAt", "revokedAt", "updatedAt") ON "AdminSession" TO ggpin_api;
-- Order.number (SERIAL): only the api creates orders.
GRANT USAGE ON SEQUENCE "Order_number_seq" TO ggpin_api;
-- Phase 10 (D-72, D-79). Every DELIVERED the api makes (order:resolve, the admin panel's resolve,
-- order:deliver-after-restore) grants the delivery rewards in the same transaction
-- (packages/db rewards/delivery-rewards.ts): the decision row, the buyer's cashback EARN and the
-- promo settings it reads; Order_delivered_reward_check reads OrderReward and CoinEntry back at
-- COMMIT. The notify renderer and the admin effects read OrderReward (notify-sources.repository.ts,
-- order-reward.repository.ts).
-- DiscountCode: Order_status_guard (INSERT branch) and Order_discount_code_check name it in the
-- query that checks a new order against its quote, and PostgreSQL checks SELECT on every table a
-- query names, so every order insert needs it (no code reads or writes it yet).
GRANT SELECT, INSERT ON "OrderReward", "CoinEntry" TO ggpin_api;
GRANT SELECT ON "Setting", "DiscountCode" TO ggpin_api;

-- ---- ggpin_fulfillment --------------------------------------------------------------------------
-- fulfill-order, TON hot wallet, Fragment session, recipients, price/FX sync, order reconciler
-- (incl. refund of a failed order and the reconciler's review resolution).
GRANT SELECT, INSERT, UPDATE ON "FulfillmentAttempt", "TonTransfer", "FragmentSession"
  TO ggpin_fulfillment;
-- Order: transitions only (never INSERT, so no sequence); UPDATE also for FOR UPDATE / FOR SHARE.
GRANT SELECT, UPDATE ON "Order" TO ggpin_fulfillment;
GRANT SELECT, INSERT ON "OrderEvent", "WalletSnapshot", "CostSnapshot", "FxRate", "LedgerEntry",
  "AuditLog" TO ggpin_fulfillment;
-- Quote: only the link to the cost row that priced a supplier (USDT) order, whose code is the one
-- sent (D-108, order-state.repository.ts); never its price, recipient or user. Nothing else needs it:
-- Order_status_guard reads Quote only in its INSERT branch, and only the api inserts orders.
GRANT SELECT ("id", "costSnapshotId") ON "Quote" TO ggpin_fulfillment;
GRANT SELECT ON "Product", "Sku", "ProductRoute" TO ggpin_fulfillment;
-- Voucher (D-115): the worker stores the code it bought, once (INSERT), and reads it back; the
-- commit check of a VOUCHER order's DELIVERED reads it too. Never UPDATE or DELETE.
GRANT SELECT, INSERT ON "Voucher" TO ggpin_fulfillment;
GRANT SELECT ON "Wallet" TO ggpin_fulfillment;
GRANT UPDATE ("createdAt") ON "Wallet" TO ggpin_fulfillment;
-- Phase 10 (D-79): the worker's deliveries (fulfill-order, TON outcomes, the order reconciler) grant
-- the delivery rewards in the same transaction (delivery-rewards.ts): the decision row, the cashback
-- EARN, the inviter's REFERRAL_BONUS (policy ledger_insert_fulfillment below), the promo settings,
-- and the buyer's and inviter's User columns the decision reads (loadOrder, decideReferral) and
-- Order_delivered_reward_check reads at COMMIT ("referredById"). The reward-effects step reads
-- OrderReward after the commit (reward-effects.repository.ts).
GRANT SELECT, INSERT ON "OrderReward", "CoinEntry" TO ggpin_fulfillment;
GRANT SELECT ON "Setting" TO ggpin_fulfillment;
-- The live FX sync and the Fragment cost read the owner's jump limit; only the api writes it.
GRANT SELECT ON "FxJumpLimit" TO ggpin_fulfillment;
-- Supplier API keys (D-120): the worker reads the head of the chain (and opens its envelope with
-- its own seal key) and records what it found. It never writes a key.
GRANT SELECT ON "SupplierCredential" TO ggpin_fulfillment;
GRANT SELECT, INSERT ON "SupplierCredentialCheck" TO ggpin_fulfillment;
GRANT SELECT ("id", "referredById", "isBlocked", "purchaseFrozen") ON "User" TO ggpin_fulfillment;

-- ---- ggpin_bankfeed -----------------------------------------------------------------------------
-- Listener + ingest, matcher (TOPUP), card limits/drain/pause, top-up expiry, payment reconcile,
-- bank text purge. Never: Order, Quote, TonTransfer, FulfillmentAttempt, FragmentSession.
GRANT SELECT, INSERT, UPDATE ON "BankMessageText", "BankFeedCursor" TO ggpin_bankfeed;
GRANT SELECT, INSERT ON "BankMessage", "BankMessageOutcome", "Payment", "PaymentReview",
  "BankFeedAccount", "BankFeedAuthorization", "LedgerEntry", "AuditLog" TO ggpin_bankfeed;
GRANT SELECT, UPDATE ON "PaymentIntent" TO ggpin_bankfeed;
-- TopupCard: only what the bank feed moves (security audit L-5): status VERIFYING->ACTIVE->FULL,
-- DRAINING->RETIRED (match-writes.repository.ts moveCard, card-drain.repository.ts), the
-- auto-credit pause (security-pause.repository.ts, match-writes.repository.ts) and Prisma's
-- @updatedAt. Never pan, limits or holder. The card lock is advisory (lockTopupCard), not FOR UPDATE.
GRANT SELECT ON "TopupCard" TO ggpin_bankfeed;
GRANT UPDATE ("status", "verifiedAt", "retiredAt", "autoCreditPaused", "updatedAt") ON "TopupCard"
  TO ggpin_bankfeed;
-- User: only what the credit decision reads (credit-decider.ts: isBlocked, account age) and the key.
GRANT SELECT ("id", "isBlocked", "createdAt") ON "User" TO ggpin_bankfeed;
GRANT SELECT ON "Wallet" TO ggpin_bankfeed;
GRANT UPDATE ("createdAt") ON "Wallet" TO ggpin_bankfeed;

-- No runtime access at all (no code reads or writes them yet; their feature adds the line):
-- BonusCode, BonusRedemption, DiscountTier, _prisma_migrations.

-- ---- Row-level security: which rows each role may write ------------------------------------------
-- The owner (migrations) and ggpin_backup (BYPASSRLS) are not filtered. Every runtime role that may
-- read a table gets a SELECT policy USING (true): without it RLS hides every row WITHOUT an error,
-- a balance would silently read 0 and a guard (trigger or policy sub-query) would see nothing
-- (verify-roles.sql checks these policies). LedgerEntry and AuditLog have no UPDATE/DELETE policy
-- and no UPDATE/DELETE grant: both are append-only (also enforced by their triggers).
-- A column inside a policy sub-query is qualified with the policy's table ("LedgerEntry"."refId"):
-- unqualified, it would bind to the sub-query's own table and the check would always pass.
-- The same bindings hold for every role as constraint triggers at COMMIT (migration
-- 20261128100000_p11_ledger_links); the policies refuse a worker's row at the INSERT itself.
DO $policies$
DECLARE
  p record;
BEGIN
  FOR p IN
    SELECT pol.polname, c.relname
    FROM pg_catalog.pg_policy pol
    JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('LedgerEntry', 'AuditLog', 'Payment', 'FulfillmentAttempt', 'CoinEntry',
        'FxRate')
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.polname, p.relname);
  END LOOP;
END
$policies$;

ALTER TABLE "LedgerEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FulfillmentAttempt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CoinEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FxRate" ENABLE ROW LEVEL SECURITY;

-- LedgerEntry (D-77 Q1 = A; code review M1): api writes every kind (PURCHASE, admin TOPUP credit,
-- TOPUP_REVERSAL, ADJUSTMENT, REFUND of an admin review); fulfillment only the refund of an order
-- it has just moved to REFUNDED (order-refund.ts: the transition first, then the entry), for what
-- the order cost, and (phase 10, D-79) the referral bonus of an order it has just moved to
-- DELIVERED, exactly as that order's OrderReward decided it (delivery-rewards.ts writes the
-- decision row first, then the entry; Order_delivered_reward_check re-checks the pair at COMMIT);
-- bankfeed only the credit of the CONFIRMED payment of a matched request that it has just written
-- (match-writes.repository.ts credit: Payment first, then the entry).
CREATE POLICY ledger_select ON "LedgerEntry" FOR SELECT
  TO ggpin_api, ggpin_fulfillment, ggpin_bankfeed USING (true);
CREATE POLICY ledger_insert_api ON "LedgerEntry" FOR INSERT TO ggpin_api WITH CHECK (true);
CREATE POLICY ledger_insert_fulfillment ON "LedgerEntry" FOR INSERT TO ggpin_fulfillment
  WITH CHECK (
    ("kind" = 'REFUND' AND "refType" = 'ORDER'
      AND EXISTS (
        SELECT 1 FROM "Order" o
        WHERE o."id" = "LedgerEntry"."refId" AND o."userId" = "LedgerEntry"."userId"
          AND o."priceTiyin" - o."discountTiyin" = "LedgerEntry"."amountTiyin"
          AND o."status" = 'REFUNDED'))
    OR ("kind" = 'REFERRAL_BONUS' AND "refType" = 'REFERRAL'
      AND EXISTS (
        SELECT 1 FROM "OrderReward" r
        JOIN "Order" o ON o."id" = r."orderId"
        WHERE r."orderId" = "LedgerEntry"."refId" AND r."referrerId" = "LedgerEntry"."userId"
          AND r."referralTiyin" = "LedgerEntry"."amountTiyin"
          AND o."status" = 'DELIVERED'))
  );
CREATE POLICY ledger_insert_bankfeed ON "LedgerEntry" FOR INSERT TO ggpin_bankfeed
  WITH CHECK (
    "kind" = 'TOPUP' AND "refType" = 'PAYMENT'
    AND EXISTS (
      SELECT 1 FROM "Payment" p
      WHERE p."id" = "LedgerEntry"."refId" AND p."userId" = "LedgerEntry"."userId"
        AND p."amountTiyin" = "LedgerEntry"."amountTiyin"
        AND p."status" = 'CONFIRMED' AND p."intentId" IS NOT NULL)
  );

-- CoinEntry (phase 10, D-79 (5)): the cashback coins, the same shape as the ledger. Today both the
-- api (the delivery rewards of its resolutions and of order:deliver-after-restore) and fulfillment
-- write only the cashback EARN of an order they have just moved to DELIVERED, exactly as that
-- order's OrderReward decided it (delivery-rewards.ts, the only CoinEntry writer: the decision row
-- first, then the entry; CoinEntry_cashback_check and Order_delivered_reward_check re-check it at
-- COMMIT), so the two policies are the same (security audit L-2, merge of main 2026-12-06). Phase
-- 10 S5 (the discount-code SPEND, DiscountTier) widens coin_insert_api for its own kinds. The bank
-- feed has no privilege on CoinEntry, so it gets no policy. Append-only: no UPDATE/DELETE grant or
-- policy (CoinEntry_append_only).
CREATE POLICY coin_select ON "CoinEntry" FOR SELECT TO ggpin_api, ggpin_fulfillment USING (true);
CREATE POLICY coin_insert_api ON "CoinEntry" FOR INSERT TO ggpin_api
  WITH CHECK (
    "kind" = 'EARN' AND "refType" = 'ORDER'
    AND EXISTS (
      SELECT 1 FROM "OrderReward" r
      JOIN "Order" o ON o."id" = r."orderId"
      WHERE r."orderId" = "CoinEntry"."refId" AND r."buyerId" = "CoinEntry"."userId"
        AND r."cashbackCoins" = "CoinEntry"."coins"
        AND o."status" = 'DELIVERED')
  );
CREATE POLICY coin_insert_fulfillment ON "CoinEntry" FOR INSERT TO ggpin_fulfillment
  WITH CHECK (
    "kind" = 'EARN' AND "refType" = 'ORDER'
    AND EXISTS (
      SELECT 1 FROM "OrderReward" r
      JOIN "Order" o ON o."id" = r."orderId"
      WHERE r."orderId" = "CoinEntry"."refId" AND r."buyerId" = "CoinEntry"."userId"
        AND r."cashbackCoins" = "CoinEntry"."coins"
        AND o."status" = 'DELIVERED')
  );

-- Payment (security audit H-1): the bank feed writes only what the matcher writes
-- (match-writes.repository.ts credit): a CONFIRMED P2P_CARD payment of a request, from a bank
-- message, never one of a review (the owner's review credit is the api's, review.repository.ts).
-- The request must be one the matcher may credit by itself (D-37 (5), security audit M-1 (1)):
-- PENDING, or EXPIRED, and its reservation not over yet (owner 2026-11-29: both statuses, now <=
-- reservedUntil). CANCELLED (review CANCELLED_LATE), PAID (also after a reversal, which sets the
-- payment CANCELLED and leaves the request PAID: PAID has no exit, PaymentIntent_p2p_guard) and a
-- reservation already over are refused. The matcher writes the Payment BEFORE it moves the request
-- to PAID, so the row read here is still PENDING / EXPIRED; reservedUntil changes only in the move
-- to PAID (the same guard), so the worker cannot stretch it first. "now" is the database clock
-- (UTC, like the guard), never a date the worker wrote; a message held up for longer than the
-- reservation is refused and the job fails closed (review, alert).
-- It never updates a payment (no UPDATE grant). The api writes and updates every payment (review
-- credit, reversal); its UPDATE policy also lets FOR UPDATE locks see the rows. Fulfillment has no
-- privilege on Payment at all, so it gets no policy.
CREATE POLICY payment_select ON "Payment" FOR SELECT TO ggpin_api, ggpin_bankfeed USING (true);
CREATE POLICY payment_insert_api ON "Payment" FOR INSERT TO ggpin_api WITH CHECK (true);
CREATE POLICY payment_update_api ON "Payment" FOR UPDATE TO ggpin_api USING (true) WITH CHECK (true);
CREATE POLICY payment_insert_bankfeed ON "Payment" FOR INSERT TO ggpin_bankfeed
  WITH CHECK (
    "provider" = 'P2P_CARD' AND "status" = 'CONFIRMED' AND "intentId" IS NOT NULL
    AND "bankMessageId" IS NOT NULL AND "reviewId" IS NULL
    AND EXISTS (
      SELECT 1 FROM "PaymentIntent" i
      WHERE i."id" = "Payment"."intentId"
        AND i."status" IN ('PENDING', 'EXPIRED')
        AND timezone('UTC', now()) <= i."reservedUntil")
  );

-- AuditLog (Q3 = A): the workers write only their own SYSTEM rows. A forged ORDER_REVIEW_RESOLVE
-- would mark a proof as used (review-proof-hashes.ts); a forged TON_TX_HINT would feed the late-fact
-- reader (late-facts.repository.ts); a forged CARD_RESUME would end a security pause.
-- The reconciler's proof carries exactly the keys review-evidence.ts builds (security audit L-1):
-- an extra key such as returnTxHash / consumingTxHash would claim that hash for this row
-- (review-proof-hashes.ts) and block the owner's later TON_BOUNCED / TON_UNMATCHED_RESOLVED
-- refund. "proof - ARRAY[allowed keys] = '{}'" is true only when no other key is left.
CREATE POLICY audit_select ON "AuditLog" FOR SELECT
  TO ggpin_api, ggpin_fulfillment, ggpin_bankfeed USING (true);
CREATE POLICY audit_insert_api ON "AuditLog" FOR INSERT TO ggpin_api WITH CHECK (true);
-- needs-review-resolve.ts with resolver = null (the order reconciler): operator, osUser and
-- otpVerified are JSON null, and the proof is one the reconciler builds (review-evidence.ts: TON_TX
-- to deliver, TON_NOT_SENT to refund; supplier-status: SUPPLIER_STATUS), never an owner's proof
-- (security audit M-1). A missing key gives SQL NULL from ->, which is not 'null'::jsonb, so such a
-- row is refused too.
-- SUPPLIER_STATUS (D-108 (4)) must name an attempt of THIS order by the supplier order id stored on
-- it, already closed the way the status says (the resolution closes the attempt before it writes
-- the row): a proof about an id the order never had is refused here as well as in bindSupplierStatus.
CREATE POLICY audit_insert_fulfillment ON "AuditLog" FOR INSERT TO ggpin_fulfillment
  WITH CHECK (
    "actorType" = 'SYSTEM' AND "actorId" IS NULL AND "ip" IS NULL
    AND "action" = 'ORDER_REVIEW_RESOLVE' AND "targetType" = 'Order'
    AND "after" ->> 'resolver' = 'reconciler'
    AND "after" -> 'operator' = 'null'::jsonb
    AND "after" -> 'osUser' = 'null'::jsonb
    AND "after" -> 'otpVerified' = 'null'::jsonb
    AND (("after" -> 'proof' ->> 'kind' = 'TON_TX'
          AND ("after" -> 'proof') - ARRAY['kind', 'extMsgHash', 'walletAddress', 'txHash', 'lt',
            'reason'] = '{}'::jsonb)
      OR ("after" -> 'proof' ->> 'kind' = 'TON_NOT_SENT'
          AND ("after" -> 'proof') - ARRAY['kind', 'extMsgHash', 'walletAddress', 'seqno',
            'validUntil', 'checkedSeqno', 'checkedAt', 'reason'] = '{}'::jsonb)
      OR ("after" -> 'proof' ->> 'kind' = 'SUPPLIER_STATUS'
          AND ("after" -> 'proof') - ARRAY['kind', 'adapter', 'supplierOrderId', 'status',
            'observedAt', 'reason'] = '{}'::jsonb
          AND EXISTS (
            SELECT 1 FROM "FulfillmentAttempt" a
            WHERE a."orderId" = "AuditLog"."targetId"
              AND a."adapter" = "AuditLog"."after" -> 'proof' ->> 'adapter'
              AND a."supplierOrderId" = "AuditLog"."after" -> 'proof' ->> 'supplierOrderId'
              AND ((a."status" = 'FAILED'
                    AND "AuditLog"."after" -> 'proof' ->> 'status' IN ('FAILED', 'REFUNDED'))
                OR (a."status" = 'CONFIRMED'
                    AND "AuditLog"."after" -> 'proof' ->> 'status' = 'COMPLETED')))))
  );
-- security-pause.repository.ts (CARD_PAUSE), card-drain.repository.ts (CARD_RETIRE_DRAINED),
-- reconcile.repository.ts (PAYMENT_RECONCILE).
CREATE POLICY audit_insert_bankfeed ON "AuditLog" FOR INSERT TO ggpin_bankfeed
  WITH CHECK (
    "actorType" = 'SYSTEM' AND "actorId" IS NULL AND "ip" IS NULL
    AND (("action" IN ('CARD_PAUSE', 'CARD_RETIRE_DRAINED') AND "targetType" = 'TopupCard')
      OR ("action" = 'PAYMENT_RECONCILE' AND "targetType" = 'PaymentReconcileDay'))
  );

-- FulfillmentAttempt (review B1, owner 2026-12-04): the worker creates every payout attempt, never a
-- RESTORE_EVIDENCE one; the api (ops CLI) creates only that one, the record of a delivery the restore
-- lost (FulfillmentAttempt_restore_evidence_check: CONFIRMED with the DELIVERED order and the owner's
-- ORDER_RESTORE_DELIVER row, which the worker roles cannot write: AuditLog policies above). Both
-- roles update attempts (the worker's outcomes; the api's review resolution and the restore delivery)
-- and lock them FOR UPDATE, so UPDATE is USING (true).
CREATE POLICY attempt_select ON "FulfillmentAttempt" FOR SELECT
  TO ggpin_api, ggpin_fulfillment USING (true);
CREATE POLICY attempt_insert_api ON "FulfillmentAttempt" FOR INSERT TO ggpin_api
  WITH CHECK ("adapter" = 'RESTORE_EVIDENCE');
CREATE POLICY attempt_insert_fulfillment ON "FulfillmentAttempt" FOR INSERT TO ggpin_fulfillment
  WITH CHECK ("adapter" <> 'RESTORE_EVIDENCE');
CREATE POLICY attempt_update ON "FulfillmentAttempt" FOR UPDATE
  TO ggpin_api, ggpin_fulfillment USING (true) WITH CHECK (true);

-- FxRate (security audit M-1 and L-1, K1): the rates every price is converted with. The readers
-- trust a row by its "source" alone (fxRateTrusted, derivedFxProblem: 'live:' rows, the owner's
-- 'manual' rows and the derived TON_UZS of such parents) and the price book has no read-time
-- bounds, so a role that could write any label could price below cost without an AuditLog row.
-- * The api writes only what `fx:set` (fx-admin.repository.ts insert, the owner's CLI) writes: a
--   'manual' USDT_UZS / TON_USDT row, and the derived TON_UZS of exactly two parents
--   ('derived:<TON_USDT id>*<USDT_UZS id>'), each the owner's or a live row of its pair and at
--   least one the owner's. Never a 'live:' row and never a derived row of two live parents: those
--   the database stamps with its own clock and the readers take as the worker's.
-- * Fulfillment (the price sync: live-fx-sync.ts, fx-sync.service.ts) writes every other label
--   (live, simulator in development, derived of its own rows), never 'manual' and never a derived
--   row with an owner's parent (the readers would take it for the owner's confirmation).
-- * Both: "createdAt" within 5 s of the database clock (UTC, the column's zone; postgresql.conf
--   timezone = 'UTC'), so a runtime role cannot back- or forward-date a rate. WITH CHECK runs after
--   the BEFORE INSERT trigger (FxRate_live_db_clock), so a live row is checked with the stamp the
--   database gave it; `fx:set` stamps its rows with the database clock it read under its lock.
-- Append-only: no UPDATE/DELETE grant or policy (FxRate_no_update). The bank feed has no privilege
-- on FxRate, so it gets no policy. A sub-query names the policy's own table through an alias, so
-- "FxRate"."source" inside it is the new row's.
CREATE POLICY fx_select ON "FxRate" FOR SELECT TO ggpin_api, ggpin_fulfillment USING (true);
CREATE POLICY fx_insert_api ON "FxRate" FOR INSERT TO ggpin_api
  WITH CHECK (
    abs(extract(epoch FROM ("createdAt" - timezone('UTC', clock_timestamp())))) <= 5
    AND (("source" = 'manual' AND "pair" IN ('USDT_UZS', 'TON_USDT'))
      OR ("pair" = 'TON_UZS'
        AND "source" ~ '^derived:[A-Za-z0-9_-]+\*[A-Za-z0-9_-]+$'
        AND EXISTS (
          SELECT 1 FROM "FxRate" a
          JOIN "FxRate" b ON b."id" = split_part(substr("FxRate"."source", 9), '*', 2)
            AND b."pair" = 'USDT_UZS'
            AND (b."source" = 'manual' OR starts_with(b."source", 'live:'))
          WHERE a."id" = split_part(substr("FxRate"."source", 9), '*', 1)
            AND a."pair" = 'TON_USDT'
            AND (a."source" = 'manual' OR starts_with(a."source", 'live:'))
            AND (a."source" = 'manual' OR b."source" = 'manual'))))
  );
CREATE POLICY fx_insert_fulfillment ON "FxRate" FOR INSERT TO ggpin_fulfillment
  WITH CHECK (
    abs(extract(epoch FROM ("createdAt" - timezone('UTC', clock_timestamp())))) <= 5
    AND "source" <> 'manual'
    AND NOT (starts_with("source", 'derived:')
      AND EXISTS (
        SELECT 1 FROM "FxRate" m
        WHERE m."source" = 'manual'
          AND m."id" IN (split_part(substr("FxRate"."source", 9), '*', 1),
                         split_part(substr("FxRate"."source", 9), '*', 2))))
  );

COMMIT;
