-- Migration cost_snapshot_supplier_sku (D-108 (1), 2026-12-15): a cost row remembers the supplier
-- code its price was asked for, so the code that was priced is the code that is sent. Additive
-- only: one nullable column and two CHECKs on "CostSnapshot". No existing row is changed (the table
-- is append-only, CostSnapshot_no_update) and no other table is touched.
--
-- * supplierSku: "Sku"."supplierSku" at the moment the price was asked. NULL for a row that is not
--   priced by a code: Fragment (Stars, Premium), a product-level row, every row written before this
--   migration. Readers refuse a game pack's row without a code (shared costMatchesSupplierSku).
-- * CostSnapshot_supplier_sku_check: NULL or 1..128 characters (the admin form's own maximum).
-- * CostSnapshot_buypin_check: a BuyPin row is always one pack's price, by code, in USDT. Every
--   operand is a NOT NULL column or an IS NOT NULL test, so the CHECK is never NULL.
--
-- Locking: the column has no default, so ADD COLUMN does not rewrite the table. The CHECKs scan it
-- once; every existing row passes (supplierSku is NULL and no BUYPIN row exists). lock_timeout makes
-- the deploy fail fast instead of queueing behind (and in front of) live traffic.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "CostSnapshot" ADD COLUMN "supplierSku" TEXT;

ALTER TABLE "CostSnapshot" ADD CONSTRAINT "CostSnapshot_supplier_sku_check" CHECK (
  "supplierSku" IS NULL OR char_length("supplierSku") BETWEEN 1 AND 128
);

ALTER TABLE "CostSnapshot" ADD CONSTRAINT "CostSnapshot_buypin_check" CHECK (
  "adapter" <> 'BUYPIN'
  OR ("supplierSku" IS NOT NULL AND "skuId" IS NOT NULL AND "currency" = 'USDT')
);
