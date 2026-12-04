-- Migration (phase 9, S10a; owner decision D-78 (2)): admin panel read indexes, the admin session
-- User-Agent and the AuditLog actor CHECK. Additive only: one nullable column, seven indexes and
-- one CHECK; no row is changed, no existing function or trigger is replaced.
--
-- * AdminSession.userAgent: the User-Agent of the login (the API strips control characters and
--   truncates it to 512 chars), shown in the owner's session list (docs/04 «Adminlar»). Rows
--   opened before stay NULL.
-- * Indexes for the admin dashboard and filters: Payment(status, confirmedAt),
--   Order(status, deliveredAt), LedgerEntry(kind, createdAt), AuditLog(action, createdAt),
--   User(createdAt), User(lastSeenAt), and the expression index User_username_lower_idx on
--   lower(username) (the admin @username search compares lower(username) = lower($1); Prisma
--   cannot model it, so it lives here and in a schema.prisma comment only).
-- * AuditLog_actor_check: the three actors the code writes (ADMIN panel, SYSTEM workers, CLI
--   owner), both ways: an ADMIN row always names its AdminUser, a SYSTEM or CLI row never has an
--   actorId (the CLI operator lives in after.operator), and an actorId is never empty.
--
-- Locking: Prisma runs this file in one transaction, so every lock taken below is held until
-- COMMIT. lock_timeout makes the deploy fail fast instead of queueing behind (and in front of)
-- live traffic. The tables are taken in the order the application locks them: Payment, Order,
-- LedgerEntry, AuditLog, User; AdminSession (no money path touches it) last. NOT VALID + VALIDATE
-- here only means the existing rows are checked once, by VALIDATE (a bad old row fails the
-- migration, and so the deploy); it does not shorten the lock inside this transaction.
SET lock_timeout = '5s';

-- CreateIndex
CREATE INDEX "Payment_status_confirmedAt_idx" ON "Payment"("status", "confirmedAt");

-- CreateIndex
CREATE INDEX "Order_status_deliveredAt_idx" ON "Order"("status", "deliveredAt");

-- CreateIndex
CREATE INDEX "LedgerEntry_kind_createdAt_idx" ON "LedgerEntry"("kind", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- Raw SQL (not in schema.prisma): who may write an audit row.
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actor_check" CHECK (
  ("actorType" IN ('ADMIN', 'SYSTEM', 'CLI'))
  AND (("actorType" = 'ADMIN') = ("actorId" IS NOT NULL))
  AND ("actorId" IS NULL OR "actorId" <> '')
) NOT VALID;
ALTER TABLE "AuditLog" VALIDATE CONSTRAINT "AuditLog_actor_check";

-- CreateIndex
CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");

-- CreateIndex
CREATE INDEX "User_lastSeenAt_idx" ON "User"("lastSeenAt");

-- Raw SQL (not in schema.prisma): case-insensitive username lookups.
CREATE INDEX "User_username_lower_idx" ON "User" (lower("username"));

-- AlterTable
ALTER TABLE "AdminSession" ADD COLUMN "userAgent" TEXT;
