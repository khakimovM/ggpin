-- Migration p9_sku_fixed_price (owner decision D-87, 2026-12-08): the owner's fixed package price.
-- Additive only: one nullable column and one CHECK on "Sku". No row is changed, no other table is
-- touched (Quote and Order keep only the price they locked, as before).
--
-- * Sku.fixedPriceTiyin: NULL = the cost formula prices the package (as before); otherwise the
--   price of the package in tiyin, a whole so'm, 1 so'm .. 100 mln so'm. The API refuses to sell
--   it while it is below its loss floor: cost + TON network fee + minimum margin, kept after the
--   worst-case rewards (`fixedPriceFloorTiyin`; computed on every read, never stored).
-- * Sku_fixed_price_check: the same bounds as the admin write (`isValidFixedPriceTiyin`).
--
-- Locking: the new column has no default, so ADD COLUMN does not rewrite the table; every existing
-- row is NULL, so the CHECK validates at once. lock_timeout makes the deploy fail fast instead of
-- queueing behind (and in front of) live catalog traffic.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Sku" ADD COLUMN "fixedPriceTiyin" BIGINT;

ALTER TABLE "Sku" ADD CONSTRAINT "Sku_fixed_price_check" CHECK (
  "fixedPriceTiyin" IS NULL
  OR ("fixedPriceTiyin" > 0 AND "fixedPriceTiyin" % 100 = 0 AND "fixedPriceTiyin" <= 10000000000)
);
