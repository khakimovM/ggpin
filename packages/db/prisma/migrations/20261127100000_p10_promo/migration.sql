-- Migration p10_promo (phase 10 S2, D-72): the columns and the table of referral, cashback, discount
-- codes, bonus codes and broadcasts. Additive only: no column, table, index or row is dropped or
-- renamed. The CHECKs, triggers and guard functions are in the next migration (p10_promo_checks),
-- because a new enum value cannot be used in the transaction that adds it.

-- Three tables get NOT NULL columns without a default (owner decisions 2026-11-27): BonusCode.hint and
-- .label, DiscountTier.maxDiscountTiyin and DiscountCode.maxDiscountTiyin (every tier has a cap, the
-- S0 contract), and DiscountCode.expiresAt becomes NOT NULL (every code lives validDays, review CR #7).
-- None of the three has a writer before phase 10, so they must be empty; if one is not, stop here with
-- GG002 (docs/03 SQLSTATE table: data the migration cannot safely reinterpret) instead of Postgres'
-- "contains null values".
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "BonusCode") THEN
    RAISE EXCEPTION 'p10_promo: "BonusCode" must be empty before hint and label (NOT NULL, no default) are added'
      USING ERRCODE = 'GG002';
  END IF;
  IF EXISTS (SELECT 1 FROM "DiscountTier") OR EXISTS (SELECT 1 FROM "DiscountCode") THEN
    RAISE EXCEPTION 'p10_promo: "DiscountTier" and "DiscountCode" must be empty before maxDiscountTiyin (NOT NULL, no default) is added and expiresAt becomes NOT NULL'
      USING ERRCODE = 'GG002';
  END IF;
END;
$$;

-- AlterEnum
ALTER TYPE "LedgerKind" ADD VALUE 'BONUS_CODE';

-- AlterTable
ALTER TABLE "BonusCode" ADD COLUMN     "hint" TEXT NOT NULL,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "label" TEXT NOT NULL,
ADD COLUMN     "requiresPurchase" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Broadcast" ADD COLUMN     "blockedCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "buttonTextRu" TEXT,
ADD COLUMN     "buttonTextUz" TEXT,
ADD COLUMN     "buttonUrl" TEXT,
ADD COLUMN     "cursorUserId" TEXT,
ADD COLUMN     "finishedAt" TIMESTAMP(3),
ADD COLUMN     "startedAt" TIMESTAMP(3),
ADD COLUMN     "testSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "DiscountCode" ADD COLUMN     "maxDiscountTiyin" BIGINT NOT NULL,
ALTER COLUMN "expiresAt" SET NOT NULL;

-- AlterTable
ALTER TABLE "DiscountTier" ADD COLUMN     "maxDiscountTiyin" BIGINT NOT NULL,
ADD COLUMN     "validDays" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "discountTiyin" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "marketingOptOut" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "OrderReward" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "referrerId" TEXT,
    "referralBps" INTEGER NOT NULL,
    "referralTiyin" BIGINT NOT NULL,
    "cashbackBps" INTEGER NOT NULL,
    "cashbackCoins" BIGINT NOT NULL,
    "skipReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderReward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderReward_orderId_key" ON "OrderReward"("orderId");

-- CreateIndex
CREATE INDEX "OrderReward_referrerId_createdAt_idx" ON "OrderReward"("referrerId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderReward_buyerId_idx" ON "OrderReward"("buyerId");

-- AddForeignKey
ALTER TABLE "OrderReward" ADD CONSTRAINT "OrderReward_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderReward" ADD CONSTRAINT "OrderReward_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderReward" ADD CONSTRAINT "OrderReward_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
